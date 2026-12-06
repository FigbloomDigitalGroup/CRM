import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { AccountSwitchBodySchema } from "@/api/dto/figbloom";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { SWITCH_PAUSE_COOKIE, switchPauseCookieOptions, switchStartPath } from "@/auth/figbloom/accountSwitch";
import { ATTEMPT_COOKIE, attemptCookieOptions } from "@/auth/figbloom/attemptCookie";
import { autoSignInEnabled } from "@/auth/figbloom/autoSignIn";
import { figbloomBarEnabled } from "@/auth/figbloom/bar";
import { safeNext } from "@/auth/figbloom/settings";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { ApiError } from "@/lib/apiErrors";
import { activeSessionOf, portalAccountCanEnter } from "@/services/accountSwitchService";

export const dynamic = "force-dynamic";

const refused = (message: string) => new ApiError(409, "ACCOUNT_SWITCH_REFUSED", message);

/**
 * The Figbloom bar's `figbloom-bar-account-mismatch` (src/auth/figbloom/accountSwitch.ts): the portal is signed in as
 * another account than CRM. A same-origin POST (the middleware's CSRF check applies), body AccountSwitchBodySchema
 * (src/api/dto/figbloom.ts). Only when `productSub` is this session's own Figbloom sub, and `portalSub` is a CRM user
 * with an active membership somewhere, the answer says where to go: Figbloom sign-in by itself, back to `next`. CRM's
 * session is replaced at the callback only if the account Figbloom answers with can get in, and kept otherwise; never
 * the portal's. Refusals are 409 ACCOUNT_SWITCH_REFUSED (the page then shows its own notice); also within 5 minutes of
 * a switch. Absent (404) unless the bar and automatic sign-in are both on.
 */
export async function POST(request: Request) {
  return handleRoute(async () => {
    if (!figbloomBarEnabled() || !autoSignInEnabled()) throw new ApiError(404, "NOT_FOUND", "Not found");
    const body = await parseJsonBody(request, AccountSwitchBodySchema);
    const jar = await cookies();
    if (jar.get(SWITCH_PAUSE_COOKIE)?.value) throw refused("CRM switched accounts a moment ago.");
    const session = await activeSessionOf(jar.get(SESSION_COOKIE_NAME)?.value);
    if (!session || session.identitySub !== body.productSub) throw refused("That isn't the account CRM is signed in as.");
    if (body.portalSub === body.productSub || !(await portalAccountCanEnter(body.portalSub))) {
      throw refused("Figbloom's account can't use CRM, so CRM stays as it is.");
    }

    const response = NextResponse.json({ ok: true, location: switchStartPath(safeNext(body.next ?? null), "any") });
    response.cookies.set(SWITCH_PAUSE_COOKIE, "1", switchPauseCookieOptions());
    // a fresh attempt: no sign-in left over from earlier
    response.cookies.set(ATTEMPT_COOKIE, "", { path: attemptCookieOptions.path, maxAge: 0 });
    return response;
  });
}
