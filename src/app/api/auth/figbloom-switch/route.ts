import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SWITCH_PAUSE_COOKIE, switchPauseCookieOptions, switchStartPath } from "@/auth/figbloom/accountSwitch";
import { ATTEMPT_COOKIE } from "@/auth/figbloom/attemptCookie";
import { autoSignInEnabled } from "@/auth/figbloom/autoSignIn";
import { figbloomBarEnabled } from "@/auth/figbloom/bar";
import { safeNext } from "@/auth/figbloom/settings";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { activeSessionOf, portalAccountCanEnter } from "@/services/accountSwitchService";

export const dynamic = "force-dynamic";

const answer = (status: number, code: string, message: string) => NextResponse.json({ error: message, code, message, fieldErrors: [] }, { status });

/**
 * The Figbloom bar's `figbloom-bar-account-mismatch` (src/auth/figbloom/accountSwitch.ts): the portal is signed in as
 * another account than CRM. A same-origin POST (the middleware's CSRF check applies) with `{ portalSub, productSub,
 * next }`. Only when `productSub` is this session's own Figbloom sub, and `portalSub` is a CRM user with an active
 * membership somewhere, the answer says where to go: Figbloom sign-in by itself, back to `next`. CRM's session is
 * replaced at the callback only if the account Figbloom answers with can get in, and kept otherwise; never the portal's.
 * Once per 5 minutes per browser (409 SWITCH_PAUSED). Absent (404) unless the bar and automatic sign-in are both on.
 */
export async function POST(request: Request) {
  if (!figbloomBarEnabled() || !autoSignInEnabled()) return answer(404, "NOT_FOUND", "Not found");
  const body = (await request.json().catch(() => null)) as { portalSub?: unknown; productSub?: unknown; next?: unknown } | null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const productSub = str(body?.productSub);
  const portalSub = str(body?.portalSub);
  const next = safeNext(str(body?.next) || null);
  const jar = await cookies();
  if (jar.get(SWITCH_PAUSE_COOKIE)?.value) return answer(409, "SWITCH_PAUSED", "CRM switched accounts a moment ago.");
  const session = await activeSessionOf(jar.get(SESSION_COOKIE_NAME)?.value);
  if (!session || !productSub || session.identitySub !== productSub) {
    return answer(409, "NOT_THIS_SESSION", "That isn't the account CRM is signed in as.");
  }
  if (portalSub === productSub || !(await portalAccountCanEnter(portalSub))) {
    return answer(409, "NO_ACCESS", "The portal's account can't use CRM, so CRM stays as it is.");
  }

  const response = NextResponse.json({ ok: true, location: switchStartPath(next, "any") });
  response.cookies.set(SWITCH_PAUSE_COOKIE, "1", switchPauseCookieOptions());
  // a fresh attempt: no sign-in left over from earlier
  response.cookies.set(ATTEMPT_COOKIE, "", { path: "/auth/figbloom", maxAge: 0 });
  return response;
}
