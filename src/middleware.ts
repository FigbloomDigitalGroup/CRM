import { NextResponse, type NextRequest } from "next/server";
import { allowedOrigins, isCsrfProtectedRequest, isSameOriginRequest } from "@/lib/csrf";
import { figbloomPageRedirect } from "@/auth/figbloom/pageRedirect";
import { AUTO_TRIED_COOKIE, autoSignInTarget, CRM_SESSION_COOKIE, isSpeculative, SPECULATIVE_REFUSAL_STATUS } from "@/auth/figbloom/autoSignIn";
import { barPageHeaders } from "@/auth/figbloom/bar";
import { CRM_URL_HEADER } from "@/auth/figbloom/accountSwitch";

/**
 * Four jobs, all before any page or route runs:
 *
 * 1. Sign-in without a click (ERP PORTAL_CONTRACT.md 5.2; src/auth/figbloom/autoSignIn.ts): someone arriving from
 *    Figbloom (`?figbloom_company=` or `?figbloom=1`) without a CRM session starts Figbloom sign-in by itself, and comes
 *    back to the page. A look-ahead request (the bar's prerender) gets 425 and starts nothing. Off unless
 *    COGNITO_SIGN_IN=on (and FIGBLOOM_AUTO_SIGN_IN isn't off).
 * 2. Figbloom sign-in (ERP/CRM_COGNITO_CONTRACT.md). With `COGNITO_SIGN_IN=on`, /login goes to Figbloom's sign-in page,
 *    and /forgot-password and /reset-password to its "Forgot password". The frozen pages themselves are not touched;
 *    with the switch off (the default) nothing here redirects.
 * 3. CSRF enforcement on the cookie-authenticated API (FIG-802); see `src/lib/csrf.ts` for the rule. Refusals use the
 *    standard error envelope so clients handle them like any other API error.
 * 4. The Figbloom bar (FIGBLOOM_BAR=on, PORTAL_CONTRACT.md 5.3): pages say a prerender from another Figbloom product may
 *    be kept. Nothing is added while it is off.
 *
 * Runs on the Node.js runtime so the switches are read on every request, not baked in when the image is built.
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");

  if (!isApi) {
    const auto = autoSignInTarget({
      url: request.nextUrl,
      signedIn: !!request.cookies.get(CRM_SESSION_COOKIE)?.value,
      triedRecently: !!request.cookies.get(AUTO_TRIED_COOKIE)?.value,
    });
    if (auto) {
      // the browser looking ahead gets 425 (never a 2xx, which it would keep as the page): no sign-in starts, and the
      // real click comes back here and starts it
      if (isSpeculative(request.headers)) {
        return new NextResponse(null, { status: SPECULATIVE_REFUSAL_STATUS, headers: { "Cache-Control": "no-store" } });
      }
      const response = NextResponse.redirect(new URL(auto, request.url));
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
  }

  const redirect = figbloomPageRedirect(pathname, request.nextUrl.searchParams);
  if (redirect) return NextResponse.redirect(new URL(redirect, request.url));

  if (!isCsrfProtectedRequest(request.method, pathname)) {
    if (isApi) return NextResponse.next();
    const headers = barPageHeaders();
    // the page asked for, for the organisation layout (a layout can't see the URL): a ?figbloom_company= link to an
    // organisation the person isn't in switches accounts (src/auth/figbloom/accountSwitch.ts). Always set here, so a
    // header sent by the browser is never trusted.
    const forwarded = new Headers(request.headers);
    forwarded.set(CRM_URL_HEADER, `${pathname}${request.nextUrl.search}`);
    const response = NextResponse.next({ request: { headers: forwarded } });
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  }

  const allowed = allowedOrigins({
    requestUrl: request.url,
    host: request.headers.get("host"),
    forwardedHost: request.headers.get("x-forwarded-host"),
    forwardedProto: request.headers.get("x-forwarded-proto"),
    appBaseUrl: process.env.APP_BASE_URL,
  });
  const ok = isSameOriginRequest(
    { origin: request.headers.get("origin"), referer: request.headers.get("referer") },
    allowed,
  );
  if (ok) return NextResponse.next();

  // Same shape as `buildErrorResponse` (src/lib/apiErrors.ts), built inline
  // because that module reaches the database client, which this file must not load.
  const requestId = crypto.randomUUID();
  const message = "Cross-origin request rejected: Origin does not match this app.";
  return NextResponse.json(
    { error: message, code: "CSRF_REJECTED", message, fieldErrors: [], requestId },
    { status: 403, headers: { "x-request-id": requestId } },
  );
}

export const config = {
  runtime: "nodejs",
  matcher: [
    "/api/orgs/:path*",
    "/api/auth/:path*",
    "/api/me/:path*",
    "/api/session/:path*",
    "/api/platform/:path*",
    "/login",
    "/forgot-password",
    "/reset-password",
    // sign-in without a click and the bar's prerender header (both off by default)
    "/",
    "/o/:path*",
  ],
};
