import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getClientInfo } from "@/app/api/_lib/clientRequest";
import { setSessionCookie } from "@/app/api/_lib/sessionCookie";
import { ATTEMPT_COOKIE, decodeAttempt } from "@/auth/figbloom/attemptCookie";
import { AUTO_TRIED_COOKIE, clearAutoTriedCookie, isQuietError, loggableError, quietLoginPath } from "@/auth/figbloom/autoSignIn";
import { exchangeCode, FigbloomSignInError, verifyIdToken } from "@/auth/figbloom/oidc";
import { ERROR_PATH, figbloomSettings, figbloomSignInEnabled } from "@/auth/figbloom/settings";
import { signInWithFigbloom } from "@/services/figbloomSignInService";
import { activeSessionOf, endSessionForSwitch, switchTargetUser } from "@/services/accountSwitchService";
import { SESSION_COOKIE_NAME } from "@/auth/session";

export const dynamic = "force-dynamic";

/**
 * Where Figbloom's sign-in page sends the browser back (ERP/CRM_COGNITO_CONTRACT.md section 2): checks the state,
 * exchanges the code with CRM's client secret, verifies the ID token, then issues CRM's own session cookie and goes
 * to `next`, the person's first organisation, or "awaiting access". Every refusal goes to the error page, never to
 * /login (which would loop straight back to the sign-in page).
 */
export async function GET(request: Request) {
  if (!figbloomSignInEnabled()) return new NextResponse("Not found", { status: 404 });
  const settings = figbloomSettings();
  const url = new URL(request.url);
  const fail = (code: string) => {
    const response = NextResponse.redirect(new URL(`${ERROR_PATH}?code=${encodeURIComponent(code)}`, settings.appBaseUrl));
    response.cookies.delete(ATTEMPT_COOKIE);
    return response;
  };

  const jar = await cookies();
  const attempt = decodeAttempt(jar.get(ATTEMPT_COOKIE)?.value);
  const error = url.searchParams.get("error");
  // an account switch (src/auth/figbloom/accountSwitch.ts) never ends on an error page or /login: whatever goes wrong,
  // CRM's session is kept and the person goes back to the page they were on
  const keepSession = () => {
    const response = NextResponse.redirect(new URL(attempt?.next ?? "/", settings.appBaseUrl));
    response.headers.set("Cache-Control", "no-store");
    response.cookies.delete(ATTEMPT_COOKIE);
    return response;
  };
  if (error && attempt?.switchTo) {
    if (!isQuietError(error)) console.warn(`[figbloom-sign-in] an account switch came back with error=${loggableError(error)}`);
    return keepSession();
  }
  // an automatic attempt Figbloom couldn't answer without the person (login_required: no Figbloom session;
  // interaction_required, consent_required): /login as usual, no error banner, the page kept; the pause cookie stops
  // another automatic try. Any other error on it is a fault: logged (its code only) and the error page.
  if (error && attempt?.auto) {
    if (isQuietError(error)) {
      const response = NextResponse.redirect(new URL(quietLoginPath(attempt.next), settings.appBaseUrl));
      response.cookies.delete(ATTEMPT_COOKIE);
      return response;
    }
    console.warn(`[figbloom-sign-in] an automatic sign-in came back with error=${loggableError(error)}`);
  }
  // the person cancelled, or Cognito refused (e.g. an expired page): start again from the error page
  if (error) return fail("sign_in_failed");

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  // no attempt: a "Forgot password" finished on the sign-in page, or the cookie expired; just sign in again
  if (!attempt) return NextResponse.redirect(new URL("/login", settings.appBaseUrl));
  if (!code || !state || state !== attempt.state) return fail("state_mismatch");

  try {
    const idToken = await exchangeCode(settings, code, attempt.codeVerifier);
    const identity = await verifyIdToken(settings, idToken);
    const previous = jar.get(SESSION_COOKIE_NAME)?.value;
    if (attempt.switchTo) {
      // only an account that can get in replaces CRM's session (and not the same person again)
      const target = await switchTargetUser(identity, attempt.switchTo, attempt.next);
      const current = previous ? await activeSessionOf(previous) : null;
      if (!target || target === current?.userId) return keepSession();
    }
    const session = await signInWithFigbloom(identity, getClientInfo(request));
    // switched: the previous CRM session ends (only CRM's)
    if (attempt.switchTo && previous) await endSessionForSwitch(previous, attempt.switchTo);
    const destination = attempt.next ?? (session.organizationSlug ? `/o/${session.organizationSlug}` : "/");
    const response = NextResponse.redirect(new URL(destination, settings.appBaseUrl));
    setSessionCookie(response, session.token, session.expiresAt);
    response.cookies.delete(ATTEMPT_COOKIE);
    // signed in: automatic sign-in may start again next time (after a sign-out, say)
    response.cookies.set(AUTO_TRIED_COOKIE, "", clearAutoTriedCookie);
    return response;
  } catch (err) {
    if (attempt.switchTo) {
      console.error("[figbloom-sign-in] an account switch failed; CRM's session is kept:", err instanceof Error ? err.name : err);
      return keepSession();
    }
    if (err instanceof FigbloomSignInError) return fail(err.code);
    console.error("[figbloom-sign-in] callback failed:", err instanceof Error ? err.message : err);
    return fail("sign_in_failed");
  }
}
