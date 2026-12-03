/**
 * The provider seam for connected social accounts (Instagram, Facebook, TikTok). The service talks to the networks only through this
 * interface, so a test injects a fake and no real network call is ever made from a test. The real clients are in `./providers.ts`.
 */
export const SOCIAL_PROVIDERS = ["INSTAGRAM", "FACEBOOK", "TIKTOK"] as const;
export type SocialProviderKey = (typeof SOCIAL_PROVIDERS)[number];

export const SOCIAL_NAMES: Record<SocialProviderKey, string> = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", TIKTOK: "TikTok" };

/** The OAuth connection `kind` every connected social account is stored under. */
export const SOCIAL_KIND = "SOCIAL";

/** Read access to the profile and recent posts, plus publishing where the network allows it. Asked once, at connect. */
export const SOCIAL_SCOPES: Record<SocialProviderKey, string[]> = {
  FACEBOOK: ["public_profile", "pages_show_list", "pages_read_engagement", "pages_manage_posts", "pages_manage_engagement"],
  INSTAGRAM: ["public_profile", "pages_show_list", "pages_read_engagement", "instagram_basic", "instagram_manage_insights", "instagram_manage_comments", "instagram_content_publish"],
  TIKTOK: ["user.info.basic", "user.info.profile", "user.info.stats", "video.list"],
};

/** What the network can do for a connected account. Publishing to TikTok needs a separate audit by TikTok, so it is off. */
export const SOCIAL_CAN_PUBLISH: Record<SocialProviderKey, boolean> = { INSTAGRAM: true, FACEBOOK: true, TIKTOK: false };

export interface SocialTokenSet {
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds: number;
  scopes?: string[];
}

/** One post as the network reports it, with the numbers the network gives. A number the network does not give is null, never invented. */
export interface SocialPost {
  id: string;
  text: string;
  url: string | null;
  imageUrl: string | null;
  postedAt: string | null;
  likes: number | null;
  comments: number | null;
  views: number | null;
}

export interface SocialComment {
  id: string;
  postId: string;
  postUrl: string | null;
  who: string;
  text: string;
  at: string | null;
}

/** The connected account as the network shows it right now. */
export interface SocialSnapshot {
  /** The network's id for the page, business account or TikTok user. Stored so a later call does not have to look it up. */
  accountId: string;
  name: string;
  handle: string | null;
  avatarUrl: string | null;
  followers: number | null;
  following: number | null;
  postCount: number | null;
  totalLikes: number | null;
  posts: SocialPost[];
  comments: SocialComment[];
}

/** The network refused the grant for good (revoked, expired, password changed): the person must connect again. */
export class SocialInvalidGrantError extends Error {
  constructor(message = "The network no longer accepts this connection.") {
    super(message);
    this.name = "SocialInvalidGrantError";
  }
}

/** The network could not be reached or answered with an error that may pass: try again later. */
export class SocialTransientError extends Error {
  constructor(message = "The network could not be reached.") {
    super(message);
    this.name = "SocialTransientError";
  }
}

/** This deployment has no app id and secret for the network. The message names the network only: no variable name, no value. */
export class SocialNotConfiguredError extends SocialTransientError {
  constructor(readonly provider: SocialProviderKey) {
    super(`${SOCIAL_NAMES[provider]} is not set up for this deployment yet.`);
    this.name = "SocialNotConfiguredError";
  }
}

/** The login worked but there is nothing to connect (no Facebook Page, no Instagram business account linked to one). The message says what to do. */
export class SocialNoAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SocialNoAccountError";
  }
}

export interface SocialProviderClient {
  readonly key: SocialProviderKey;
  isConfigured(): boolean;
  buildAuthorizationUrl(input: { state: string; scopes: string[]; redirectUri: string }): string;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<SocialTokenSet>;
  /** Meta has no refresh token: it extends the long-lived access token. TikTok uses its refresh token. */
  refresh(tokens: { accessToken: string; refreshToken: string | null }): Promise<SocialTokenSet>;
  revoke(tokens: { accessToken: string | null; refreshToken: string | null }): Promise<void>;
  /** The account behind a token, with its recent posts and comments. Throws `SocialNoAccountError` when there is nothing to connect. */
  fetchSnapshot(accessToken: string): Promise<SocialSnapshot>;
  /** Publishes now. Throws `Error` with a plain message when the network refuses. */
  publish?(input: { accessToken: string; text: string; imageUrl?: string | null }): Promise<{ id: string; url: string | null }>;
}
