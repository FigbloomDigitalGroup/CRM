import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma, type OrganizationStatus } from "@prisma/client";
import { platformClient, type PlatformClient } from "../auth/figbloom/platformClient";
import { adminDb } from "../db/adminClient";
import { recordAuditEvent } from "../repositories/auditEvents";
import { releaseJobLock, tryAcquireJobLock } from "../repositories/scheduledJobRuns";

/**
 * CRM's link to the Figbloom platform (ERP/CRM_PLATFORM_CONTRACT.md section 2). Behind `PLATFORM_LINK_ENABLED`
 * (off by default: nothing here runs and the console endpoints don't exist).
 *
 * - Every CRM organisation is registered with the platform as an organisation and a tenant (same local ID). A change
 *   is sent right away; if the platform can't be reached it waits in `platform_sync_queue` and
 *   `npm run platform:sync` (every 15 minutes, with the notifications sweep) retries it with backoff.
 * - The first registration copies CRM's status (`backfill: true`): staff created the organisation, so it is active.
 *   After that the status is the platform's: the console suspends and reactivates, and the decision webhook applies it.
 */

type Env = Record<string, string | undefined>;

export const ORGANIZATION = "organization";
/**
 * The platform's company (tenant) id for a CRM organisation (ERP PORTAL_CONTRACT.md 5 and 11.3): kept from the answer
 * to PUT /products/crm/tenants/{local_id}, or stored when the organisation was set up from platform.module.enabled.
 * One platform company has at most one CRM organisation (a partial unique index on platform_id for this kind).
 */
export const TENANT = "tenant";
const SYNC_JOB = "platform-sync";
const BATCH = 50;
// a run that hasn't finished in 10 minutes has died: another may take over
const LOCK_STALE_MS = 10 * 60_000;

export function platformLinkEnabled(env: Env = process.env): boolean {
  return (env.PLATFORM_LINK_ENABLED ?? "").trim().toLowerCase() === "true";
}

/** 1, 2, 4 ... minutes, at most an hour. */
export const backoffMs = (attempts: number) => Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), 3_600_000);

const toPlatformStatus = (status: OrganizationStatus) => (status === "ACTIVE" ? "active" : "suspended");

/** The organisation's first Management member (the admin it was created for), for the platform's owner email. */
async function ownerEmailOf(organizationId: string): Promise<string | null> {
  const owner = await adminDb.membership.findFirst({
    where: { organizationId, role: { key: "MANAGEMENT" }, status: { in: ["ACTIVE", "PENDING"] } },
    orderBy: [{ createdAt: "asc" }],
    select: { user: { select: { email: true } } },
  });
  return owner?.user.email ?? null;
}

type SyncClient = Pick<PlatformClient, "putOrganization" | "putTenant">;

/**
 * Sends one organisation (and its tenant) to the platform and keeps the platform's IDs (the organisation's, and the
 * company's for the Figbloom bar). Returns the platform organisation's ID, or null when nothing was sent because the
 * platform made this organisation (see below). Throws when it fails.
 */
export async function syncOrganization(
  organizationId: string,
  client: SyncClient = platformClient(),
  /** Queues the organisation's people when it is linked the first time (platformMembersService.ts; tests replace it). */
  queueMembers?: (organizationId: string) => Promise<unknown>,
): Promise<string | null> {
  const org = await adminDb.organization.findUniqueOrThrow({ where: { id: organizationId } });
  const link = await adminDb.platformLink.findUnique({
    where: { entityKind_localId: { entityKind: ORGANIZATION, localId: org.id } },
  });
  // An organisation the platform made (set up from platform.module.enabled, platformEventsService.ts) already is the
  // platform's company: it has a tenant link and no platform organisation of CRM's own. Registering it as a CRM
  // organisation would make a second platform organisation and move the company under it, so it is skipped (null).
  if (!link && (await platformTenantIdOf(org.id))) return null;
  const registered = await client.putOrganization(org.id, {
    name: org.name,
    owner_email: await ownerEmailOf(org.id),
    created_at: org.createdAt.toISOString(),
    // only the first time: from then on the status is the platform's
    ...(link ? {} : { status: toPlatformStatus(org.status), backfill: true }),
  });
  const tenant = await client.putTenant(org.id, { name: org.name, slug: org.slug, organization_local_id: org.id, created_at: org.createdAt.toISOString() });
  // linked for the first time: queue everyone in it for the platform (nothing while member reports are off) BEFORE the
  // link is written. If queueing fails part-way, no link is written and the retry queues them again; once the link
  // exists nobody is queued from here again.
  if (!link) {
    const queue = queueMembers ?? (await import("./platformMembersService")).queueOrganizationMembers;
    await queue(org.id);
  }
  await adminDb.platformLink.upsert({
    where: { entityKind_localId: { entityKind: ORGANIZATION, localId: org.id } },
    create: { entityKind: ORGANIZATION, localId: org.id, platformId: registered.organization_id },
    update: { platformId: registered.organization_id },
  });
  // the platform's company id, for the Figbloom bar and ?figbloom_company= links (after the organisation's link: a
  // tenant link alone means "made by the platform", see above)
  if (typeof tenant?.tenant_id === "string" && tenant.tenant_id) await rememberTenantId(org.id, tenant.tenant_id);
  return registered.organization_id;
}

