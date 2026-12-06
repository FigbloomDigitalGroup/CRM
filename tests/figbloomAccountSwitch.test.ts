import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Switching CRM to the account the ERP portal is signed in as (src/auth/figbloom/accountSwitch.ts). Mike, 2026-12-06:
 * CRM kept one Figbloom account's session and showed "No active membership in organization figbloom" while the portal
 * was signed in as another. Two ways in (the bar's mismatch event, and a ?figbloom_company= link to an organisation
 * the person isn't in); only CRM's session ends; never more than once in 5 minutes.
 */

const jar = vi.hoisted(() => ({ values: {} as Record<string, string> }));
const oidc = vi.hoisted(() => ({
  identity: { sub: "", email: null as string | null, emailVerified: false, name: null as string | null },
  fail: false,
}));
vi.mock("../src/auth/figbloom/oidc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/figbloom/oidc")>()),
  exchangeCode: async () => {
    if (oidc.fail) throw new Error("token endpoint down");
    return "id-token";
  },
  verifyIdToken: async () => oidc.identity,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name in jar.values ? { name, value: jar.values[name] } : undefined) }),
  headers: async () => new Headers(),
}));

import { ATTEMPT_COOKIE, encodeAttempt, type SwitchMode } from "../src/auth/figbloom/attemptCookie";
import {
  CRM_URL_HEADER,
  PAIR_GUARD_MS,
  takePairGuard,
  SWITCH_PAUSE_COOKIE,
  switchPathFor,
  switchPaused,
  switchStartPath,
} from "../src/auth/figbloom/accountSwitch";
import { createSession, lookupSession, SESSION_COOKIE_NAME } from "../src/auth/session";
import { adminDb } from "../src/db/adminClient";
import { middleware } from "../src/middleware";
import { portalAccountCanEnter, switchNeededForLink } from "../src/services/accountSwitchService";
import { createTestMembership, createTestOrganization } from "./helpers/fixtures";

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
const stub = (env: Record<string, string>) => {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
};

beforeEach(() => {
  jar.values = {};
  oidc.fail = false;
  stub(SIGN_IN);
});
afterEach(() => vi.unstubAllEnvs());

/** A signed-in person (linked to Figbloom) with a membership in `member` only, and an organisation they aren't in. */
async function signedInElsewhere() {
  const mine = await createTestOrganization("Mine");
  const other = await createTestOrganization("Figbloomish");
  const { user } = await createTestMembership(mine.id, "SALES");
  const sub = randomUUID();
  await adminDb.user.update({ where: { id: user.id }, data: { identitySub: sub } });
  const session = await createSession(user.id);
  jar.values[SESSION_COOKIE_NAME] = session.token;
  return { mine, other, user, sub, token: session.token };
}

