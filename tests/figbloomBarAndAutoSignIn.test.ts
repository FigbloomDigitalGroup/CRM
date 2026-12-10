import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The Figbloom bar (ERP PORTAL_CONTRACT.md 5) and sign-in without a click (5.2, 11.3), CRM's side. Both are off by
 * default: with the switches off CRM answers exactly as before. Look-ahead requests (the bar's prerender) never get a
 * 2xx while a sign-in would start: a 204 made clicking the link do nothing (Accounting's production, 2026-12-05).
 */

const cookieJar = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (cookieJar.value ? { value: cookieJar.value } : undefined) }) }));

import { encodeAttempt, decodeAttempt } from "../src/auth/figbloom/attemptCookie";
import {
  AUTO_TRIED_COOKIE,
  autoSignInEnabled,
  autoSignInTarget,
  cameFromFigbloom,
  CRM_SESSION_COOKIE,
  isQuietError,
  loggableError,
  quietLoginPath,
  returnPathFor,
  SPECULATIVE_REFUSAL_STATUS,
} from "../src/auth/figbloom/autoSignIn";
import {
  barCspSources,
  barPageHeaders,
  barScriptUrl,
  figbloomBarEnabled,
  pageNameFor,
  portalHomeUrl,
  portalSignOutUrl,
  portalUrl,
} from "../src/auth/figbloom/bar";
import { SESSION_COOKIE_NAME } from "../src/auth/session";
import { middleware } from "../src/middleware";

const BASE = "https://crm.example.test";
const SIGN_IN = {
  COGNITO_SIGN_IN: "on",
  COGNITO_REGION: "eu-west-1",
  COGNITO_CUSTOMERS_POOL_ID: "eu-west-1_TEST",
  COGNITO_CUSTOMERS_DOMAIN: "https://figbloom-test.auth.eu-west-1.amazoncognito.com",
  CRM_WEB_CLIENT_ID: "crmclient",
  CRM_WEB_CLIENT_SECRET: "not-a-real-secret",
  APP_BASE_URL: BASE,
};
const BAR = { FIGBLOOM_BAR: "on", PLATFORM_LINK_ENABLED: "true" };
const C = "0b8e1a3c-2222-4333-8444-955566667777";
const at = (path: string) => new URL(path, BASE);
const target = (path: string, over: { signedIn?: boolean; triedRecently?: boolean } = {}, env: Record<string, string> = SIGN_IN) =>
  autoSignInTarget({ url: at(path), signedIn: false, triedRecently: false, ...over }, env);
const nextOf = (t: string | null) => (t ? at(t).searchParams.get("next") : null);
const stub = (env: Record<string, string>) => {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
};
const request = (path: string, init: { headers?: Record<string, string>; cookies?: Record<string, string>; method?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookies) headers.set("cookie", Object.entries(init.cookies).map(([k, v]) => `${k}=${v}`).join("; "));
  return new NextRequest(new URL(path, BASE), { headers, method: init.method ?? "GET" });
};

afterEach(() => {
  vi.unstubAllEnvs();
  cookieJar.value = undefined;
});

describe("the Figbloom bar's settings", () => {
  it("is on only with FIGBLOOM_BAR=on and the platform link", () => {
    expect(figbloomBarEnabled({})).toBe(false);
    expect(figbloomBarEnabled({ FIGBLOOM_BAR: "on" })).toBe(false);
    expect(figbloomBarEnabled({ FIGBLOOM_BAR: " ON ", PLATFORM_LINK_ENABLED: "true" })).toBe(true);
  });

  it("uses the portal's https address only, and builds the script, home and sign-out addresses from it", () => {
    expect(portalUrl({})).toBe("https://erp.figbloom.org");
    expect(portalUrl({ FIGBLOOM_PORTAL_URL: "http://erp.example.test" })).toBe("https://erp.figbloom.org");
    expect(portalUrl({ FIGBLOOM_PORTAL_URL: "https://user:pw@erp.example.test" })).toBe("https://erp.figbloom.org");
    expect(portalUrl({ FIGBLOOM_PORTAL_URL: "https://erp-staging.figbloom.org/x" })).toBe("https://erp-staging.figbloom.org");
    expect(barScriptUrl({})).toBe("https://erp.figbloom.org/bar/v1/bar.js");
    expect(portalHomeUrl({})).toBe("https://erp.figbloom.org/home");
    const out = new URL(portalSignOutUrl(BASE, {}));
    expect(out.origin + out.pathname).toBe("https://erp.figbloom.org/auth/figbloom/sign-out");
    expect(out.searchParams.get("return")).toBe(`${BASE}/auth/figbloom/signed-out`);
  });

  it("lists the contract's CSP entries, and the prerender header only while on", () => {
    expect(barCspSources({})).toEqual({
      "script-src": ["https://erp.figbloom.org", "'inline-speculation-rules'"],
      "style-src": ["https://erp.figbloom.org"],
      "connect-src": ["https://erp.figbloom.org"],
      "img-src": ["https://erp.figbloom.org"],
    });
    expect(barPageHeaders({})).toEqual({});
    expect(barPageHeaders(BAR)).toEqual({ "Supports-Loading-Mode": "credentialed-prerender" });
  });

  it("names pages by their section only, never a record", () => {
    expect(pageNameFor("/o/acme")).toBe("Home");
    expect(pageNameFor("/o/acme/deals/3f1c?tab=1")).toBe("Deals");
    expect(pageNameFor("/o/acme/leads/123")).toBe("Leads");
    expect(pageNameFor("/o/acme/settings#x")).toBe("Settings");
    expect(pageNameFor("/o/acme/unknown")).toBe("Figbloom CRM");
    expect(pageNameFor("/login")).toBe("Figbloom CRM");
  });

  it("pages get the prerender header from the middleware only while the bar is on", () => {
    expect(middleware(request("/o/acme/deals")).headers.get("supports-loading-mode")).toBeNull();
    stub(BAR);
    expect(middleware(request("/o/acme/deals")).headers.get("supports-loading-mode")).toBe("credentialed-prerender");
    expect(middleware(request("/api/orgs/acme/x")).headers.get("supports-loading-mode")).toBeNull();
  });
});

