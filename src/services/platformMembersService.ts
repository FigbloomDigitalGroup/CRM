import { Prisma } from "@prisma/client";
import { PlatformError, platformClient, type MemberBody, type PlatformClient } from "../auth/figbloom/platformClient";
import { adminDb } from "../db/adminClient";
import { backoffMs, isLinkedToPlatform, ORGANIZATION, platformLinkEnabled, TENANT } from "./platformLinkService";

/**
 * Telling the Figbloom platform who is in each CRM organisation (ERP PORTAL_CONTRACT.md 4.2), so the ERP portal
 * (erp.figbloom.org) and the Figbloom bar list the organisation for them. Behind PLATFORM_MEMBERS=on (with the
 * platform link, PLATFORM_LINK_ENABLED=true); off by default, when nothing here sends anything.
 *
 * - Whenever someone is invited, joins, changes role, is deactivated or reactivated, is removed, or is linked to their
 *   Figbloom account, the change is queued in platform_sync_queue (entity_kind "member", local_id
 *   "<organisationId>:<userId>") and sent at once. If the platform can't be reached the row stays and `npm run
 *   platform:sync` retries it with backoff, like the organisations. A failure never undoes or blocks the change in CRM.
 * - What is sent is the person's state when it is sent, read afresh: PUT /products/crm/tenants/{orgId}/members
 *   { sub, status: "active" | "removed", is_admin }. So a late or repeated send can't report something old, and the
 *   platform's upsert makes every send safe to repeat.
 * - Only organisations linked to the platform (platform_links), and only people linked to a Figbloom account
 *   (User.identitySub): the platform knows people by their Figbloom sub. Someone not linked yet is reported when they
 *   are (their first Figbloom sign-in, or accepting an invitation), and an organisation not linked yet has all its
 *   people reported when it is linked.
 * - "active" means they can work in the organisation today: an ACTIVE membership and an ACTIVE account. Anything else
 *   (invited and not yet accepted, deactivated, removed, account inactive or gone) is "removed". An admin is a
 *   Management member granted inside CRM (`adminFromCompany: false`); Management inherited only from the company
 *   Admin level (`adminFromCompany: true`) reports `is_admin: false` so it isn't recorded as a CRM product admin.
 *
 * Platform tables and memberships across organisations: the schema owner's client (adminDb), like platformLinkService.
 */

type Env = Record<string, string | undefined>;
type Client = Pick<PlatformClient, "putMember">;

export const MEMBER = "member";
export const ADMIN_ROLE_KEY = "MANAGEMENT";
const BATCH = 100;
/** A claimed row is one send's for this long: a run that dies mid-send frees its rows after it. */
const LEASE_MS = 5 * 60_000;

/** Whether member reports are on: PLATFORM_MEMBERS=on, with the platform link on. */
export function platformMembersEnabled(env: Env = process.env): boolean {
  return platformLinkEnabled(env) && (env.PLATFORM_MEMBERS ?? "").trim().toLowerCase() === "on";
}

/** The queue row's local id for one person in one organisation. Both ids are UUIDs: no colon. */
export const memberKey = (organizationId: string, userId: string) => `${organizationId}:${userId}`;

export function parseMemberKey(key: string): { organizationId: string; userId: string } | null {
  const i = key.indexOf(":");
  if (i <= 0 || i === key.length - 1 || key.indexOf(":", i + 1) !== -1) return null;
  return { organizationId: key.slice(0, i), userId: key.slice(i + 1) };
}

export interface MemberFacts {
  user: { identitySub: string | null; status: string } | null;
  membership: { status: string; roleKey: string; adminFromCompany?: boolean } | null;
}

/**
 * What to tell the platform about one person in one organisation, or null when there is nothing to say (no Figbloom
 * sub known). `fallbackSub` is the sub remembered when the change was queued, for someone whose account is gone since.
 */
export function memberReport(facts: MemberFacts, fallbackSub: string | null = null): MemberBody | null {
  const sub = facts.user?.identitySub ?? fallbackSub;
  if (!sub) return null;
  const { user, membership } = facts;
  const active = !!user && !!membership && membership.status === "ACTIVE" && user.status === "ACTIVE";
  return {
    sub,
    status: active ? "active" : "removed",
    is_admin: active && membership!.roleKey === ADMIN_ROLE_KEY && !membership!.adminFromCompany,
  };
}

