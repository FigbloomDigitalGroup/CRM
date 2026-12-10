import { randomBytes } from "node:crypto";
import type { OAuthConnection } from "@prisma/client";
import type { AuthContext } from "../auth/context";
import { hasPermission, requirePermission } from "../auth/context";
import { NotFoundError, ValidationError } from "../auth/errors";
import { withOrgContext } from "../db/orgScopedClient";
import { getSocialProvider } from "../integrations/social/providers";
import {
  SOCIAL_CAN_PUBLISH,
  SOCIAL_KIND,
  SOCIAL_NAMES,
  SOCIAL_PROVIDERS,
  SOCIAL_SCOPES,
  SocialInvalidGrantError,
  SocialNoAccountError,
  SocialNotConfiguredError,
  type SocialProviderKey,
  type SocialSnapshot,
  type SocialTokenSet,
} from "../integrations/social/types";
import { ApiError } from "../lib/apiErrors";
import { hashToken, openSecret, sealSecret } from "../lib/secretBox";
import { recordAuditEvent } from "../repositories/auditEvents";

/**
 * Connected social accounts: Instagram, Facebook and TikTok.
 *
 * Management and Marketing (`social.publish`) connect the organisation's accounts; everyone with `social.view` sees what is connected. The
 * Social pages show nothing but a Connect prompt until at least one account is connected, and then show only what the networks report for
 * the connected accounts. Nothing here is sample data. Accounts are stored in `oauth_connections` under kind SOCIAL with no owner
 * (organisation-wide), tokens encrypted at rest (`src/lib/secretBox.ts`) and never returned by any API. The `state` of a sign-in is one-time,
 * bound to the person and organisation that started it, and only its hash is stored. Every tenant read and write goes through `withOrgContext`;
 * no network call is made inside a database transaction.
 */
export const SOCIAL_STATE_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 24 * 3_600_000;
const SNAPSHOT_TTL_MS = 2 * 60_000;

export type SocialConnectionState = "CONNECTED" | "NEEDS_RECONNECT";

export interface SocialAccountView {
  provider: SocialProviderKey;
  name: string;
  /** Whether this deployment has the network's app keys. Without them the Connect button explains that an administrator must set them up. */
  configured: boolean;
  canPublish: boolean;
  connection: null | {
    id: string;
    state: SocialConnectionState;
    label: string | null;
    connectedAt: string;
    lastSyncedAt: string | null;
    lastError: string | null;
  };
}

export interface SocialLiveAccount extends SocialAccountView {
  /** What the network reports now, or null with `error` set when it could not be read. */
  snapshot: SocialSnapshot | null;
  error: string | null;
}

export interface SocialOverviewData {
  /** Management or Marketing may connect, disconnect and publish. */
  canManage: boolean;
  accounts: SocialLiveAccount[];
  connectedCount: number;
}

function assertProvider(provider: string): asserts provider is SocialProviderKey {
  if (!(SOCIAL_PROVIDERS as readonly string[]).includes(provider)) {
    throw new ValidationError("Choose Instagram, Facebook or TikTok.", [{ path: "provider", message: "Use INSTAGRAM, FACEBOOK or TIKTOK." }]);
  }
}

function redirectUri(): string {
  return `${process.env.APP_BASE_URL ?? "http://localhost:3000"}/api/integrations/oauth/callback`;
}

function refused() {
  return new ValidationError("This sign-in link is not valid any more. Start the connection again.", [{ path: "state", message: "Start the connection again.", code: "OAUTH_STATE_INVALID" }]);
}

function viewOf(provider: SocialProviderKey, row: OAuthConnection | undefined): SocialAccountView {
  return {
    provider,
    name: SOCIAL_NAMES[provider],
    configured: getSocialProvider(provider).isConfigured(),
    canPublish: SOCIAL_CAN_PUBLISH[provider],
    connection: row
      ? {
          id: row.id,
          state: row.status === "NEEDS_RECONNECT" ? "NEEDS_RECONNECT" : "CONNECTED",
          label: row.accountEmail,
          connectedAt: row.connectedAt.toISOString(),
          lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
          lastError: row.lastError,
        }
      : null,
  };
}

