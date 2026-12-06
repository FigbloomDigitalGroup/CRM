import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SWITCH_PAUSE_COOKIE, switchPauseCookieOptions, switchStartPath } from "@/auth/figbloom/accountSwitch";
import { ATTEMPT_COOKIE, attemptCookieOptions } from "@/auth/figbloom/attemptCookie";
import { autoSignInEnabled, isSpeculative, SPECULATIVE_REFUSAL_STATUS } from "@/auth/figbloom/autoSignIn";
import { figbloomSettings, safeNext } from "@/auth/figbloom/settings";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { linkSwitchWanted } from "@/services/accountSwitchService";

export const dynamic = "force-dynamic";

/**
 * A link from Figbloom (?figbloom_company=) reached an organisation the signed-in person isn't an active member of:
 * sign in again by itself as the account Figbloom is signed in as, back to the page (src/auth/figbloom/accountSwitch.ts).
 * The organisation layout and "/" send people here.
 *
 * Nothing ends here: CRM's session is replaced at the callback only if the new account is an active member of that
 * organisation, and kept otherwise (the person then sees the page as before). The route checks the need again
 * itself; look-ahead requests get 425 and change nothing. Once per 5 minutes per browser: while paused, when no switch
 * is needed, or with automatic sign-in off, it just goes on to the page.
 */
export async function GET(request: Request) {
  const next = safeNext(new URL(request.url).searchParams.get("next")) ?? "/";
  if (isSpeculative(request.headers)) {
    return new NextResponse(null, { status: SPECULATIVE_REFUSAL_STATUS, headers: { "Cache-Control": "no-store" } });
  }
  const base = autoSignInEnabled() ? figbloomSettings().appBaseUrl : new URL(request.url).origin;
  // every answer sets the pause, whatever it decides: the layout and "/" can never send the person here twice in a row
  const to = (path: string) => {
    const response = NextResponse.redirect(new URL(path, base));
    response.headers.set("Cache-Control", "no-store");
    response.cookies.set(SWITCH_PAUSE_COOKIE, "1", switchPauseCookieOptions());
    return response;
  };
  const jar = await cookies();
  // the same decision the layout and "/" made (they may disagree if something changed meanwhile: then the page)
  const wanted = await linkSwitchWanted({
    token: jar.get(SESSION_COOKIE_NAME)?.value,
    paused: !!jar.get(SWITCH_PAUSE_COOKIE)?.value,
    next,
  });
  if (!wanted) return to(next);

  const response = to(switchStartPath(next, "link"));
  // a fresh attempt: no sign-in left over from earlier
  response.cookies.set(ATTEMPT_COOKIE, "", { path: attemptCookieOptions.path, maxAge: 0 });
  return response;
}
