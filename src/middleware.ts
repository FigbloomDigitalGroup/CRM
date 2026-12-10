import { NextResponse, type NextRequest } from "next/server";
import { allowedOrigins, isCsrfProtectedRequest, isSameOriginRequest } from "@/lib/csrf";
import { figbloomPageRedirect } from "@/auth/figbloom/pageRedirect";
import { AUTO_TRIED_COOKIE, autoSignInTarget, CRM_SESSION_COOKIE, isSpeculative, SPECULATIVE_REFUSAL_STATUS } from "@/auth/figbloom/autoSignIn";
import { barPageHeaders } from "@/auth/figbloom/bar";
import { CRM_URL_HEADER } from "@/auth/figbloom/accountSwitch";

/**
 * Every request gets one id (P1.02, FIG-1124), kept if the caller sent a usable one (same rule as `newRequestId` in
 * `src/lib/apiErrors.ts`, repeated here because that module reaches the database client). It goes to the route on the
 * request headers (so `handleRoute` and the logger use the same id, with the path and method for the metrics) and back to
 * the caller on the response.
 *
 * Then, all before any page or route runs:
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
function requestIdFor(incoming: string | null): string {
  const clean = incoming?.trim();
  return clean && /^[A-Za-z0-9._:-]{8,128}$/.test(clean) ? clean : crypto.randomUUID();
}

function passThrough(
  request: NextRequest,
  requestId: string,
  extra: { requestHeaders?: Headers; responseHeaders?: Record<string, string> } = {},
) {
  const headers = new Headers(extra.requestHeaders ?? request.headers);
  headers.set("x-request-id", requestId);
  headers.set("x-fb-path", request.nextUrl.pathname);
  headers.set("x-fb-method", request.method);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("x-request-id", requestId);
  for (const [name, value] of Object.entries(extra.responseHeaders ?? {})) res.headers.set(name, value);
  return res;
}

export function middleware(request: NextRequest) {
  const requestId = requestIdFor(request.headers.get("x-request-id"));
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
    if (isApi) return passThrough(request, requestId);
    // the page asked for, for the organisation layout (a layout can't see the URL): a ?figbloom_company= link to an
    // organisation the person isn't in switches accounts (src/auth/figbloom/accountSwitch.ts). Always set here, so a
    // header sent by the browser is never trusted.
    const forwarded = new Headers(request.headers);
    forwarded.set(CRM_URL_HEADER, `${pathname}${request.nextUrl.search}`);
    return passThrough(request, requestId, { requestHeaders: forwarded, responseHeaders: barPageHeaders() });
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
  if (ok) return passThrough(request, requestId);

  // Same shape as `buildErrorResponse` (src/lib/apiErrors.ts), built inline
  // because that module reaches the database client, which this file must not load.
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