/** The platform's company (tenant) id for a CRM organisation, or null when it has none yet. */
export async function platformTenantIdOf(organizationId: string): Promise<string | null> {
  const row = await adminDb.platformLink.findUnique({
    where: { entityKind_localId: { entityKind: TENANT, localId: organizationId } },
    select: { platformId: true },
  });
  return row?.platformId ?? null;
}

/** The CRM organisation of a platform company, or null. */
export async function organizationForTenant(tenantId: string): Promise<string | null> {
  const row = await adminDb.platformLink.findFirst({ where: { entityKind: TENANT, platformId: tenantId }, select: { localId: true } });
  return row?.localId ?? null;
}

/**
 * Keeps the platform's company id for an organisation. A different organisation already holding that id (the
 * platform links one company to one CRM id, so it can't happen through it) is left as it is and logged.
 */
async function rememberTenantId(organizationId: string, tenantId: string): Promise<void> {
  try {
    await adminDb.platformLink.upsert({
      where: { entityKind_localId: { entityKind: TENANT, localId: organizationId } },
      create: { entityKind: TENANT, localId: organizationId, platformId: tenantId },
      update: { platformId: tenantId },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      console.error("[platform] this platform company is already linked to another CRM organisation; not stored");
      return;
    }
    throw err;
  }
}

/**
 * Every organisation for scripts/platform-backfill.ts, with where it stands: "linked" (CRM registered it), "platform"
 * (set up by the platform from platform.module.enabled: already linked, never registered again) or "new". Reads only.
 */
export async function planOrganizationBackfill(): Promise<
  { id: string; name: string; slug: string; status: OrganizationStatus; state: "linked" | "platform" | "new" }[]
> {
  const orgs = await adminDb.organization.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, slug: true, status: true } });
  const links = await adminDb.platformLink.findMany({ where: { entityKind: { in: [ORGANIZATION, TENANT] } }, select: { localId: true, entityKind: true } });
  const registered = new Set(links.filter((l) => l.entityKind === ORGANIZATION).map((l) => l.localId));
  const tenants = new Set(links.filter((l) => l.entityKind === TENANT).map((l) => l.localId));
  return orgs.map((o) => ({ ...o, state: registered.has(o.id) ? "linked" : tenants.has(o.id) ? "platform" : "new" }));
}

/** Whether the organisation is linked to a platform company (registered by CRM, or set up by the platform). */
export async function isLinkedToPlatform(organizationId: string): Promise<boolean> {
  const n = await adminDb.platformLink.count({ where: { localId: organizationId, entityKind: { in: [ORGANIZATION, TENANT] } } });
  return n > 0;
}

/** Puts the organisation on the queue (or brings its row forward). */
export async function queueOrganization(organizationId: string): Promise<void> {
  await adminDb.platformSyncQueue.upsert({
    where: { entityKind_localId: { entityKind: ORGANIZATION, localId: organizationId } },
    create: { entityKind: ORGANIZATION, localId: organizationId },
    update: { nextAttemptAt: new Date() },
  });
}

/**
 * An organisation was created or renamed: tell the platform now, or leave it queued for the next sync. Never throws:
 * the change in CRM has already happened and must not fail because the platform is away.
 */
export async function organizationChanged(organizationId: string, client?: SyncClient): Promise<void> {
  if (!platformLinkEnabled()) return;
  await queueOrganization(organizationId);
  await sendQueued(organizationId, client);
}

/** Sends one queued organisation: done -> the row goes; failed -> retried later with backoff. */
async function sendQueued(organizationId: string, client?: SyncClient): Promise<boolean> {
  try {
    await syncOrganization(organizationId, client);
    await adminDb.platformSyncQueue.deleteMany({ where: { entityKind: ORGANIZATION, localId: organizationId } });
    return true;
  } catch (err) {
    const row = await adminDb.platformSyncQueue.findUnique({
      where: { entityKind_localId: { entityKind: ORGANIZATION, localId: organizationId } },
    });
    const attempts = (row?.attempts ?? 0) + 1;
    await adminDb.platformSyncQueue.updateMany({
      where: { entityKind: ORGANIZATION, localId: organizationId },
      data: {
        attempts,
        nextAttemptAt: new Date(Date.now() + backoffMs(attempts)),
        lastError: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      },
    });
    return false;
  }
}

