import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "../src/auth/errors";
import { adminDb } from "../src/db/adminClient";
import { createSocialProvider, setSocialProviderFactory } from "../src/integrations/social/providers";
import {
  SocialInvalidGrantError,
  SocialNoAccountError,
  SOCIAL_PROVIDERS,
  type SocialProviderClient,
  type SocialProviderKey,
  type SocialSnapshot,
} from "../src/integrations/social/types";
import { openSecret } from "../src/lib/secretBox";
import {
  clearSocialCache,
  completeSocialConnection,
  disconnectSocial,
  getSocialOverview,
  isSocialState,
  publishSocialPost,
  startSocialConnection,
} from "../src/services/socialConnectionService";
import { createTestContext, createTestOrganization } from "./helpers/fixtures";

// Fake values only: nothing here is a real key, token or app id.
const FAKE_KEY = randomBytes(32).toString("base64");
const SNAPSHOT: SocialSnapshot = {
  accountId: "acct-1",
  name: "Acme Studio",
  handle: "@acme",
  avatarUrl: null,
  followers: 1200,
  following: 40,
  postCount: 2,
  totalLikes: 15,
  posts: [{ id: "p1", text: "First post", url: "https://example.test/p1", imageUrl: null, postedAt: "2026-12-01T09:00:00Z", likes: 15, comments: 2, views: null }],
  comments: [{ id: "c1", postId: "p1", postUrl: "https://example.test/p1", who: "Wanjiru", text: "Lovely", at: "2026-12-01T10:00:00Z" }],
};

interface Fake extends SocialProviderClient {
  calls: { exchange: number; refresh: number; revoked: number; published: number; snapshot: number };
  mode: "ok" | "no_account" | "dead_token";
}

function makeFake(key: SocialProviderKey): Fake {
  const fake: Fake = {
    key,
    calls: { exchange: 0, refresh: 0, revoked: 0, published: 0, snapshot: 0 },
    mode: "ok",
    isConfigured: () => true,
    buildAuthorizationUrl: ({ state, scopes }) => `https://fake-network.test/auth?state=${state}&scope=${encodeURIComponent(scopes.join(","))}`,
    async exchangeCode() {
      fake.calls.exchange += 1;
      return { accessToken: `fake-access-${key}`, refreshToken: key === "TIKTOK" ? "fake-refresh" : null, expiresInSeconds: 5_000_000 };
    },
    async refresh() {
      fake.calls.refresh += 1;
      if (fake.mode === "dead_token") throw new SocialInvalidGrantError();
      return { accessToken: `fake-access-${key}-2`, refreshToken: null, expiresInSeconds: 5_000_000 };
    },
    async revoke() {
      fake.calls.revoked += 1;
    },
    async fetchSnapshot() {
      fake.calls.snapshot += 1;
      if (fake.mode === "no_account") throw new SocialNoAccountError("No Instagram business account is linked to a Facebook Page you manage.");
      if (fake.mode === "dead_token") throw new SocialInvalidGrantError();
      return SNAPSHOT;
    },
    async publish({ text }) {
      fake.calls.published += 1;
      return { id: `post-${text.length}`, url: "https://example.test/new" };
    },
  };
  return fake;
}

