import { safeNext, START_PATH } from "./settings";
import { AUTO_PARAM } from "./autoSignIn";
import type { SwitchMode } from "./attemptCookie";

/**
 * Switching CRM to the account the ERP portal is signed in as (ERP PORTAL_CONTRACT.md 5.4: "the portal's session is a
 * different person from the product's"). Mike, 2026-12-06: CRM kept one Figbloom account's session and showed "No
 * active membership in organization figbloom" while the portal was signed in as another account.
 *
 * The switch ends only CRM's own session (never the portal's or Figbloom's) and starts Figbloom sign-in by itself
 * (/auth/figbloom/start?auto=1, prompt=none), which answers with the account Figbloom is signed in as, the portal's.
 * Two ways in:
 * - The Figbloom bar (FIGBLOOM_BAR=on) fires `figbloom-bar-account-mismatch` { portalSub, productSub } when the portal's
 *   account isn't CRM's. CRM handles it when productSub is its own session's Figbloom sub (POST /api/auth/figbloom-switch).
 * - A link from Figbloom (`?figbloom_company=`) to an organisation the signed-in person has no active membership in
 *   (GET /auth/figbloom/switch, from the organisation layout or "/"); this works before the bar has loaded.
 *
 * Never a loop: a switch sets SWITCH_PAUSE_COOKIE for 5 minutes, and no switch happens while it is there (the page
 * then shows what it would have shown). It is readable by the page on purpose (a flag, nothing secret), so the bar's
 * handler can leave the event to the bar while paused. Needs Figbloom sign-in (COGNITO_SIGN_IN=on).
 *
 * No database and no Node-only imports.
 */

export const SWITCH_PAUSE_COOKIE = "figbloom_switch_tried";
export const SWITCH_PAUSE_SECONDS = 5 * 60;
/** The pause after a switch came back as the same account: switching again soon can't help. */
export const SAME_ACCOUNT_PAUSE_SECONDS = 60 * 60;
/** The GET route that switches for a ?figbloom_company= link. */
export const SWITCH_PATH = "/auth/figbloom/switch";
/** The POST route the bar's handler calls. */
export const SWITCH_API_PATH = "/api/auth/figbloom-switch";
/** The bar's event when the portal's account isn't the product's. */
export const ACCOUNT_MISMATCH_EVENT = "figbloom-bar-account-mismatch";
/** Request header the middleware sets on organisation pages: the path and query asked for (the layout can't see it). */
export const CRM_URL_HEADER = "x-crm-request-url";

export const switchPauseCookieOptions = () => ({
  httpOnly: false,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: SWITCH_PAUSE_SECONDS,
});

/** The start route's flag for an account switch: "any" (the bar) or "link" (a ?figbloom_company= page). */
export const SWITCH_PARAM = "switch";

/**
 * Where a switch goes: Figbloom sign-in by itself, marked as a switch, back to `next`. CRM's session is kept until the
 * callback has seen the new account and that it can get in (src/app/auth/figbloom/callback/route.ts).
 */
export function switchStartPath(next: string | null, mode: SwitchMode): string {
  return `${START_PATH}?${AUTO_PARAM}=1&${SWITCH_PARAM}=${mode}&next=${encodeURIComponent(safeNext(next) ?? "/")}`;
}

/** sessionStorage key of the page's guard for one portal account and one CRM account (10 minutes). */
export const pairGuardKey = (portalSub: string, productSub: string) => `figbloom-switch:${portalSub}:${productSub}`;
export const PAIR_GUARD_MS = 10 * 60_000;

/**
 * The page's own guard, checked before the bar's event is taken over: at most one switch per portal and CRM account
 * pair in 10 minutes in this tab. Records the attempt when it says yes. A storage that can't be used says no.
 */
export function takePairGuard(storage: Pick<Storage, "getItem" | "setItem"> | null, portalSub: string, productSub: string, now = Date.now()): boolean {
  if (!storage) return false;
  try {
    const key = pairGuardKey(portalSub, productSub);
    const last = Number(storage.getItem(key));
    if (Number.isFinite(last) && last > 0 && now - last < PAIR_GUARD_MS) return false;
    storage.setItem(key, String(now));
    return true;
  } catch {
    return false;
  }
}

/** The switch route for a page (path and query), or null when the page wasn't a link from Figbloom with a company. */
export function switchPathFor(pathAndQuery: string | null | undefined): string | null {
  const next = safeNext(pathAndQuery ?? null);
  if (!next) return null;
  const company = new URL(next, "http://crm.invalid").searchParams.get("figbloom_company")?.trim();
  return company ? `${SWITCH_PATH}?next=${encodeURIComponent(next)}` : null;
}

/** Whether a switch happened in this browser in the last 5 minutes (the page's cookie header, or document.cookie). */
export function switchPaused(cookieHeader: string | null | undefined): boolean {
  return (cookieHeader ?? "").split(";").some((c) => c.trim().startsWith(`${SWITCH_PAUSE_COOKIE}=`) && c.trim().length > SWITCH_PAUSE_COOKIE.length + 1);
}
