import {
  SocialInvalidGrantError,
  SocialNoAccountError,
  SocialNotConfiguredError,
  SocialTransientError,
  type SocialComment,
  type SocialPost,
  type SocialProviderClient,
  type SocialProviderKey,
  type SocialSnapshot,
  type SocialTokenSet,
} from "./types";

/**
 * The real Instagram, Facebook and TikTok clients. Instagram and Facebook are both Meta: one Meta app (`META_OAUTH_CLIENT_ID`,
 * `META_OAUTH_CLIENT_SECRET`), Instagram reached through the business account linked to a Facebook Page the person manages. TikTok has its
 * own app (`TIKTOK_OAUTH_CLIENT_KEY`, `TIKTOK_OAUTH_CLIENT_SECRET`). None is ever in code. They take a `fetch` so a test can stand a fake
 * network in front of them. Tokens never appear in a message, a log or an error.
 */
type Fetch = typeof fetch;

const GRAPH = "https://graph.facebook.com/v21.0";
const TIKTOK = "https://open.tiktokapis.com/v2";

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);

/** A Meta or TikTok answer that is not OK, turned into the error the service understands. The body is never put in the message. */
function failure(status: number, body: Record<string, unknown>): Error {
  const error = rec(body.error);
  const code = num(error.code);
  const tiktok = rec(body.error);
  // 190: the token is invalid, expired or revoked. 102 / 463 / 467: the session is gone.
  if (status === 401 || code === 190 || code === 102 || code === 463 || code === 467 || str(tiktok.code) === "access_token_invalid") return new SocialInvalidGrantError();
  if (str(body.error) === "invalid_grant" || str(body.error) === "invalid_request") return new SocialInvalidGrantError();
  if (status >= 500 || status === 429 || code === 4 || code === 17 || code === 32 || code === 613) return new SocialTransientError();
  return new Error(str(error.message) ? `The network refused the request: ${String(error.message).slice(0, 160)}` : `The network refused the request (${status}).`);
}

async function call(fetchImpl: Fetch, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch {
    throw new SocialTransientError();
  }
  const body = await json(res);
  if (!res.ok) throw failure(res.status, body);
  return body;
}

// ---------------------------------------------------------------------------------------------------------------------
// Meta: Facebook and Instagram
// ---------------------------------------------------------------------------------------------------------------------

function metaCredentials(provider: SocialProviderKey): { clientId: string; clientSecret: string } {
  const clientId = process.env.META_OAUTH_CLIENT_ID;
  const clientSecret = process.env.META_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new SocialNotConfiguredError(provider);
  return { clientId, clientSecret };
}