/** The facts memberReport needs, read now. */
export async function memberFacts(organizationId: string, userId: string): Promise<MemberFacts> {
  const user = await adminDb.user.findUnique({
    where: { id: userId },
    select: {
      identitySub: true,
      status: true,
      memberships: { where: { organizationId }, select: { status: true, adminFromCompany: true, role: { select: { key: true } } } },
    },
  });
  if (!user) return { user: null, membership: null };
  const m = user.memberships[0];
  return {
    user: { identitySub: user.identitySub, status: user.status },
    membership: m ? { status: m.status, roleKey: m.role.key, adminFromCompany: m.adminFromCompany } : null,
  };
}

/**
 * Puts one person's report on the queue, or marks their row as changed again (one row per person and organisation).
 *
 * An existing row's next attempt is never moved: it may be leased by a send in flight, and moving it would let a second
 * send run beside it, so an older answer could land last. The version goes up instead; the send in flight sees that
 * when it finishes and sends again (done, sendNow). A row waiting after a failure keeps its backoff.
 */
export async function queueMember(organizationId: string, userId: string): Promise<void> {
  const known = (await adminDb.user.findUnique({ where: { id: userId }, select: { identitySub: true } }))?.identitySub ?? null;
  const payload = { organizationId, userId, sub: known } as Prisma.InputJsonValue;
  const localId = memberKey(organizationId, userId);
  await adminDb.platformSyncQueue.upsert({
    where: { entityKind_localId: { entityKind: MEMBER, localId } },
    create: { entityKind: MEMBER, localId, payload },
    // a sub remembered earlier is kept when none is known now
    update: { ...(known ? { payload } : {}), version: { increment: 1 } },
  });
}

/** Queues everyone with a membership in the organisation (it was just linked). Nothing while member reports are off. */
export async function queueOrganizationMembers(organizationId: string): Promise<number> {
  if (!platformMembersEnabled()) return 0;
  const rows = await adminDb.membership.findMany({ where: { organizationId }, select: { userId: true } });
  for (const r of rows) await queueMember(organizationId, r.userId);
  return rows.length;
}

/** Queues everyone in the organisation and sends each report now, waiting for them (set-up from the platform). */
export async function reportOrganizationMembers(organizationId: string, client?: Client): Promise<{ sent: number; failed: number }> {
  if (!platformMembersEnabled()) return { sent: 0, failed: 0 };
  const rows = await adminDb.membership.findMany({ where: { organizationId }, select: { userId: true } });
  let sent = 0;
  let failed = 0;
  for (const r of rows) {
    await queueMember(organizationId, r.userId);
    const outcome = await sendNow(memberKey(organizationId, r.userId), client);
    if (outcome === "sent") sent += 1;
    if (outcome === "failed") failed += 1;
  }
  return { sent, failed };
}

export interface MemberChangeOptions {
  client?: Client;
  /** Wait for the send (scripts and tests). By default the change is queued and sent in the background. */
  wait?: boolean;
}

/**
 * Someone joined, left, or changed role or status in `organizationId`. Queues the report and sends it (in the
 * background unless `wait`). Never throws: the change in CRM has happened and must not fail because the platform, or
 * the queue, is away. Does nothing while member reports are off.
 */
export async function memberChanged(
  organizationId: string | null | undefined,
  userId: string | null | undefined,
  options: MemberChangeOptions = {},
): Promise<void> {
  if (!organizationId || !userId || !platformMembersEnabled()) return;
  try {
    await queueMember(organizationId, userId);
  } catch (err) {
    console.error("[platform members] could not queue a member report:", err instanceof Error ? err.message : err);
    return;
  }
  const sending = sendNow(memberKey(organizationId, userId), options.client).catch((err) => {
    console.error("[platform members] could not send a member report:", err instanceof Error ? err.message : err);
  });
  if (options.wait) await sending;
}

/** The person was linked to their Figbloom account: report them in each organisation they are in. Never throws. */
export async function userMembershipsChanged(userId: string | null | undefined, options: MemberChangeOptions = {}): Promise<void> {
  if (!userId || !platformMembersEnabled()) return;
  try {
    const rows = await adminDb.membership.findMany({ where: { userId }, select: { organizationId: true } });
    for (const r of rows) await memberChanged(r.organizationId, userId, options);
  } catch (err) {
    console.error("[platform members] could not queue the person's organisations:", err instanceof Error ? err.message : err);
  }
}

interface Claimed {
  id: string;
  localId: string;
  version: number;
  attempts: number;
  payload: Prisma.JsonValue;
}

/**
 * Due member rows for this run (all, or one), leased so that overlapping runs never send the same row twice. Plain
 * Prisma queries with times from this process (as the organisation queue), never the database's clock: a row is
 * taken only if its next attempt is still the one read, so of two runs reading it at once only one wins.
 */