/**
 * The retry run (`npm run platform:sync`): every due organisation row, one run at a time across servers, then the
 * member reports waiting (platformMembersService.ts; nothing while they are off).
 */
export async function runPlatformSync(
  client?: SyncClient & Partial<Pick<PlatformClient, "putMember">>,
): Promise<{ sent: number; failed: number; skipped: boolean }> {
  if (!platformLinkEnabled()) return { sent: 0, failed: 0, skipped: true };
  if (!(await tryAcquireJobLock(SYNC_JOB, LOCK_STALE_MS))) return { sent: 0, failed: 0, skipped: true };
  let sent = 0;
  let failed = 0;
  try {
    const due = await adminDb.platformSyncQueue.findMany({
      where: { entityKind: ORGANIZATION, nextAttemptAt: { lte: new Date() } },
      orderBy: { nextAttemptAt: "asc" },
      take: BATCH,
    });
    for (const row of due) {
      if (await sendQueued(row.localId, client)) sent += 1;
      else failed += 1;
    }
    const { runMemberSync } = await import("./platformMembersService");
    const members = await runMemberSync(client?.putMember ? (client as Pick<PlatformClient, "putMember">) : undefined);
    sent += members.sent;
    failed += members.failed;
    // "You've been added" emails a platform set-up couldn't finish (platformEventsService.ts)
    const { sendAddedEmails } = await import("./platformEventsService");
    const emails = await sendAddedEmails();
    sent += emails.sent;
    failed += emails.failed;
  } finally {
    await releaseJobLock(SYNC_JOB, failed ? { success: false, error: `${failed} not sent; retried later` } : { success: true });
  }
  return { sent, failed, skipped: false };
}

// ---------------------------------------------------------------------------------------------
// decisions from the console (the platform's decision webhook)
// ---------------------------------------------------------------------------------------------

/** The platform's signature check: HMAC-SHA256 over "<timestamp>.<raw body>", within 5 minutes. */
export function verifyPlatformSignature(
  secret: string,
  rawBody: string,
  signature: string | null,
  timestamp: string | null,
  nowMs = Date.now(),
): boolean {
  if (!secret || !signature || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`);
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface PlatformDecision {
  organization: { id: string; local_id: string; status: string; status_reason: string | null };
  decided_by?: string;
  decided_at?: string;
}

export class UnknownOrganizationError extends Error {
  constructor() {
    super("This organisation is not one of CRM's.");
    this.name = "UnknownOrganizationError";
  }
}

/**
 * Applies a console decision: suspended (or rejected) -> SUSPENDED, active -> ACTIVE. A repeated delivery changes
 * nothing. Suspending ends the sessions opened in that organisation; members see the "access is paused" no-access.
 */
export async function applyPlatformDecision(deliveryId: string, decision: PlatformDecision): Promise<"applied" | "repeated" | "unchanged"> {
  const { local_id: localId, id: platformId, status, status_reason: reason } = decision.organization;
  const target: OrganizationStatus | null =
    status === "active" ? "ACTIVE" : status === "suspended" || status === "rejected" ? "SUSPENDED" : null;
  const org = await adminDb.organization.findUnique({ where: { id: localId } });
  const link = org
    ? await adminDb.platformLink.findUnique({ where: { entityKind_localId: { entityKind: ORGANIZATION, localId } } })
    : null;
  // only an organisation CRM registered, under the same platform ID
  if (!org || (link && link.platformId !== platformId)) throw new UnknownOrganizationError();

  try {
    await adminDb.platformDelivery.create({ data: { deliveryId } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "repeated";
    throw err;
  }
  if (!target || target === org.status || org.status === "INACTIVE") return "unchanged";

  await adminDb.organization.update({ where: { id: org.id }, data: { status: target } });
  if (target === "SUSPENDED") {
    await adminDb.session.updateMany({
      where: { organizationId: org.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: "ORGANIZATION_SUSPENDED" },
    });
  }
  if (!link) {
    await adminDb.platformLink.create({ data: { entityKind: ORGANIZATION, localId: org.id, platformId } });
    // linked here for the first time: its people can be reported now (nothing while member reports are off)
    const { queueOrganizationMembers } = await import("./platformMembersService");
    await queueOrganizationMembers(org.id).catch((err) =>
      console.error("[platform members] could not queue the organisation's people:", err instanceof Error ? err.message : err),
    );
  }
  await recordAuditEvent({
    organizationId: org.id,
    action: target === "SUSPENDED" ? "organization.suspended" : "organization.reactivated",
    entityType: "Organization",
    entityId: org.id,
    metadata: { via: "figbloom-console", reason: reason ?? null, decidedBy: decision.decided_by ?? null },
  });
  return "applied";
}
