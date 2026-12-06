import { figbloomSignInEnabled, safeNext, START_PATH } from "./settings";

/**
 * Sign-in without a click (ERP PORTAL_CONTRACT.md 5.2 "No second login" and 11.3 "Start Figbloom sign-in by itself"):
 * someone who arrives from Figbloom (the ERP portal or the Figbloom bar) without a CRM session goes straight into CRM's
 * usual Figbloom sign-in (/auth/figbloom/start: state and PKCE), with `prompt=none`, and comes back to the page they
 * asked for. With their Figbloom session alive, Figbloom answers at once and they never see a sign-in page.
 *
 *   COGNITO_SIGN_IN=on        needed (no Figbloom sign-in, nothing to start)
 *   FIGBLOOM_AUTO_SIGN_IN     on by default with Figbloom sign-in on; "off" switches it off
 *
 * "From Figbloom" is the link itself: the portal and the bar add `figbloom_company=<platform company id>` to every
 * product link (figbloom-erp-portal src/lib/catalogue.ts productLink). `figbloom=1` is accepted too, for a link without
 * a company. Anyone else (a bookmark, a typed address) goes through /login exactly as before.
 *
 * Never a loop: an automatic attempt sets a short cookie (AUTO_TRIED_COOKIE, 5 minutes) and no other automatic attempt
 * starts while it is there. If Figbloom answers login_required (no Figbloom session), interaction_required or
 * consent_required, the person lands on /login quietly (which, with Figbloom sign-in on, is Figbloom's own sign-in
 * page, started without prompt=none), the page they asked for kept.
 *
 * No database and no Node-only imports (the middleware uses it).
 */

type Env = Record<string, string | undefined>;

export const AUTO_TRIED_COOKIE = "figbloom_auto_tried";
/**
 * CRM's own session cookie (src/auth/session.ts SESSION_COOKIE_NAME, repeated here because that module reaches the
 * database; a test keeps the two equal). The middleware treats its presence as "signed in": an ended session behind it
 * goes through /login, which with Figbloom sign-in on starts Figbloom's sign-in and comes straight back.
 */
export const CRM_SESSION_COOKIE = "figbloom_session";
/** How long, after an automatic attempt, no other one starts in this browser. */
export const AUTO_PAUSE_SECONDS = 5 * 60;
/** The flag /auth/figbloom/start gets for an automatic attempt. */
export const AUTO_PARAM = "auto";
/**
 * The answer to a look-ahead request that would start a sign-in: 425 Too Early, never a 2xx. The browser throws away a
 * prefetch or prerender that ends in a non-2xx answer, so the real click then makes a normal request. A 204 is kept as
 * the prerendered page itself, so clicking the link does nothing at all (seen in Accounting's production, 2026-12-05).
 */
export const SPECULATIVE_REFUSAL_STATUS = 425;

/** On with Figbloom sign-in, unless FIGBLOOM_AUTO_SIGN_IN=off. */
export function autoSignInEnabled(env: Env = process.env): boolean {
  return figbloomSignInEnabled(env) && (env.FIGBLOOM_AUTO_SIGN_IN ?? "").trim().toLowerCase() !== "off";
}

/** Whether the link came from Figbloom: figbloom_company (the portal and the bar) or figbloom=1. */
export function cameFromFigbloom(url: URL): boolean {
  return !!url.searchParams.get("figbloom_company")?.trim() || url.searchParams.get("figbloom") === "1";
}

const ownRoute = (path: string) => path.startsWith("/auth/") || path.startsWith("/api/");

/**
 * Where to go back after the sign-in: the page asked for, query included (figbloom_company stays, so "/" can open the
 * right organisation), as a same-origin path that safeNext accepts. /login keeps the page it was already holding (its
 * own ?next=), else "/" with the company it was given (`/?figbloom_company=<id>`), else "/".
 */
export function returnPathFor(url: URL): string {
  if (url.pathname === "/login") {
    const held = safeNext(url.searchParams.get("next"));
    if (held) return held;
    const company = url.searchParams.get("figbloom_company")?.trim();
    return (company && safeNext(`/?${new URLSearchParams({ figbloom_company: company })}`)) || "/";
  }
  if (ownRoute(url.pathname)) return "/";
  return safeNext(`${url.pathname}${url.search}`) ?? safeNext(url.pathname) ?? "/";
}

/**
 * The errors Figbloom answers an automatic (prompt=none) attempt with when it simply can't sign the person in without
 * them: these go quietly to /login. Any other error is a fault worth seeing (logged, and the error page as before).
 */
export const QUIET_ERRORS = ["login_required", "interaction_required", "consent_required"] as const;
export const isQuietError = (error: string | null) => !!error && (QUIET_ERRORS as readonly string[]).includes(error);

/** An error code fit for a log line: letters, digits and underscores only, at most 64. */
export const loggableError = (error: string) => error.replace(/[^A-Za-z0-9_]/g, "").slice(0, 64) || "unknown";

/**
 * The automatic sign-in to start for this request, or null: only with the switch on, without a CRM session cookie, for
 * a link from Figbloom, outside CRM's own sign-in and API routes, and not within the pause after an earlier attempt.
 */
export function autoSignInTarget(request: { url: URL; signedIn: boolean; triedRecently: boolean }, env: Env = process.env): string | null {
  const { url } = request;
  if (request.signedIn || request.triedRecently || !autoSignInEnabled(env)) return null;
  if (ownRoute(url.pathname)) return null;
  if (!cameFromFigbloom(url)) return null;
  return `${START_PATH}?${AUTO_PARAM}=1&next=${encodeURIComponent(returnPathFor(url))}`;
}

/** The cookie that pauses automatic attempts (set by /auth/figbloom/start, read by the middleware). */
export const autoTriedCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: AUTO_PAUSE_SECONDS,
});

/** Clears the pause cookie (a successful sign-in, a sign-out). */
export const clearAutoTriedCookie = { path: "/", maxAge: 0 } as const;

/**
 * Whether the request is the browser looking ahead (the Figbloom bar prerenders and prefetches product links:
 * `Sec-Purpose: prefetch` or `prefetch;prerender`), not the person. Such a request must start nothing and set no
 * cookie, or the real click a moment later would find the pause cookie and not sign in by itself.
 */
export function isSpeculative(headers: Headers): boolean {
  const purpose = (headers.get("sec-purpose") ?? headers.get("purpose") ?? "").toLowerCase();
  return purpose.includes("prefetch") || purpose.includes("prerender");
}

/** Where an automatic attempt that Figbloom answered with a quiet error lands: /login, no banner, the page kept. */
export function quietLoginPath(next: string | null): string {
  return next ? `/login?next=${encodeURIComponent(next)}` : "/login";
}