async function claim(filter: { localId?: string; limit?: number }): Promise<Claimed[]> {
  const now = new Date();
  const due = await adminDb.platformSyncQueue.findMany({
    where: { entityKind: MEMBER, nextAttemptAt: { lte: now }, ...(filter.localId ? { localId: filter.localId } : {}) },
    orderBy: { nextAttemptAt: "asc" },
    take: filter.limit ?? 1,
    select: { id: true, localId: true, version: true, attempts: true, payload: true, nextAttemptAt: true },
  });
  const lease = new Date(now.getTime() + LEASE_MS);
  const claimed: Claimed[] = [];
  for (const row of due) {
    const won = await adminDb.platformSyncQueue.updateMany({ where: { id: row.id, nextAttemptAt: row.nextAttemptAt }, data: { nextAttemptAt: lease } });
    if (won.count) claimed.push(row);
  }
  return claimed;
}

/** At most this many sends in a row for one person, when changes keep coming while each is on its way. */
const RESENDS = 3;

/**
 * Sends one person's row now if it is due (not leased by another send, not waiting after a failure), and again while
 * a newer change came in during the send. Returns the last outcome, or null when nothing was due.
 */
async function sendNow(localId: string, client?: Client): Promise<SendOutcome | null> {
  let outcome: SendOutcome | null = null;
  for (let i = 0; i < RESENDS; i++) {
    const [row] = await claim({ localId });
    if (!row) break;
    outcome = await send(row, client);
    if (outcome === "failed" || outcome === "waiting") break;
  }
  return outcome;
}

/**
 * Clears a row unless a newer change came in while it was on its way: then it is due at once (the lease ends) and is
 * sent again with the facts as they are now.
 */
async function done(row: Claimed): Promise<void> {
  const cleared = await adminDb.platformSyncQueue.deleteMany({ where: { id: row.id, version: row.version } });
  if (!cleared.count) await adminDb.platformSyncQueue.updateMany({ where: { id: row.id }, data: { nextAttemptAt: new Date() } });
}

/** waiting: the organisation is being linked right now; the report is sent once it is (not a failure). */
export type SendOutcome = "sent" | "skipped" | "failed" | "waiting";

/**
 * Sends one claimed row. Nothing to send (organisation not linked, person not on Figbloom yet): the row goes, as the
 * link or the person's Figbloom sign-in queues them again. The platform refusing for good (404: the organisation isn't
 * linked there, or the sub is no Figbloom account) is logged and the row goes; anything else waits with backoff.
 */
async function send(row: Claimed, client?: Client): Promise<SendOutcome> {
  const key = parseMemberKey(row.localId);
  if (!key) {
    await done(row);
    return "skipped";
  }
  try {
    if (!(await isLinkedToPlatform(key.organizationId))) {
      // Being linked right now (its registration is queued: syncOrganization queues the people before it writes the
      // link, so a failure part-way is redone): wait for the link rather than drop a change made in that window.
      // Not being linked at all: drop it; linking later queues everyone again.
      if (await organizationBeingLinked(key.organizationId)) {
        await later(row, "the organisation is being linked to the platform", false);
        return "waiting";
      }
      await done(row);
      return "skipped";
    }
    const remembered = (row.payload as { sub?: unknown } | null)?.sub;
    const report = memberReport(await memberFacts(key.organizationId, key.userId), typeof remembered === "string" ? remembered : null);
    if (!report) {
      await done(row);
      return "skipped";
    }
    await (client ?? platformClient()).putMember(key.organizationId, report);
    await done(row);
    return "sent";
  } catch (err) {
    if (err instanceof PlatformError && err.status === 404) {
      console.error(`[platform members] the platform refused a member report for good: ${err.status} ${err.code}`);
      await done(row);
      return "skipped";
    }
    await later(row, err instanceof Error ? err.message : String(err), true);
    return "failed";
  }
}

/** The organisation's registration with the platform is queued (organisation queue row), so its link is on the way. */
async function organizationBeingLinked(organizationId: string): Promise<boolean> {
  return (await adminDb.platformSyncQueue.count({ where: { entityKind: ORGANIZATION, localId: organizationId } })) > 0;
}

/**
 * Leaves a row for a later run. A failure counts an attempt and backs off (1, 2, 4 ... minutes); waiting for the link
 * is tried again in a minute, without counting.
 */
