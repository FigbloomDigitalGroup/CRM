import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { logout } from "@/services/authService";
import { figbloomSettings, figbloomSignInEnabled, signOutUrl } from "@/auth/figbloom/settings";
import { AUTO_TRIED_COOKIE, clearAutoTriedCookie } from "@/auth/figbloom/autoSignIn";
import { figbloomBarEnabled, portalSignOutUrl } from "@/auth/figbloom/bar";

/** CRM's own address: APP_BASE_URL, else the address the request came to. */
function appBaseUrl(request: Request): string {
  const configured = process.env.APP_BASE_URL?.trim();
  return configured ? configured.replace(/\/+$/, "") : new URL(request.url).origin;
}

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    await logout(token);
  }

  // With the Figbloom bar on (ERP PORTAL_CONTRACT.md 5.4), every sign-out ends with the portal's sign-out, whatever the
  // session came from (Figbloom sign-in, a password, or Figbloom sign-in off): the bar draws from the portal's own
  // session, so that must end too. The portal ends its session and Figbloom's in one go and comes back to CRM's
  // signed-out page. Otherwise, with Figbloom sign-in, the browser also ends the sign-in page's own session, or /login
  // would sign it straight back in.
  const logoutUrl = figbloomBarEnabled()
    ? portalSignOutUrl(appBaseUrl(request))
    : figbloomSignInEnabled()
      ? signOutUrl(figbloomSettings())
      : null;
  const response = NextResponse.json(logoutUrl ? { ok: true, logoutUrl } : { ok: true });
  response.cookies.delete(SESSION_COOKIE_NAME);
  // a fresh visit from Figbloom may sign in by itself again (src/auth/figbloom/autoSignIn.ts)
  response.cookies.set(AUTO_TRIED_COOKIE, "", clearAutoTriedCookie);
  return response;
}