const getSwitch = async (next: string, headers: Record<string, string> = {}) => {
  const { GET } = await import("../src/app/auth/figbloom/switch/route");
  return GET(new Request(`${BASE}/auth/figbloom/switch?next=${encodeURIComponent(next)}`, { headers }));
};
const postSwitch = async (body: unknown) => {
  const { POST } = await import("../src/app/api/auth/figbloom-switch/route");
  return POST(new Request(`${BASE}/api/auth/figbloom-switch`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
};

/** Another Figbloom account (the portal's), a CRM user who is an active member of `organizationId`. */
async function portalAccount(organizationId: string) {
  const { user } = await createTestMembership(organizationId, "MANAGEMENT", "portal.account");
  const sub = randomUUID();
  await adminDb.user.update({ where: { id: user.id }, data: { identitySub: sub } });
  return { user, sub };
}

/** The callback of a switch attempt, as Figbloom answers it. */
const callback = async (mode: SwitchMode, next: string, query = "code=c&state=s") => {
  jar.values[ATTEMPT_COOKIE] = encodeAttempt({ state: "s", codeVerifier: "v", next, auto: true, switchTo: mode });
  const { GET } = await import("../src/app/auth/figbloom/callback/route");
  return GET(new Request(`${BASE}/auth/figbloom/callback?${query}`));
};
const newSessionCookie = (res: Response) => new RegExp(`${SESSION_COOKIE_NAME}=[A-Za-z0-9_-]{20,}`).test(res.headers.get("set-cookie") ?? "");

describe("the helpers", () => {
  it("switch only for a page from Figbloom with a company, back to the same page; the pauses", () => {
    expect(switchPathFor("/o/figbloom/leads?figbloom_company=T")).toBe(`/auth/figbloom/switch?next=${encodeURIComponent("/o/figbloom/leads?figbloom_company=T")}`);
    expect(switchPathFor("/o/figbloom/leads")).toBeNull();
    expect(switchPathFor("//evil.test/?figbloom_company=T")).toBeNull();
    expect(switchPathFor(null)).toBeNull();
    expect(switchStartPath("/o/x?figbloom_company=T", "link")).toBe(`/auth/figbloom/start?auto=1&switch=link&next=${encodeURIComponent("/o/x?figbloom_company=T")}`);
    expect(switchStartPath("//evil.test", "any")).toBe("/auth/figbloom/start?auto=1&switch=any&next=%2F");
    expect(switchPaused(`a=1; ${SWITCH_PAUSE_COOKIE}=1`)).toBe(true);
    expect(switchPaused(`${SWITCH_PAUSE_COOKIE}=`)).toBe(false);
    expect(switchPaused(null)).toBe(false);
  });

  it("the page's guard allows one try per account pair in 10 minutes, and says no without storage", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(takePairGuard(storage, "p", "c", 1_000)).toBe(true);
    expect(takePairGuard(storage, "p", "c", 1_000 + PAIR_GUARD_MS - 1)).toBe(false);
    expect(takePairGuard(storage, "p2", "c", 2_000)).toBe(true);
    expect(takePairGuard(storage, "p", "c", 1_000 + PAIR_GUARD_MS)).toBe(true);
    expect(takePairGuard(null, "p", "c")).toBe(false);
  });

  it("the middleware tells the organisation layout which page was asked for, never trusting the browser's header", () => {
    const res = middleware(new NextRequest(`${BASE}/o/figbloom/deals?figbloom_company=T`, { headers: { [CRM_URL_HEADER]: "/forged", cookie: `${SESSION_COOKIE_NAME}=t` } }));
    expect(res.headers.get(`x-middleware-request-${CRM_URL_HEADER}`)).toBe("/o/figbloom/deals?figbloom_company=T");
  });

  it("the start route marks a switch attempt, only an automatic one", async () => {
    const { GET } = await import("../src/app/auth/figbloom/start/route");
    const { decodeAttempt } = await import("../src/auth/figbloom/attemptCookie");
    const attemptOf = (res: Response) => decodeAttempt(/figbloom_signin=([^;]+)/.exec(res.headers.get("set-cookie")!)![1]);
    expect(attemptOf(await GET(new Request(`${BASE}${switchStartPath("/o/x", "link")}`)))).toMatchObject({ auto: true, switchTo: "link", next: "/o/x" });
    expect(attemptOf(await GET(new Request(`${BASE}/auth/figbloom/start?switch=any`)))?.switchTo).toBeUndefined();
  });
});

describe("a ?figbloom_company= link to an organisation the person isn't in", () => {
  it("starts a fresh automatic sign-in marked as a switch, back to the page, and ends nothing yet", async () => {
    const { other, token } = await signedInElsewhere();
    const next = `/o/${other.slug}/leads?figbloom_company=${randomUUID()}`;
    expect(await switchNeededForLink(token, next)).toBe(true);
    jar.values[ATTEMPT_COOKIE] = "left-over";

    const res = await getSwitch(next);
    expect(res.headers.get("location")).toBe(`${BASE}${switchStartPath(next, "link")}`);
    const cookies = res.headers.get("set-cookie")!;
    expect(cookies).toMatch(new RegExp(`${SWITCH_PAUSE_COOKIE}=1; Path=/; Expires=[^;]+; Max-Age=300`));
    expect(cookies).not.toMatch(new RegExp(`${SWITCH_PAUSE_COOKIE}=1;[^,]*HttpOnly`));
    expect(cookies).toMatch(new RegExp(`${ATTEMPT_COOKIE}=; Path=/auth/figbloom; [^,]*Max-Age=0`));
    expect((await lookupSession(token)).state).toBe("active");
    // no portal or Figbloom sign-out on the way
    expect(res.headers.get("location")).not.toMatch(/erp\.figbloom|\/logout/);
  });

  it("the callback replaces CRM's session only with an account that is in the organisation", async () => {
    const { other, token } = await signedInElsewhere();
    const portal = await portalAccount(other.id);
    const next = `/o/${other.slug}/leads?figbloom_company=${randomUUID()}`;
    oidc.identity = { sub: portal.sub, email: portal.user.email, emailVerified: true, name: null };
    const res = await callback("link", next);
    expect(res.headers.get("location")).toBe(`${BASE}${next}`);
    expect(newSessionCookie(res)).toBe(true);
    expect((await lookupSession(token)).state).toBe("revoked");
    const audit = await adminDb.auditEvent.findFirst({ where: { action: "auth.logout", actorUserId: (await lookupSessionUser(token)) ?? undefined }, orderBy: { createdAt: "desc" } });
    expect(audit?.metadata).toMatchObject({ via: "figbloom-account-switch", why: "link" });
  });

  it("keeps CRM's session when the account Figbloom answers with can't get in, and shows the page as before", async () => {
    const { other, mine, token } = await signedInElsewhere();
    const outsider = await portalAccount(mine.id); // in another organisation, not this one
    const next = `/o/${other.slug}?figbloom_company=${randomUUID()}`;
    oidc.identity = { sub: outsider.sub, email: outsider.user.email, emailVerified: true, name: null };
    const res = await callback("link", next);
    expect(res.headers.get("location")).toBe(`${BASE}${next}`);
    expect(newSessionCookie(res)).toBe(false);
    expect((await lookupSession(token)).state).toBe("active");
    // an account CRM doesn't know
    oidc.identity = { sub: randomUUID(), email: "nobody@example.test", emailVerified: true, name: null };
    expect(newSessionCookie(await callback("link", next))).toBe(false);
    expect(await adminDb.user.count({ where: { email: "nobody@example.test" } })).toBe(0);
    expect((await lookupSession(token)).state).toBe("active");
  });

  it("never an error page or /login on a switch: Figbloom's errors and failures keep CRM's session and go back", async () => {
    const { other, token } = await signedInElsewhere();
    const next = `/o/${other.slug}?figbloom_company=x`;
    for (const query of ["error=login_required&state=s", "error=server_error&state=s"]) {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const res = await callback("link", next, query);
      warn.mockRestore();
      expect(res.headers.get("location")).toBe(`${BASE}${next}`);
    }
    oidc.fail = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await callback("link", next)).headers.get("location")).toBe(`${BASE}${next}`);
    error.mockRestore();
    expect((await lookupSession(token)).state).toBe("active");
  });

  it("no loop: within 5 minutes of a switch it just goes on to the page", async () => {
    const { other, token } = await signedInElsewhere();
    jar.values[SWITCH_PAUSE_COOKIE] = "1";
    const next = `/o/${other.slug}?figbloom_company=${randomUUID()}`;
    const res = await getSwitch(next);
    expect(res.headers.get("location")).toBe(`${BASE}${next}`);
    expect((await lookupSession(token)).state).toBe("active");
  });

  it("does nothing for a member, a page without a company, an unknown organisation, no session, or a look-ahead request", async () => {
    const { mine, other, token } = await signedInElsewhere();
    for (const next of [`/o/${mine.slug}?figbloom_company=${randomUUID()}`, `/o/${other.slug}`, `/o/no-such-org-${randomUUID().slice(0, 6)}?figbloom_company=x`, `/?figbloom_company=${randomUUID()}`]) {
      const res = await getSwitch(next);
      expect(res.headers.get("location")).toBe(`${BASE}${next}`);
    }
    expect((await getSwitch(`/o/${other.slug}?figbloom_company=x`, { "sec-purpose": "prefetch;prerender" })).status).toBe(425);
    expect((await lookupSession(token)).state).toBe("active");
    delete jar.values[SESSION_COOKIE_NAME];
    expect((await getSwitch(`/o/${other.slug}?figbloom_company=x`)).headers.get("location")).toBe(`${BASE}/o/${other.slug}?figbloom_company=x`);
  });

  it("with automatic sign-in off nothing switches", async () => {
    const { other, token } = await signedInElsewhere();
    vi.stubEnv("FIGBLOOM_AUTO_SIGN_IN", "off");
    const next = `/o/${other.slug}?figbloom_company=x`;
    expect((await getSwitch(next)).headers.get("location")).toBe(`${BASE}${next}`);
    vi.stubEnv("COGNITO_SIGN_IN", "off");
    expect(new URL((await getSwitch(next)).headers.get("location")!).pathname).toBe(`/o/${other.slug}`);
    expect((await lookupSession(token)).state).toBe("active");
  });

  it("finds the organisation by the platform company on '/'", async () => {
    const { other, token } = await signedInElsewhere();
    const tenantId = randomUUID();
    await adminDb.platformLink.create({ data: { entityKind: "tenant", localId: other.id, platformId: tenantId } });
    expect(await switchNeededForLink(token, `/?figbloom_company=${tenantId}`)).toBe(true);
  });
});

