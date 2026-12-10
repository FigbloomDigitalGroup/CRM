import { NextResponse } from "next/server";
import { ATTEMPT_COOKIE, attemptCookieOptions, encodeAttempt } from "@/auth/figbloom/attemptCookie";
import {
  AUTO_PARAM,
  AUTO_TRIED_COOKIE,
  autoSignInEnabled,
  autoTriedCookieOptions,
  isSpeculative,
  SPECULATIVE_REFUSAL_STATUS,
} from "@/auth/figbloom/autoSignIn";
import { newSignInAttempt } from "@/auth/figbloom/oidc";
import { SWITCH_PARAM } from "@/auth/figbloom/accountSwitch";
import { authorizeUrl, figbloomSettings, figbloomSignInEnabled, safeNext } from "@/auth/figbloom/settings";

export const dynamic = "force-dynamic";

/**
 * Starts a Figbloom sign-in (ERP/CRM_COGNITO_CONTRACT.md section 2): a fresh state and PKCE verifier, kept in a
 * short-lived cookie for the callback, and the browser sent to Figbloom's sign-in page. `next` (a path in CRM) is
 * where the person lands afterwards. With the switch off this route doesn't exist.
 *
 * `auto=1` (sign-in without a click, src/auth/figbloom/autoSignIn.ts): asks Figbloom with prompt=none, marks the
 * attempt so a quiet error goes to /login, and sets the cookie that pauses automatic attempts for 5 minutes (no loop).
 * Ignored while FIGBLOOM_AUTO_SIGN_IN is off (a normal attempt).
 */
export async function GET(request: Request) {
  if (!figbloomSignInEnabled()) return new NextResponse("Not found", { status: 404 });
  const settings = figbloomSettings();
  const params = new URL(request.url).searchParams;
  const next = safeNext(params.get("next"));
  const auto = params.get(AUTO_PARAM) === "1" && autoSignInEnabled();
  // an account switch (src/auth/figbloom/accountSwitch.ts), only ever automatic
  const mode = params.get(SWITCH_PARAM);
  const switchTo = auto && (mode === "any" || mode === "link") ? mode : undefined;

  // the browser looking ahead (a prerender or prefetch from the Figbloom bar) never starts an attempt: 425, never a 2xx
  // (the browser would keep that as the page and the click would do nothing), and no cookie is written, so a sign-in
  // under way in another tab is left alone; the real click starts its own
  if (isSpeculative(request.headers)) {
    return new NextResponse(null, { status: SPECULATIVE_REFUSAL_STATUS, headers: { "Cache-Control": "no-store" } });
  }
  // (Unlike Accounting, an automatic start doesn't step aside for an attempt under way in another tab: CRM's /login
  // starts a fresh attempt itself, so going there instead would replace that attempt just the same.)
  const { state, codeVerifier, codeChallenge } = newSignInAttempt();

  const response = NextResponse.redirect(authorizeUrl(settings, state, codeChallenge, auto ? { prompt: "none" } : {}));
  response.cookies.set(ATTEMPT_COOKIE, encodeAttempt({ state, codeVerifier, next, ...(auto ? { auto: true } : {}), ...(switchTo ? { switchTo } : {}) }), attemptCookieOptions);
  if (auto) response.cookies.set(AUTO_TRIED_COOKIE, "1", autoTriedCookieOptions());
  response.headers.set("Cache-Control", "no-store");
  return response;
}