describe("sign-out with the bar on", () => {
  const signOut = async () => {
    const { POST } = await import("../src/app/api/auth/logout/route");
    return POST(new Request(`${BASE}/api/auth/logout`, { method: "POST" }));
  };

  it("ends with the portal's sign-out for every kind of session, Figbloom or password", async () => {
    stub({ ...BAR, APP_BASE_URL: BASE });
    // password sign-in (Figbloom sign-in off)
    const password = await (await signOut()).json();
    expect(password.logoutUrl).toBe(portalSignOutUrl(BASE, {}));
    // Figbloom sign-in on
    stub(SIGN_IN);
    expect((await (await signOut()).json()).logoutUrl).toBe(portalSignOutUrl(BASE, {}));
  });

  it("without the bar: Figbloom's own sign-out with Figbloom sign-in, nothing with a password, as before; the pause cookie is cleared", async () => {
    const plain = await signOut();
    expect(await plain.json()).toEqual({ ok: true });
    expect(plain.headers.get("set-cookie")).toMatch(new RegExp(`${AUTO_TRIED_COOKIE}=; Path=/; [^]*Max-Age=0`));
    stub(SIGN_IN);
    expect(new URL((await (await signOut()).json()).logoutUrl).pathname).toBe("/logout");
  });
});

describe("sign-in without a click: when it starts", () => {
  it("on with Figbloom sign-in, unless FIGBLOOM_AUTO_SIGN_IN=off; never without Figbloom sign-in", () => {
    expect(autoSignInEnabled(SIGN_IN)).toBe(true);
    expect(autoSignInEnabled({ ...SIGN_IN, FIGBLOOM_AUTO_SIGN_IN: " OFF " })).toBe(false);
    expect(autoSignInEnabled({ ...SIGN_IN, COGNITO_SIGN_IN: "off" })).toBe(false);
    expect(autoSignInEnabled({})).toBe(false);
    expect(CRM_SESSION_COOKIE).toBe(SESSION_COOKIE_NAME);
  });

  it("a link from the portal or the bar starts Figbloom sign-in, back to the page asked for", () => {
    const t = target(`/o/acme/leads?figbloom_company=${C}`);
    expect(t).toMatch(/^\/auth\/figbloom\/start\?auto=1&next=/);
    expect(nextOf(t)).toBe(`/o/acme/leads?figbloom_company=${C}`);
    expect(nextOf(target(`/?figbloom_company=${C}`))).toBe(`/?figbloom_company=${C}`);
    expect(nextOf(target("/o/acme?figbloom=1"))).toBe("/o/acme?figbloom=1");
    expect(cameFromFigbloom(at(`/x?figbloom_company=${C}`))).toBe(true);
  });

  it("nothing starts without the flag, when signed in, within the pause, or with a switch off", () => {
    expect(target("/o/acme/leads")).toBeNull();
    expect(target("/login")).toBeNull();
    expect(target("/o/acme?figbloom_company=")).toBeNull();
    expect(target("/o/acme?figbloom=0")).toBeNull();
    expect(target(`/o/acme?figbloom_company=${C}`, { signedIn: true })).toBeNull();
    expect(target(`/o/acme?figbloom_company=${C}`, { triedRecently: true })).toBeNull();
    expect(target(`/o/acme?figbloom_company=${C}`, {}, { ...SIGN_IN, FIGBLOOM_AUTO_SIGN_IN: "off" })).toBeNull();
    expect(target(`/o/acme?figbloom_company=${C}`, {}, { ...SIGN_IN, COGNITO_SIGN_IN: "off" })).toBeNull();
    expect(target(`/auth/figbloom/callback?figbloom_company=${C}`)).toBeNull();
    expect(target(`/api/orgs/acme?figbloom_company=${C}`)).toBeNull();
  });

  it("the return path is always a path in CRM", () => {
    for (const url of [at("//evil.test/x?figbloom=1"), at("/\\evil.test?figbloom=1"), at("/auth/figbloom/start?figbloom=1"), at("/api/x?figbloom=1")]) {
      const back = returnPathFor(url);
      expect(back.startsWith("/")).toBe(true);
      expect(back.startsWith("//")).toBe(false);
      expect(back).not.toMatch(/\\|^\/auth\/|^\/api\//);
      expect(new URL(back, BASE).origin).toBe(BASE);
    }
    expect(returnPathFor(at(`/login?figbloom_company=${C}&next=${encodeURIComponent("/o/acme/deals")}`))).toBe("/o/acme/deals");
    // /login without a page to hold (or a bad one): "/" with the company, so the right organisation opens (review 6)
    expect(returnPathFor(at(`/login?figbloom_company=${C}&next=${encodeURIComponent("//evil.test")}`))).toBe(`/?figbloom_company=${C}`);
    expect(returnPathFor(at(`/login?figbloom_company=${C}`))).toBe(`/?figbloom_company=${C}`);
    expect(nextOf(target(`/login?figbloom_company=${C}`))).toBe(`/?figbloom_company=${C}`);
    expect(returnPathFor(at("/login?figbloom=1"))).toBe("/");
    expect(returnPathFor(at(`/login?figbloom_company=${"x".repeat(600)}`))).toBe("/");
    expect(returnPathFor(at(`/o/acme/leads?figbloom_company=${"x".repeat(600)}`))).toBe("/o/acme/leads");
  });
});

describe("sign-in without a click: the middleware", () => {
  it("redirects a visit from Figbloom with no session to the automatic start, and leaves everyone else alone", () => {
    stub(SIGN_IN);
    const res = middleware(request(`/o/acme/deals?figbloom_company=${C}`));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/auth/figbloom/start");
    expect(location.searchParams.get("auto")).toBe("1");
    expect(location.searchParams.get("next")).toBe(`/o/acme/deals?figbloom_company=${C}`);
    expect(res.headers.get("cache-control")).toBe("no-store");

    expect(middleware(request(`/o/acme/deals?figbloom_company=${C}`, { cookies: { [CRM_SESSION_COOKIE]: "t" } })).headers.get("location")).toBeNull();
    expect(middleware(request(`/o/acme/deals?figbloom_company=${C}`, { cookies: { [AUTO_TRIED_COOKIE]: "1" } })).headers.get("location")).toBeNull();
    expect(middleware(request("/o/acme/deals")).headers.get("location")).toBeNull();
    // /login with the flag: the automatic start, holding its own next
    const login = middleware(request(`/login?figbloom_company=${C}&next=%2Fo%2Facme`));
    expect(new URL(login.headers.get("location")!).searchParams.get("next")).toBe("/o/acme");
    // /login without it: Figbloom sign-in as before (no prompt=none)
    expect(new URL(middleware(request("/login")).headers.get("location")!).searchParams.get("auto")).toBeNull();
  });

  it("answers a look-ahead request with 425, never a 2xx, and sets nothing", () => {
    stub(SIGN_IN);
    for (const purpose of ["prefetch;prerender", "prefetch"]) {
      const res = middleware(request(`/o/acme?figbloom_company=${C}`, { headers: { "sec-purpose": purpose } }));
      expect(res.status).toBe(SPECULATIVE_REFUSAL_STATUS);
      expect(res.status).toBe(425);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });

  it("with Figbloom sign-in off, nothing redirects", () => {
    expect(middleware(request(`/o/acme?figbloom_company=${C}`)).headers.get("location")).toBeNull();
    expect(middleware(request("/login")).headers.get("location")).toBeNull();
  });
});

describe("sign-in without a click: the start and callback routes", () => {
  const start = async (query: string, headers: Record<string, string> = {}) => {
    const { GET } = await import("../src/app/auth/figbloom/start/route");
    return GET(new Request(`${BASE}/auth/figbloom/start${query}`, { headers }));
  };
  const callback = async (query: string) => {
    const { GET } = await import("../src/app/auth/figbloom/callback/route");
    return GET(new Request(`${BASE}/auth/figbloom/callback${query}`));
  };

  it("an automatic start asks Figbloom with prompt=none, marks the attempt and sets the 5-minute pause cookie", async () => {
    stub(SIGN_IN);
    const res = await start(`?auto=1&next=${encodeURIComponent("/o/acme/leads")}`);
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("prompt")).toBe("none");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    const cookies = res.headers.get("set-cookie")!;
    expect(cookies).toMatch(new RegExp(`${AUTO_TRIED_COOKIE}=1; Path=/; Expires=[^;]+; Max-Age=300; [^,]*HttpOnly`));
    expect(decodeAttempt(/figbloom_signin=([^;]+)/.exec(cookies)![1])).toMatchObject({ next: "/o/acme/leads", auto: true });
  });

  it("a normal start is unchanged: no prompt, no pause cookie; auto=1 is ignored with the switch off", async () => {
    stub(SIGN_IN);
    const res = await start("?next=%2Fo%2Facme");
    expect(new URL(res.headers.get("location")!).searchParams.get("prompt")).toBeNull();
    expect(res.headers.get("set-cookie")).not.toMatch(new RegExp(AUTO_TRIED_COOKIE));
    expect(decodeAttempt(/figbloom_signin=([^;]+)/.exec(res.headers.get("set-cookie")!)![1])?.auto).toBeUndefined();
    vi.stubEnv("FIGBLOOM_AUTO_SIGN_IN", "off");
    const off = await start("?auto=1");
    expect(new URL(off.headers.get("location")!).searchParams.get("prompt")).toBeNull();
    expect(off.headers.get("set-cookie")).not.toMatch(new RegExp(AUTO_TRIED_COOKIE));
  });

  it("a look-ahead request to the start route gets 425 and no cookie of any kind", async () => {
    stub(SIGN_IN);
    for (const purpose of ["prefetch;prerender", "prefetch"]) {
      for (const query of ["?auto=1", "?next=%2Fo%2Facme"]) {
        const res = await start(query, { "sec-purpose": purpose });
        expect(res.status).toBe(425);
        expect(res.headers.get("set-cookie")).toBeNull();
        expect(res.headers.get("location")).toBeNull();
      }
    }
  });

  it("login_required, interaction_required and consent_required on an automatic attempt land quietly on /login, the page kept", async () => {
    stub(SIGN_IN);
    cookieJar.value = encodeAttempt({ state: "s", codeVerifier: "v", next: "/o/acme/leads", auto: true });
    for (const error of ["login_required", "interaction_required", "consent_required"]) {
      const res = await callback(`?error=${error}&state=s`);
      expect(res.headers.get("location")).toBe(`${BASE}/login?next=%2Fo%2Facme%2Fleads`);
      expect(res.headers.get("location")).not.toMatch(/error|code=/);
    }
    expect(quietLoginPath(null)).toBe("/login");
  });

  it("any other error on an automatic attempt is logged (code only) and shows the error page; a normal attempt's errors are unchanged", async () => {
    stub(SIGN_IN);
    cookieJar.value = encodeAttempt({ state: "s", codeVerifier: "v", next: "/o/acme", auto: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await callback("?error=invalid_request%3Cscript%3E&state=s");
    expect(res.headers.get("location")).toBe(`${BASE}/auth/figbloom/error?code=sign_in_failed`);
    expect(warn).toHaveBeenCalledWith("[figbloom-sign-in] an automatic sign-in came back with error=invalid_requestscript");
    warn.mockRestore();
    cookieJar.value = encodeAttempt({ state: "s", codeVerifier: "v", next: null });
    expect((await callback("?error=login_required&state=s")).headers.get("location")).toBe(`${BASE}/auth/figbloom/error?code=sign_in_failed`);
    expect(isQuietError(null)).toBe(false);
    expect(loggableError("<>")).toBe("unknown");
  });

  it("a successful sign-in clears the pause cookie, so a later visit from Figbloom may sign in by itself again", async () => {
    stub(SIGN_IN);
    cookieJar.value = encodeAttempt({ state: "s", codeVerifier: "v", next: "/o/acme/leads", auto: true });
    vi.resetModules();
    vi.doMock("../src/auth/figbloom/oidc", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../src/auth/figbloom/oidc")>()),
      exchangeCode: async () => "id-token",
      verifyIdToken: async () => ({ sub: "sub-1", email: "a@example.test", emailVerified: true, name: null }),
    }));
    vi.doMock("../src/services/figbloomSignInService", () => ({
      signInWithFigbloom: async () => ({ token: "t", expiresAt: new Date(Date.now() + 3_600_000), userId: "u", organizationSlug: "acme", awaitingAccess: false }),
    }));
    try {
      const res = await callback("?code=c&state=s");
      expect(res.headers.get("location")).toBe(`${BASE}/o/acme/leads`);
      expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${AUTO_TRIED_COOKIE}=; Path=/; [^]*Max-Age=0`));
    } finally {
      vi.doUnmock("../src/auth/figbloom/oidc");
      vi.doUnmock("../src/services/figbloomSignInService");
      vi.resetModules();
    }
  });
});