describe("the bar's figbloom-bar-account-mismatch", () => {
  it("for this session's account and a portal account that can get in: a fresh switch, then the callback replaces the session", async () => {
    stub(BAR);
    const { other, token, sub } = await signedInElsewhere();
    const portal = await portalAccount(other.id);
    const res = await postSwitch({ portalSub: portal.sub, productSub: sub, next: "/o/x/deals" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, location: switchStartPath("/o/x/deals", "any") });
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${SWITCH_PAUSE_COOKIE}=1`));
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${ATTEMPT_COOKIE}=; Path=/auth/figbloom`));
    expect((await lookupSession(token)).state).toBe("active");

    oidc.identity = { sub: portal.sub, email: portal.user.email, emailVerified: true, name: null };
    const back = await callback("any", "/o/x/deals");
    expect(newSessionCookie(back)).toBe(true);
    expect((await lookupSession(token)).state).toBe("revoked");
  });

  it("keeps CRM's session when the portal's account can't use CRM, isn't this session's, or within 5 minutes (no loop)", async () => {
    stub(BAR);
    const { token, sub } = await signedInElsewhere();
    const code = async (body: unknown) => ((await postSwitch(body)) as Response).json().then((b: { code?: string }) => b.code);
    expect(await code({ portalSub: randomUUID(), productSub: sub, next: "/" })).toBe("NO_ACCESS");
    expect(await portalAccountCanEnter("")).toBe(false);
    expect(await code({ portalSub: randomUUID(), productSub: randomUUID(), next: "/" })).toBe("NOT_THIS_SESSION");
    jar.values[SWITCH_PAUSE_COOKIE] = "1";
    expect(await code({ portalSub: randomUUID(), productSub: sub, next: "/" })).toBe("SWITCH_PAUSED");
    expect((await lookupSession(token)).state).toBe("active");
  });

  it("is absent while the bar is off, and protected by the same-origin check", async () => {
    const { sub } = await signedInElsewhere();
    expect((await postSwitch({ productSub: sub })).status).toBe(404);
    stub(BAR);
    vi.stubEnv("FIGBLOOM_AUTO_SIGN_IN", "off");
    expect((await postSwitch({ productSub: sub })).status).toBe(404);
    const crossSite = middleware(
      new NextRequest(`${BASE}/api/auth/figbloom-switch`, { method: "POST", headers: { origin: "https://evil.test" } }),
    );
    expect(crossSite.status).toBe(403);
  });
});

async function lookupSessionUser(token: string): Promise<string | null> {
  const row = await adminDb.session.findFirst({ where: { tokenHash: (await import("../src/auth/session")).hashSessionToken(token) }, select: { userId: true } });
  return row?.userId ?? null;
}