async function later(row: Claimed, reason: string, failed: boolean): Promise<void> {
  const attempts = failed ? row.attempts + 1 : row.attempts;
  await adminDb.platformSyncQueue.updateMany({
    where: { id: row.id },
    data: { attempts, nextAttemptAt: new Date(Date.now() + (failed ? backoffMs(attempts) : 60_000)), lastError: reason.slice(0, 500) },
  });
}

/** The retry run, part of `npm run platform:sync`: every due member row, at most BATCH. */
export async function runMemberSync(client?: Client): Promise<{ sent: number; failed: number }> {
  if (!platformMembersEnabled()) return { sent: 0, failed: 0 };
  const due = await claim({ limit: BATCH });
  let sent = 0;
  let failed = 0;
  for (const row of due) {
    const outcome = await send(row, client);
    if (outcome === "sent") sent += 1;
    if (outcome === "failed") failed += 1;
  }
  return { sent, failed };
}

// ---------------------------------------------------------------------------------------------------------------------
// The one-off backfill (scripts/platform-members-backfill.ts)

export interface BackfillOrganization {
  id: string;
  slug: string;
  name: string;
  linked: boolean;
  /** The platform's company id is known (the Figbloom bar and ?figbloom_company= links need it). */
  tenantKnown: boolean;
  members: { userId: string; email: string; report: MemberBody | null }[];
}

/**
 * Every organisation (or only `organizationIds`) with everyone in it and what would be sent for each (dry run). Reads
 * only: three queries, whatever the number of organisations.
 */
export async function planMembersBackfill(organizationIds?: string[]): Promise<BackfillOrganization[]> {
  const only = organizationIds ? { id: { in: organizationIds } } : {};
  const orgs = await adminDb.organization.findMany({ where: only, orderBy: { createdAt: "asc" }, select: { id: true, slug: true, name: true } });
  const ids = orgs.map((o) => o.id);
  const links = await adminDb.platformLink.findMany({
    where: { localId: { in: ids }, entityKind: { in: [ORGANIZATION, TENANT] } },
    select: { localId: true, entityKind: true },
  });
  const linked = new Set(links.map((l) => l.localId));
  const tenants = new Set(links.filter((l) => l.entityKind === TENANT).map((l) => l.localId));
  const memberships = await adminDb.membership.findMany({
    where: { organizationId: { in: ids } },
    orderBy: { createdAt: "asc" },
    select: {
      organizationId: true,
      userId: true,
      status: true,
      adminFromCompany: true,
      role: { select: { key: true } },
      user: { select: { email: true, identitySub: true, status: true } },
    },
  });
  return orgs.map((org) => ({
    id: org.id,
    slug: org.slug,
    name: org.name,
    linked: linked.has(org.id),
    tenantKnown: tenants.has(org.id),
    members: memberships
      .filter((m) => m.organizationId === org.id)
      .map((m) => ({
        userId: m.userId,
        email: m.user.email,
        report: memberReport({
          user: { identitySub: m.user.identitySub, status: m.user.status },
          membership: { status: m.status, roleKey: m.role.key, adminFromCompany: m.adminFromCompany },
        }),
      })),
  }));
}

export interface BackfillResult {
  sent: number;
  failed: number;
  /** People with no Figbloom account linked yet (they are reported at their first Figbloom sign-in). */
  notOnFigbloom: number;
  /** Organisations not linked to the platform (scripts/platform-backfill.ts registers them). */
  unlinkedOrganizations: number;
}

/**
 * Reports everyone in every linked organisation, straight to the platform (not through the queue), one at a time. Safe
 * to run again: the platform's route is an upsert, and an unchanged person changes nothing there.
 */
export async function applyMembersBackfill(
  organizations: BackfillOrganization[],
  client: Client,
  log: (line: string) => void,
): Promise<BackfillResult> {
  const result: BackfillResult = { sent: 0, failed: 0, notOnFigbloom: 0, unlinkedOrganizations: 0 };
  for (const o of organizations) {
    if (!o.linked) {
      result.unlinkedOrganizations += 1;
      continue;
    }
    for (const m of o.members) {
      if (!m.report) {
        result.notOnFigbloom += 1;
        continue;
      }
      try {
        const answer = await client.putMember(o.id, m.report);
        result.sent += 1;
        log(`sent    ${o.slug}  ${m.email}  ${m.report.status}${m.report.is_admin ? " admin" : ""}${answer?.changed === false ? " (unchanged)" : ""}`);
      } catch (err) {
        result.failed += 1;
        const what = err instanceof PlatformError ? `${err.status} ${err.code}` : err instanceof Error ? err.name : "error";
        log(`FAILED  ${o.slug}  ${m.email}  ${what}`);
      }
    }
  }
  return result;
}