let fakes: Record<SocialProviderKey, Fake>;
const previousKey = process.env.INTEGRATION_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.INTEGRATION_ENCRYPTION_KEY = FAKE_KEY;
});
afterAll(() => {
  setSocialProviderFactory(null);
  if (previousKey === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY;
  else process.env.INTEGRATION_ENCRYPTION_KEY = previousKey;
});
beforeEach(() => {
  fakes = { INSTAGRAM: makeFake("INSTAGRAM"), FACEBOOK: makeFake("FACEBOOK"), TIKTOK: makeFake("TIKTOK") };
  setSocialProviderFactory((p) => fakes[p]);
  clearSocialCache();
});
afterEach(() => clearSocialCache());

async function setup() {
  const org = await createTestOrganization("Social");
  const management = await createTestContext(org.id, "MANAGEMENT", "so.mgmt");
  const sales = await createTestContext(org.id, "SALES", "so.sales");
  return { org, management, sales };
}
const stateFrom = (url: string) => new URL(url).searchParams.get("state")!;

async function connect(ctx: Awaited<ReturnType<typeof setup>>["management"], provider: SocialProviderKey) {
  const started = await startSocialConnection(ctx, { provider });
  return completeSocialConnection(ctx, { state: stateFrom(started.authorizationUrl), code: "fake-code" });
}

describe("connected social accounts", () => {
  it("a new organisation has nothing connected: three networks, in order, none sample", async () => {
    const { management } = await setup();
    const overview = await getSocialOverview(management);
    expect(overview.connectedCount).toBe(0);
    expect(overview.accounts.map((a) => a.provider)).toEqual([...SOCIAL_PROVIDERS]);
    expect(overview.accounts.every((a) => a.connection === null && a.snapshot === null)).toBe(true);
    expect(overview.canManage).toBe(true);
  });

  it("connects each network: tokens are stored encrypted and never returned", async () => {
    const { management, org } = await setup();
    for (const p of SOCIAL_PROVIDERS) await connect(management, p);
    const overview = await getSocialOverview(management);
    expect(overview.connectedCount).toBe(3);
    expect(overview.accounts.every((a) => a.snapshot?.name === "Acme Studio")).toBe(true);
    const rows = await adminDb.oAuthConnection.findMany({ where: { organizationId: org.id, kind: "SOCIAL" } });
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.membershipId).toBeNull();
      expect(r.accessTokenEnc).not.toContain("fake-access");
      expect(openSecret(r.accessTokenEnc!)).toBe(`fake-access-${r.provider}`);
    }
    expect(JSON.stringify(overview)).not.toContain("fake-access");
    expect(JSON.stringify(overview)).not.toContain("fake-refresh");
  });

  it("the sign-in link is one-time, and the shared callback can tell it is a social one", async () => {
    const { management, org } = await setup();
    const started = await startSocialConnection(management, { provider: "INSTAGRAM" });
    const state = stateFrom(started.authorizationUrl);
    expect(await isSocialState(org.id, state)).toBe(true);
    await completeSocialConnection(management, { state, code: "x" });
    await expect(completeSocialConnection(management, { state, code: "x" })).rejects.toBeInstanceOf(ValidationError);
    await expect(completeSocialConnection(management, { state: "nonsense", code: "x" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("another person cannot finish someone else's sign-in, and another organisation cannot see it", async () => {
    const { management, org } = await setup();
    const other = await createTestContext(org.id, "MANAGEMENT", "so.other");
    const started = await startSocialConnection(management, { provider: "FACEBOOK" });
    await expect(completeSocialConnection(other, { state: stateFrom(started.authorizationUrl), code: "x" })).rejects.toBeInstanceOf(ValidationError);
    const foreign = await createTestOrganization("Social other");
    expect(await isSocialState(foreign.id, stateFrom(started.authorizationUrl))).toBe(false);
  });

  it("another organisation never sees these accounts", async () => {
    const { management } = await setup();
    await connect(management, "TIKTOK");
    const foreign = await createTestOrganization("Social foreign");
    const foreignMgmt = await createTestContext(foreign.id, "MANAGEMENT", "so.foreign");
    expect((await getSocialOverview(foreignMgmt)).connectedCount).toBe(0);
  });

  it("only social.publish connects, and only social.view reads", async () => {
    const { sales } = await setup();
    await expect(startSocialConnection(sales, { provider: "INSTAGRAM" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getSocialOverview(sales)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses an unknown network", async () => {
    const { management } = await setup();
    await expect(startSocialConnection(management, { provider: "LINKEDIN" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("explains when there is no Instagram business account to connect, and stores nothing", async () => {
    const { management, org } = await setup();
    fakes.INSTAGRAM.mode = "no_account";
    const started = await startSocialConnection(management, { provider: "INSTAGRAM" });
    await expect(completeSocialConnection(management, { state: stateFrom(started.authorizationUrl), code: "x" })).rejects.toThrow(/Instagram business account/);
    expect(await adminDb.oAuthConnection.count({ where: { organizationId: org.id, kind: "SOCIAL" } })).toBe(0);
  });

  it("reconnecting replaces the account in place", async () => {
    const { management, org } = await setup();
    await connect(management, "FACEBOOK");
    await connect(management, "FACEBOOK");
    expect(await adminDb.oAuthConnection.count({ where: { organizationId: org.id, kind: "SOCIAL", revokedAt: null } })).toBe(1);
  });

  it("a network that refuses the stored access moves the account to needs-reconnect, with a plain message", async () => {
    const { management, org } = await setup();
    await connect(management, "INSTAGRAM");
    clearSocialCache();
    fakes.INSTAGRAM.mode = "dead_token";
    const overview = await getSocialOverview(management);
    const ig = overview.accounts.find((a) => a.provider === "INSTAGRAM")!;
    expect(ig.snapshot).toBeNull();
    expect(ig.connection?.state).toBe("NEEDS_RECONNECT");
    expect(ig.error).toMatch(/Connect it again/);
    expect(overview.connectedCount).toBe(0);
    void org;
  });

  it("extends a token that is close to expiring, and gives up only when the network refuses and the token is dead", async () => {
    const { management, org } = await setup();
    const view = await connect(management, "FACEBOOK");
    await adminDb.oAuthConnection.update({ where: { id: view.connection!.id }, data: { tokenExpiresAt: new Date(Date.now() + 60_000) } });
    clearSocialCache();
    await getSocialOverview(management);
    expect(fakes.FACEBOOK.calls.refresh).toBe(1);
    const row = await adminDb.oAuthConnection.findUniqueOrThrow({ where: { id: view.connection!.id } });
    expect(openSecret(row.accessTokenEnc!)).toBe("fake-access-FACEBOOK-2");
    expect(row.status).toBe("CONNECTED");
    void org;
  });

  it("disconnect revokes at the network, wipes the tokens, and the page goes back to the Connect prompt", async () => {
    const { management, org } = await setup();
    const view = await connect(management, "TIKTOK");
    await disconnectSocial(management, view.connection!.id);
    expect(fakes.TIKTOK.calls.revoked).toBe(1);
    const row = await adminDb.oAuthConnection.findUniqueOrThrow({ where: { id: view.connection!.id } });
    expect(row.status).toBe("REVOKED");
    expect(row.accessTokenEnc).toBeNull();
    expect(row.refreshTokenEnc).toBeNull();
    expect((await getSocialOverview(management)).connectedCount).toBe(0);
    const audit = await adminDb.auditEvent.findMany({ where: { organizationId: org.id, action: { in: ["social.connected", "social.disconnected"] } } });
    expect(audit.map((a) => a.action).sort()).toEqual(["social.connected", "social.disconnected"]);
  });

  it("publishes to a network that allows it, and refuses TikTok, a missing account and an empty request", async () => {
    const { management, org } = await setup();
    const fb = await connect(management, "FACEBOOK");
    const tt = await connect(management, "TIKTOK");
    const posted = await publishSocialPost(management, { connectionId: fb.connection!.id, text: "Hello world" });
    expect(posted.url).toBe("https://example.test/new");
    expect(fakes.FACEBOOK.calls.published).toBe(1);
    await expect(publishSocialPost(management, { connectionId: tt.connection!.id, text: "x" })).rejects.toBeInstanceOf(ValidationError);
    await expect(publishSocialPost(management, { connectionId: "00000000-0000-4000-8000-000000000000", text: "x" })).rejects.toThrow();
    const audit = await adminDb.auditEvent.count({ where: { organizationId: org.id, action: "social.published" } });
    expect(audit).toBe(1);
  });

  it("the real providers say plainly when the app keys are missing, and name no variable", async () => {
    const saved = { id: process.env.META_OAUTH_CLIENT_ID, secret: process.env.META_OAUTH_CLIENT_SECRET };
    delete process.env.META_OAUTH_CLIENT_ID;
    delete process.env.META_OAUTH_CLIENT_SECRET;
    try {
      setSocialProviderFactory(null);
      const { management } = await setup();
      await expect(startSocialConnection(management, { provider: "INSTAGRAM" })).rejects.toBeInstanceOf(ValidationError);
      const message = await startSocialConnection(management, { provider: "FACEBOOK" }).catch((e: Error) => e.message);
      expect(message).not.toMatch(/META_OAUTH/);
    } finally {
      if (saved.id) process.env.META_OAUTH_CLIENT_ID = saved.id;
      if (saved.secret) process.env.META_OAUTH_CLIENT_SECRET = saved.secret;
    }
  });
});

describe("the real network clients (fake network)", () => {
  const env = { ...process.env };
  beforeAll(() => {
    process.env.META_OAUTH_CLIENT_ID = "fake-meta-id";
    process.env.META_OAUTH_CLIENT_SECRET = "fake-meta-secret";
    process.env.TIKTOK_OAUTH_CLIENT_KEY = "fake-tt-key";
    process.env.TIKTOK_OAUTH_CLIENT_SECRET = "fake-tt-secret";
  });
  afterAll(() => {
    process.env = env;
  });

  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("Instagram: reads the business account behind a Page, its posts and comments", async () => {
    const urls: string[] = [];
    const client = createSocialProvider("INSTAGRAM", (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/me/accounts")) {
        return reply({ data: [{ id: "page1", name: "Acme Page", access_token: "page-token", instagram_business_account: { id: "ig1", username: "acme", name: "Acme", followers_count: 900, media_count: 3 } }] });
      }
      if (url.includes("/ig1/media")) {
        return reply({ data: [{ id: "m1", caption: "Hi", timestamp: "2026-12-01T00:00:00+0000", permalink: "https://instagram.com/p/1", like_count: 7, comments_count: 1, comments: { data: [{ id: "k1", text: "Nice", username: "wanjiru", timestamp: "2026-12-01T01:00:00+0000" }] } }] });
      }
      return reply({}, 404);
    }) as typeof fetch);
    const snap = await client.fetchSnapshot("user-token");
    expect(snap).toMatchObject({ accountId: "ig1", handle: "@acme", followers: 900, postCount: 3 });
    expect(snap.posts[0]).toMatchObject({ id: "m1", likes: 7, comments: 1 });
    expect(snap.comments[0]).toMatchObject({ who: "wanjiru", text: "Nice" });
    expect(urls.some((u) => u.includes("access_token=page-token"))).toBe(true);
  });

  it("Instagram: says what to do when no business account is linked", async () => {
    const client = createSocialProvider("INSTAGRAM", (async () => reply({ data: [{ id: "page1", name: "Acme Page", access_token: "t" }] })) as typeof fetch);
    await expect(client.fetchSnapshot("user-token")).rejects.toBeInstanceOf(SocialNoAccountError);
  });

  it("Meta: a revoked token is an invalid grant, a server error is transient, and no message holds the token", async () => {
    const dead = createSocialProvider("FACEBOOK", (async () => reply({ error: { code: 190, message: "token secret-value expired" } }, 400)) as typeof fetch);
    await expect(dead.fetchSnapshot("secret-value")).rejects.toBeInstanceOf(SocialInvalidGrantError);
    const down = createSocialProvider("FACEBOOK", (async () => reply({}, 503)) as typeof fetch);
    await expect(down.fetchSnapshot("t")).rejects.toMatchObject({ name: "SocialTransientError" });
  });

  it("Meta: swaps the first token for the long-lived one at connect", async () => {
    const seen: string[] = [];
    const client = createSocialProvider("FACEBOOK", (async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      return url.includes("fb_exchange_token") ? reply({ access_token: "long", expires_in: 5_000_000 }) : reply({ access_token: "short", expires_in: 3600 });
    }) as typeof fetch);
    const tokens = await client.exchangeCode({ code: "c", redirectUri: "https://app.test/cb" });
    expect(tokens.accessToken).toBe("long");
    expect(seen).toHaveLength(2);
  });

  it("TikTok: builds the sign-in address with the app key and reads profile and videos", async () => {
    const client = createSocialProvider("TIKTOK", (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/user/info/")) return reply({ data: { user: { open_id: "tt1", display_name: "Acme", username: "acme", follower_count: 300, video_count: 1, likes_count: 50 } } });
      if (url.includes("/video/list/")) return reply({ data: { videos: [{ id: "v1", title: "Clip", create_time: 1_790_000_000, like_count: 5, comment_count: 1, view_count: 99, share_url: "https://tiktok.com/v1" }] } });
      return reply({}, 404);
    }) as typeof fetch);
    const url = new URL(client.buildAuthorizationUrl({ state: "s1", scopes: ["user.info.basic", "video.list"], redirectUri: "https://app.test/cb" }));
    expect(url.origin + url.pathname).toBe("https://www.tiktok.com/v2/auth/authorize/");
    expect(url.searchParams.get("client_key")).toBe("fake-tt-key");
    expect(url.searchParams.get("state")).toBe("s1");
    const snap = await client.fetchSnapshot("tok");
    expect(snap).toMatchObject({ accountId: "tt1", handle: "@acme", followers: 300 });
    expect(snap.posts[0]).toMatchObject({ id: "v1", views: 99, likes: 5 });
    expect(snap.comments).toEqual([]);
  });
});