function qs(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

async function metaExtend(fetchImpl: Fetch, provider: SocialProviderKey, shortLived: string): Promise<SocialTokenSet> {
  const { clientId, clientSecret } = metaCredentials(provider);
  const body = await call(fetchImpl, `${GRAPH}/oauth/access_token?${qs({ grant_type: "fb_exchange_token", client_id: clientId, client_secret: clientSecret, fb_exchange_token: shortLived })}`);
  if (typeof body.access_token !== "string") throw new SocialTransientError("The network answered without an access token.");
  return { accessToken: body.access_token, refreshToken: null, expiresInSeconds: num(body.expires_in) ?? 60 * 24 * 3600 };
}

interface MetaPage {
  id: string;
  name: string;
  token: string;
  fans: number | null;
  ig: { id: string; username: string | null; name: string | null; followers: number | null; follows: number | null; media: number | null; picture: string | null } | null;
}

async function metaPages(fetchImpl: Fetch, userToken: string): Promise<MetaPage[]> {
  const fields = "id,name,fan_count,followers_count,access_token,instagram_business_account{id,username,name,followers_count,follows_count,media_count,profile_picture_url}";
  const body = await call(fetchImpl, `${GRAPH}/me/accounts?${qs({ fields, limit: "25", access_token: userToken })}`);
  return list(body.data)
    .filter((p) => str(p.id) && str(p.access_token))
    .map((p) => {
      const ig = rec(p.instagram_business_account);
      return {
        id: String(p.id),
        name: str(p.name) ?? "Facebook Page",
        token: String(p.access_token),
        fans: num(p.followers_count) ?? num(p.fan_count),
        ig: str(ig.id)
          ? { id: String(ig.id), username: str(ig.username), name: str(ig.name), followers: num(ig.followers_count), follows: num(ig.follows_count), media: num(ig.media_count), picture: str(ig.profile_picture_url) }
          : null,
      };
    });
}

function metaClient(key: "FACEBOOK" | "INSTAGRAM", fetchImpl: Fetch): SocialProviderClient {
  const isIg = key === "INSTAGRAM";
  return {
    key,
    isConfigured: () => !!process.env.META_OAUTH_CLIENT_ID && !!process.env.META_OAUTH_CLIENT_SECRET,
    buildAuthorizationUrl({ state, scopes, redirectUri }) {
      const { clientId } = metaCredentials(key);
      return `https://www.facebook.com/v21.0/dialog/oauth?${qs({ client_id: clientId, redirect_uri: redirectUri, state, scope: scopes.join(","), response_type: "code" })}`;
    },
    async exchangeCode({ code, redirectUri }) {
      const { clientId, clientSecret } = metaCredentials(key);
      const body = await call(fetchImpl, `${GRAPH}/oauth/access_token?${qs({ client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code })}`);
      if (typeof body.access_token !== "string") throw new SocialTransientError("The network answered without an access token.");
      // The first token lasts about an hour. Swap it for the long one (about 60 days) at once.
      return metaExtend(fetchImpl, key, body.access_token);
    },
    refresh: ({ accessToken }) => metaExtend(fetchImpl, key, accessToken),
    async revoke({ accessToken }) {
      if (!accessToken) return;
      try {
        await fetchImpl(`${GRAPH}/me/permissions?${qs({ access_token: accessToken })}`, { method: "DELETE" });
      } catch {
        /* best effort: the local revoke is what stops the sync */
      }
    },
    async fetchSnapshot(accessToken) {
      const pages = await metaPages(fetchImpl, accessToken);
      const page = isIg ? pages.find((p) => p.ig) : pages[0];
      if (!page) {
        throw new SocialNoAccountError(
          isIg
            ? "No Instagram business account is linked to a Facebook Page you manage. Link your Instagram professional account to a Page, then connect again."
            : "No Facebook Page found. Connect again and choose the Page you manage.",
        );
      }
      if (isIg && page.ig) {
        const media = await call(
          fetchImpl,
          `${GRAPH}/${page.ig.id}/media?${qs({ fields: "id,caption,timestamp,permalink,like_count,comments_count,media_url,thumbnail_url,comments.limit(3){id,text,username,timestamp}", limit: "12", access_token: page.token })}`,
        ).catch(() => ({ data: [] as unknown[] }));
        const posts: SocialPost[] = [];
        const comments: SocialComment[] = [];
        for (const m of list(media.data)) {
          const id = String(m.id);
          posts.push({ id, text: str(m.caption) ?? "", url: str(m.permalink), imageUrl: str(m.media_url) ?? str(m.thumbnail_url), postedAt: str(m.timestamp), likes: num(m.like_count), comments: num(m.comments_count), views: null });
          for (const c of list(rec(m.comments).data)) comments.push({ id: String(c.id), postId: id, postUrl: str(m.permalink), who: str(c.username) ?? "Someone", text: str(c.text) ?? "", at: str(c.timestamp) });
        }
        return {
          accountId: page.ig.id,
          name: page.ig.name ?? page.name,
          handle: page.ig.username ? `@${page.ig.username}` : null,
          avatarUrl: page.ig.picture,
          followers: page.ig.followers,
          following: page.ig.follows,
          postCount: page.ig.media,
          totalLikes: posts.reduce((t, p) => t + (p.likes ?? 0), 0),
          posts,
          comments,
        } satisfies SocialSnapshot;
      }
      const feed = await call(
        fetchImpl,
        `${GRAPH}/${page.id}/posts?${qs({ fields: "id,message,created_time,permalink_url,full_picture,likes.summary(true).limit(0),comments.summary(true).limit(3){id,message,from,created_time}", limit: "12", access_token: page.token })}`,
      ).catch(() => ({ data: [] as unknown[] }));
      const posts: SocialPost[] = [];
      const comments: SocialComment[] = [];
      for (const p of list(feed.data)) {
        const id = String(p.id);
        posts.push({
          id,
          text: str(p.message) ?? "",
          url: str(p.permalink_url),
          imageUrl: str(p.full_picture),
          postedAt: str(p.created_time),
          likes: num(rec(rec(p.likes).summary).total_count),
          comments: num(rec(rec(p.comments).summary).total_count),
          views: null,
        });
        for (const c of list(rec(p.comments).data)) comments.push({ id: String(c.id), postId: id, postUrl: str(p.permalink_url), who: str(rec(c.from).name) ?? "Someone", text: str(c.message) ?? "", at: str(c.created_time) });
      }
      return {
        accountId: page.id,
        name: page.name,
        handle: null,
        avatarUrl: null,
        followers: page.fans,
        following: null,
        postCount: null,
        totalLikes: posts.reduce((t, p) => t + (p.likes ?? 0), 0),
        posts,
        comments,
      } satisfies SocialSnapshot;
    },
    async publish({ accessToken, text, imageUrl }) {
      const pages = await metaPages(fetchImpl, accessToken);
      const page = isIg ? pages.find((p) => p.ig) : pages[0];
      if (!page) throw new SocialNoAccountError("The connected account has no Page to publish to. Connect again.");
      const post = { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" } } as const;
      if (isIg && page.ig) {
        if (!imageUrl) throw new Error("Instagram posts need a picture. Add a public picture link.");
        const container = await call(fetchImpl, `${GRAPH}/${page.ig.id}/media`, { ...post, body: new URLSearchParams({ image_url: imageUrl, caption: text, access_token: page.token }) });
        const published = await call(fetchImpl, `${GRAPH}/${page.ig.id}/media_publish`, { ...post, body: new URLSearchParams({ creation_id: String(container.id), access_token: page.token }) });
        const id = String(published.id);
        const info = await call(fetchImpl, `${GRAPH}/${id}?${qs({ fields: "permalink", access_token: page.token })}`).catch((): Record<string, unknown> => ({}));
        return { id, url: str(info.permalink) };
      }
      const body = new URLSearchParams({ message: text, access_token: page.token });
      if (imageUrl) {
        const photo = await call(fetchImpl, `${GRAPH}/${page.id}/photos`, { ...post, body: new URLSearchParams({ url: imageUrl, caption: text, access_token: page.token }) });
        return { id: String(photo.post_id ?? photo.id), url: null };
      }
      const created = await call(fetchImpl, `${GRAPH}/${page.id}/feed`, { ...post, body });
      const id = String(created.id);
      return { id, url: `https://www.facebook.com/${id}` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// TikTok
// ---------------------------------------------------------------------------------------------------------------------

function tiktokCredentials(): { clientKey: string; clientSecret: string } {
  const clientKey = process.env.TIKTOK_OAUTH_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_OAUTH_CLIENT_SECRET;
  if (!clientKey || !clientSecret) throw new SocialNotConfiguredError("TIKTOK");
  return { clientKey, clientSecret };
}

function tiktokTokens(body: Record<string, unknown>): SocialTokenSet {
  if (typeof body.access_token !== "string") throw new SocialTransientError("The network answered without an access token.");
  return {
    accessToken: body.access_token,
    refreshToken: str(body.refresh_token),
    expiresInSeconds: num(body.expires_in) ?? 24 * 3600,
    scopes: typeof body.scope === "string" ? body.scope.split(",").filter(Boolean) : undefined,
  };
}

function tiktokClient(fetchImpl: Fetch): SocialProviderClient {
  const form = (params: Record<string, string>): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return {
    key: "TIKTOK",
    isConfigured: () => !!process.env.TIKTOK_OAUTH_CLIENT_KEY && !!process.env.TIKTOK_OAUTH_CLIENT_SECRET,
    buildAuthorizationUrl({ state, scopes, redirectUri }) {
      const { clientKey } = tiktokCredentials();
      return `https://www.tiktok.com/v2/auth/authorize/?${qs({ client_key: clientKey, scope: scopes.join(","), response_type: "code", redirect_uri: redirectUri, state })}`;
    },
    async exchangeCode({ code, redirectUri }) {
      const { clientKey, clientSecret } = tiktokCredentials();
      return tiktokTokens(await call(fetchImpl, `${TIKTOK}/oauth/token/`, form({ client_key: clientKey, client_secret: clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri })));
    },
    async refresh({ refreshToken }) {
      if (!refreshToken) throw new SocialInvalidGrantError();
      const { clientKey, clientSecret } = tiktokCredentials();
      return tiktokTokens(await call(fetchImpl, `${TIKTOK}/oauth/token/`, form({ client_key: clientKey, client_secret: clientSecret, grant_type: "refresh_token", refresh_token: refreshToken })));
    },
    async revoke({ accessToken }) {
      if (!accessToken) return;
      try {
        const { clientKey, clientSecret } = tiktokCredentials();
        await fetchImpl(`${TIKTOK}/oauth/revoke/`, form({ client_key: clientKey, client_secret: clientSecret, token: accessToken }));
      } catch {
        /* best effort */
      }
    },
    async fetchSnapshot(accessToken) {
      const auth = { authorization: `Bearer ${accessToken}` };
      const info = await call(fetchImpl, `${TIKTOK}/user/info/?fields=open_id,display_name,avatar_url,username,follower_count,following_count,likes_count,video_count`, { headers: auth });
      const user = rec(rec(info.data).user);
      const id = str(user.open_id);
      if (!id) throw new SocialNoAccountError("TikTok did not return an account. Connect again.");
      const videos = await call(fetchImpl, `${TIKTOK}/video/list/?fields=id,title,video_description,create_time,share_url,cover_image_url,like_count,comment_count,view_count`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ max_count: 12 }),
      }).catch(() => ({ data: {} }));
      const posts: SocialPost[] = list(rec(videos.data).videos).map((v) => {
        const created = num(v.create_time);
        return {
          id: String(v.id),
          text: str(v.title) ?? str(v.video_description) ?? "",
          url: str(v.share_url),
          imageUrl: str(v.cover_image_url),
          postedAt: created ? new Date(created * 1000).toISOString() : null,
          likes: num(v.like_count),
          comments: num(v.comment_count),
          views: num(v.view_count),
        };
      });
      const username = str(user.username);
      return {
        accountId: id,
        name: str(user.display_name) ?? "TikTok account",
        handle: username ? `@${username}` : null,
        avatarUrl: str(user.avatar_url),
        followers: num(user.follower_count),
        following: num(user.following_count),
        postCount: num(user.video_count),
        totalLikes: num(user.likes_count),
        posts,
        // TikTok gives no comment feed to an ordinary app.
        comments: [],
      } satisfies SocialSnapshot;
    },
  };
}

export function createSocialProvider(provider: SocialProviderKey, fetchImpl: Fetch = fetch): SocialProviderClient {
  return provider === "TIKTOK" ? tiktokClient(fetchImpl) : metaClient(provider, fetchImpl);
}

let override: ((provider: SocialProviderKey) => SocialProviderClient) | null = null;

/** Tests replace the provider factory; pass null to restore the real one. */
export function setSocialProviderFactory(factory: ((provider: SocialProviderKey) => SocialProviderClient) | null): void {
  override = factory;
}

export function getSocialProvider(provider: SocialProviderKey): SocialProviderClient {
  return override ? override(provider) : createSocialProvider(provider);
}