async function liveRows(organizationId: string): Promise<OAuthConnection[]> {
  return withOrgContext(organizationId, (tx) =>
    tx.oAuthConnection.findMany({ where: { organizationId, kind: SOCIAL_KIND, revokedAt: null }, orderBy: { createdAt: "desc" } }),
  );
}

/** Step 1: where to send the person. Returns the network's sign-in address; nothing is stored but the hashed state. */
export async function startSocialConnection(ctx: AuthContext, input: { provider: string }) {
  assertProvider(input.provider);
  requirePermission(ctx, "social.publish");
  const provider = getSocialProvider(input.provider);
  const state = randomBytes(32).toString("base64url");
  const scopes = SOCIAL_SCOPES[input.provider];
  let authorizationUrl: string;
  try {
    authorizationUrl = provider.buildAuthorizationUrl({ state, scopes, redirectUri: redirectUri() });
  } catch (err) {
    // No app id and secret for this network on this deployment: say so plainly and store nothing. (The page already disables the button; this is the
    // answer to a request made anyway. It is a refusal of this request, not a server fault.)
    if (err instanceof SocialNotConfiguredError) {
      const name = SOCIAL_NAMES[input.provider];
      throw new ValidationError(`${name} is not set up for this deployment yet. An administrator has to add the ${name} app keys first.`, [
        { path: "provider", message: `${name} is not set up yet.`, code: "SOCIAL_NOT_CONFIGURED" },
      ]);
    }
    throw err;
  }
  await withOrgContext(ctx.organizationId, async (tx) => {
    await tx.oAuthState.create({
      data: {
        organizationId: ctx.organizationId,
        membershipId: ctx.membershipId,
        kind: SOCIAL_KIND,
        provider: input.provider,
        shared: true,
        stateHash: hashToken(state),
        // Meta and TikTok web sign-in use the app secret, not PKCE: nothing to keep, so the column holds a sealed placeholder.
        codeVerifierEnc: sealSecret("none"),
        scopes,
        expiresAt: new Date(Date.now() + SOCIAL_STATE_TTL_MS),
      },
    });
    await tx.oAuthState.deleteMany({ where: { organizationId: ctx.organizationId, expiresAt: { lt: new Date(Date.now() - 24 * 3_600_000) } } });
  });
  return { authorizationUrl, expiresInSeconds: SOCIAL_STATE_TTL_MS / 1000, scopes };
}

/** True when this one-time state was started for a social account, so the shared callback knows which service finishes it. */
export async function isSocialState(organizationId: string, state: string): Promise<boolean> {
  if (!state) return false;
  const row = await withOrgContext(organizationId, (tx) => tx.oAuthState.findUnique({ where: { stateHash: hashToken(state) }, select: { kind: true } }));
  return row?.kind === SOCIAL_KIND;
}

/**
 * Step 2: the network sent the person back with a `code` and our `state`. The state must exist, be unused and unexpired, and belong to this
 * person in this organisation, otherwise it is refused as if it had never existed.
 */
export async function completeSocialConnection(ctx: AuthContext, input: { state: string; code: string }) {
  if (!input.state || !input.code) throw refused();
  const row = await withOrgContext(ctx.organizationId, (tx) => tx.oAuthState.findUnique({ where: { stateHash: hashToken(input.state) } }));
  if (!row || row.kind !== SOCIAL_KIND || row.organizationId !== ctx.organizationId || row.membershipId !== ctx.membershipId || row.consumedAt || row.expiresAt <= new Date()) throw refused();
  const claimed = await withOrgContext(ctx.organizationId, (tx) => tx.oAuthState.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } }));
  if (claimed.count !== 1) throw refused();
  requirePermission(ctx, "social.publish");

  assertProvider(row.provider);
  const providerKey = row.provider;
  const provider = getSocialProvider(providerKey);
  let tokens: SocialTokenSet;
  let snapshot: SocialSnapshot;
  try {
    tokens = await provider.exchangeCode({ code: input.code, redirectUri: redirectUri() });
    snapshot = await provider.fetchSnapshot(tokens.accessToken);
  } catch (err) {
    if (err instanceof SocialNoAccountError) throw new ValidationError(err.message, [{ path: "account", message: err.message, code: "SOCIAL_NO_ACCOUNT" }]);
    if (err instanceof SocialNotConfiguredError) throw new ApiError(503, "SERVICE_UNAVAILABLE", err.message);
    if (err instanceof SocialInvalidGrantError) throw new ValidationError("The network did not accept that sign-in. Connect again.", [{ path: "code", message: "Connect again.", code: "OAUTH_STATE_INVALID" }]);
    throw new ApiError(503, "SERVICE_UNAVAILABLE", `${SOCIAL_NAMES[providerKey]} could not be reached just now. Try again in a moment.`);
  }
  const data = {
    provider: providerKey,
    status: "CONNECTED",
    accountEmail: snapshot.handle ?? snapshot.name,
    scopes: tokens.scopes?.length ? tokens.scopes : row.scopes,
    accessTokenEnc: sealSecret(tokens.accessToken),
    refreshTokenEnc: tokens.refreshToken ? sealSecret(tokens.refreshToken) : null,
    tokenExpiresAt: new Date(Date.now() + tokens.expiresInSeconds * 1000),
    lastRefreshedAt: new Date(),
    connectedAt: new Date(),
    lastSyncedAt: new Date(),
    lastError: null,
    lastErrorAt: null,
    settings: { accountId: snapshot.accountId, name: snapshot.name, handle: snapshot.handle },
  };
  const connection = await withOrgContext(ctx.organizationId, async (tx) => {
    const live = await tx.oAuthConnection.findFirst({ where: { organizationId: ctx.organizationId, kind: SOCIAL_KIND, provider: providerKey, revokedAt: null } });
    // Connecting again replaces the live connection of that network in place.
    return live
      ? tx.oAuthConnection.update({ where: { id: live.id }, data })
      : tx.oAuthConnection.create({ data: { ...data, organizationId: ctx.organizationId, membershipId: null, kind: SOCIAL_KIND } });
  });
  cache.set(connection.id, { at: Date.now(), snapshot });
  await recordAuditEvent({
    organizationId: ctx.organizationId,
    actorMembershipId: ctx.membershipId,
    action: "social.connected",
    entityType: "OAuthConnection",
    entityId: connection.id,
    metadata: { provider: providerKey, account: snapshot.handle ?? snapshot.name },
  });
  return viewOf(providerKey, connection);
}

/** Everything the pages need: the three networks, each connected or not (never a token), and for a connected one what the network reports now. */
export async function getSocialOverview(ctx: AuthContext): Promise<SocialOverviewData> {
  requirePermission(ctx, "social.view");
  const rows = await liveRows(ctx.organizationId);
  const canManage = hasPermission(ctx, "social.publish");
  const accounts = await Promise.all(
    SOCIAL_PROVIDERS.map(async (key): Promise<SocialLiveAccount> => {
      const row = rows.find((r) => r.provider === key);
      const view = viewOf(key, row);
      if (!row || row.status !== "CONNECTED") return { ...view, snapshot: null, error: null };
      try {
        return { ...view, snapshot: await readSnapshot(ctx.organizationId, row), error: null };
      } catch (err) {
        if (err instanceof SocialInvalidGrantError) {
          return { ...view, connection: view.connection && { ...view.connection, state: "NEEDS_RECONNECT" }, snapshot: null, error: "The network no longer accepts this connection. Connect it again." };
        }
        return { ...view, snapshot: null, error: err instanceof Error && err.message ? err.message : "The network could not be reached just now." };
      }
    }),
  );
  return { canManage, accounts, connectedCount: accounts.filter((a) => a.connection && a.connection.state === "CONNECTED").length };
}

const cache = new Map<string, { at: number; snapshot: SocialSnapshot }>();

async function readSnapshot(organizationId: string, row: OAuthConnection): Promise<SocialSnapshot> {
  const hit = cache.get(row.id);
  if (hit && Date.now() - hit.at < SNAPSHOT_TTL_MS) return hit.snapshot;
  const token = await getSocialAccessToken(organizationId, row.id);
  const snapshot = await getSocialProvider(row.provider as SocialProviderKey).fetchSnapshot(token);
  cache.set(row.id, { at: Date.now(), snapshot });
  await withOrgContext(organizationId, (tx) => tx.oAuthConnection.update({ where: { id: row.id }, data: { lastSyncedAt: new Date(), lastError: null, lastErrorAt: null } }));
  return snapshot;
}

async function markNeedsReconnect(organizationId: string, id: string) {
  await withOrgContext(organizationId, (tx) =>
    tx.oAuthConnection.update({ where: { id }, data: { status: "NEEDS_RECONNECT", lastError: "The network no longer accepts this connection. Connect again.", lastErrorAt: new Date() } }),
  );
}

/** A decrypted access token that is good for a day at least, extending it when needed. A network that refuses moves the account to NEEDS_RECONNECT. */
export async function getSocialAccessToken(organizationId: string, id: string): Promise<string> {
  const row = await withOrgContext(organizationId, (tx) => tx.oAuthConnection.findFirst({ where: { id, organizationId, kind: SOCIAL_KIND, revokedAt: null } }));
  if (!row || !row.accessTokenEnc) throw new SocialInvalidGrantError("This account is disconnected.");
  if (row.status !== "CONNECTED") throw new SocialInvalidGrantError();
  if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS) return openSecret(row.accessTokenEnc);
  try {
    const tokens = await getSocialProvider(row.provider as SocialProviderKey).refresh({
      accessToken: openSecret(row.accessTokenEnc),
      refreshToken: row.refreshTokenEnc ? openSecret(row.refreshTokenEnc) : null,
    });
    await withOrgContext(organizationId, (tx) =>
      tx.oAuthConnection.update({
        where: { id: row.id },
        data: {
          accessTokenEnc: sealSecret(tokens.accessToken),
          ...(tokens.refreshToken ? { refreshTokenEnc: sealSecret(tokens.refreshToken) } : {}),
          tokenExpiresAt: new Date(Date.now() + tokens.expiresInSeconds * 1000),
          lastRefreshedAt: new Date(),
          lastError: null,
          lastErrorAt: null,
        },
      }),
    );
    return tokens.accessToken;
  } catch (err) {
    if (err instanceof SocialInvalidGrantError) {
      // A token that has not run out yet is still good: only give up once it is truly dead.
      if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() > Date.now()) return openSecret(row.accessTokenEnc);
      await markNeedsReconnect(organizationId, row.id);
    }
    throw err;
  }
}

/** Disconnects: tells the network to drop the grant (best effort), wipes the tokens, stops reading. */
export async function disconnectSocial(ctx: AuthContext, id: string) {
  requirePermission(ctx, "social.publish");
  const row = await withOrgContext(ctx.organizationId, (tx) => tx.oAuthConnection.findFirst({ where: { id, organizationId: ctx.organizationId, kind: SOCIAL_KIND } }));
  if (!row) throw new NotFoundError("Connection", id);
  if (row.revokedAt) return viewOf(row.provider as SocialProviderKey, undefined);
  try {
    await getSocialProvider(row.provider as SocialProviderKey).revoke({
      accessToken: row.accessTokenEnc ? openSecret(row.accessTokenEnc) : null,
      refreshToken: row.refreshTokenEnc ? openSecret(row.refreshTokenEnc) : null,
    });
  } catch {
    /* the local revoke below is what stops the reading; the network call is a courtesy */
  }
  await withOrgContext(ctx.organizationId, (tx) =>
    tx.oAuthConnection.update({ where: { id: row.id }, data: { status: "REVOKED", revokedAt: new Date(), accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null, syncCursor: null } }),
  );
  cache.delete(row.id);
  await recordAuditEvent({
    organizationId: ctx.organizationId,
    actorMembershipId: ctx.membershipId,
    action: "social.disconnected",
    entityType: "OAuthConnection",
    entityId: row.id,
    metadata: { provider: row.provider },
  });
  return viewOf(row.provider as SocialProviderKey, undefined);
}

/** Publishes now to a connected account that allows it. */
export async function publishSocialPost(ctx: AuthContext, input: { connectionId: string; text: string; imageUrl?: string | null }) {
  requirePermission(ctx, "social.publish");
  const row = await withOrgContext(ctx.organizationId, (tx) => tx.oAuthConnection.findFirst({ where: { id: input.connectionId, organizationId: ctx.organizationId, kind: SOCIAL_KIND, revokedAt: null } }));
  if (!row) throw new NotFoundError("Connection", input.connectionId);
  const key = row.provider as SocialProviderKey;
  const provider = getSocialProvider(key);
  if (!SOCIAL_CAN_PUBLISH[key] || !provider.publish) {
    throw new ValidationError(`${SOCIAL_NAMES[key]} does not allow posting from Figbloom yet.`, [{ path: "connectionId", message: "Posting is not available for this network.", code: "SOCIAL_PUBLISH_UNSUPPORTED" }]);
  }
  if (row.status !== "CONNECTED") throw new ValidationError("Connect this account again before posting.", [{ path: "connectionId", message: "Connect again.", code: "CONNECTION_NEEDS_RECONNECT" }]);
  let result: { id: string; url: string | null };
  try {
    const token = await getSocialAccessToken(ctx.organizationId, row.id);
    result = await provider.publish({ accessToken: token, text: input.text, imageUrl: input.imageUrl ?? null });
  } catch (err) {
    if (err instanceof SocialInvalidGrantError) throw new ValidationError("Connect this account again before posting.", [{ path: "connectionId", message: "Connect again.", code: "CONNECTION_NEEDS_RECONNECT" }]);
    if (err instanceof SocialNoAccountError) throw new ValidationError(err.message, [{ path: "connectionId", message: err.message, code: "SOCIAL_NO_ACCOUNT" }]);
    if (err instanceof Error && err.name === "Error") throw new ValidationError(err.message, [{ path: "text", message: err.message, code: "SOCIAL_PUBLISH_REFUSED" }]);
    throw new ApiError(503, "SERVICE_UNAVAILABLE", `${SOCIAL_NAMES[key]} could not be reached just now. Try again in a moment.`);
  }
  cache.delete(row.id);
  await recordAuditEvent({
    organizationId: ctx.organizationId,
    actorMembershipId: ctx.membershipId,
    action: "social.published",
    entityType: "OAuthConnection",
    entityId: row.id,
    metadata: { provider: key, postId: result.id, withImage: !!input.imageUrl },
  });
  return { id: result.id, url: result.url, provider: key };
}

/** The scheduled job: extends tokens that expire within a day so a page view never hits a dead token. Returns counts only. */
export async function refreshExpiringSocial(organizationId: string) {
  const soon = new Date(Date.now() + REFRESH_MARGIN_MS);
  const rows = await withOrgContext(organizationId, (tx) =>
    tx.oAuthConnection.findMany({ where: { organizationId, kind: SOCIAL_KIND, status: "CONNECTED", revokedAt: null, tokenExpiresAt: { lt: soon } }, select: { id: true } }),
  );
  let refreshed = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await getSocialAccessToken(organizationId, r.id);
      refreshed += 1;
    } catch {
      failed += 1;
    }
  }
  return { checked: rows.length, refreshed, failed };
}

/** Test hook: forget what was read, so the next read asks the (fake) network again. */
export function clearSocialCache(): void {
  cache.clear();
}
