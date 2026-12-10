import { Prisma } from "@prisma/client";
import { deliverOrLog } from "../auth/email";
import { PlatformError, platformClient, type PlatformClient } from "../auth/figbloom/platformClient";
import { adminDb } from "../db/adminClient";
import { recordAuditEvent } from "../repositories/auditEvents";
import { seedOrganizationDefaults } from "./organizationDefaults";
import { slugFor } from "./platformConsoleService";
import { backoffMs, ORGANIZATION, organizationForTenant, platformLinkEnabled, platformTenantIdOf, TENANT } from "./platformLinkService";
import { ADMIN_ROLE_KEY, reportOrganizationMembers, userMembershipsChanged } from "./platformMembersService";

/**
 * CRM setting itself up when the Figbloom platform switches it on for a company (ERP PORTAL_CONTRACT.md 11.3, "the
 * set-up contract"): the platform's `platform.module.enabled` event, for module `crm`, delivered to POST
 * /api/platform/events by the platform's event relay (signed like the decision webhook). Behind PLATFORM_EVENTS=on
 * (and the platform link); off by default.
 *
 * 1. The delivery is checked (signature, timestamp, delivery id); a delivery already applied is answered 200 again.
 * 2. Find or create: the CRM organisation set up for this platform company (platform_links, kind "tenant"), or the one
 *    the event names as CRM's own (tenant_local_id); else a new one, named from the company profile, with CRM's
 *    default catalogues (seedOrganizationDefaults, as provisioning does). The seed counts as done only once a marker
 *    written after it is there, so a retry completes a seed that failed part-way (ensureDefaultsSeeded).
 * 3. Admins: everyone in the event's `admins` joins as Management, CRM's organisation admin (the contract: "the owner as
 *    Management"; CRM allows several). They already have Figbloom accounts: each is found by email (POST /users never
 *    changes an existing one) and linked by its sub, and gets a "You've been added" email, never a password to choose.
 *    A CRM user who has the admin's email but no Figbloom account yet is linked only when the platform made that
 *    account just now (linkDecision); otherwise that admin is left out (logged, and listed in the answer's leftOut).
 *    The email is queued in the same transaction as the membership (platform_sync_queue, kind "added_email"), so a
 *    failure before it goes is made up by the retry or `npm run platform:sync` (sendAddedEmails).
 *    Someone who already has a membership in the organisation (any status) keeps it as it is. An admin the platform
 *    names as the company's Owner or Admin (role owner/admin) is marked as made admin by the company level
 *    (admin_from_company), so platform.member.changed with is_admin:false can take it back (platformMemberChangedService.ts).
 * 4. Organisation details from the profile fill only what is empty (display name, phone, address); nothing an
 *    organisation already set is overwritten, and its name and address (slug) in CRM are never changed here. A new
 *    organisation also takes the profile's currency.
 * 5. Link: PUT /tenants/{id}/links/crm. 6. Report the people (platformMembersService.ts, when member reports are on).
 * 7. 2xx only when all of that is saved; any error is a 5xx and the platform tries again. Every step is safe to repeat:
 *    the unique platform company id stops a second organisation; links and member reports are upserts.
 *
 * The `figbloom` slug is never given to a new organisation: CRM V1 sends people there by default (src/app/page.tsx).
 */

type Env = Record<string, string | undefined>;

export const MODULE_ENABLED = "platform.module.enabled";
export const MODULE = "crm";
/** Kept for Figbloom's own organisation (src/app/page.tsx DEFAULT_ORG_SLUG). */
export const RESERVED_SLUGS = new Set(["figbloom"]);

/** Whether the event receiver is on: PLATFORM_EVENTS=on, with the platform link on. */
export function platformEventsEnabled(env: Env = process.env): boolean {
  return platformLinkEnabled(env) && (env.PLATFORM_EVENTS ?? "").trim().toLowerCase() === "on";
}

/** The event can never be applied (a 4xx: the platform stops sending it and raises its alarm). */
export class EventRejectedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
    this.name = "EventRejectedError";
  }
}

export interface ProfileAdmin {
  email: string;
  name: string | null;
  role: string | null;
}

/** The company profile as the platform sends it (figbloom-platform profile.ts profileView). Every field may be null. */
export interface PlatformProfile {
  legal_name?: string | null;
  display_name?: string | null;
  country?: string | null;
  tax_pin?: string | null;
  registration_no?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  region?: string | null;
  postal_code?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  currency?: string | null;
  financial_year_start_month?: number | null;
  logo_url?: string | null;
}

export interface ModuleEnabled {
  eventId: string;
  tenantId: string;
  /** CRM's own id for the company, when the platform already has a link. */
  localId: string | null;
  module: string;
  source: string | null;
  tenant: { name: string | null; slug: string | null };
  admins: ProfileAdmin[];
  profile: PlatformProfile;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The event from the platform's body ({ event: {...}, delivered_at }), checked. Throws EventRejectedError. */
export function parseModuleEnabled(body: unknown): ModuleEnabled {
  const event = (body as { event?: Record<string, unknown> } | null)?.event;
  if (!event || typeof event !== "object") throw new EventRejectedError("Not a platform event.");
  if (event.type !== MODULE_ENABLED) throw new EventRejectedError(`Not ${MODULE_ENABLED}.`);
  const tenantId = str(event.platform_tenant_id);
  if (!tenantId || !UUID.test(tenantId)) throw new EventRejectedError("platform_tenant_id is missing.");
  const data = (event.data ?? {}) as Record<string, unknown>;
  const tenant = (data.tenant ?? {}) as Record<string, unknown>;
  const profile = (data.profile && typeof data.profile === "object" ? data.profile : {}) as PlatformProfile;
  const seen = new Set<string>();
  const admins: ProfileAdmin[] = (Array.isArray(data.admins) ? data.admins : [])
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object" && typeof (a as { email?: unknown }).email === "string")
    .map((a) => ({ email: String(a.email).trim().toLowerCase(), name: str(a.name), role: str(a.role) }))
    .filter((a) => EMAIL.test(a.email) && !seen.has(a.email) && !!seen.add(a.email));
  return {
    eventId: str(event.id) ?? "",
    tenantId,
    localId: str(event.tenant_local_id),
    module: str(data.module) ?? "",
    source: str(data.source),
    tenant: { name: str(tenant.name), slug: str(tenant.slug) },
    admins,
    profile,
  };
}

/** The organisation's name in CRM: the profile's display name, else its legal name, else the company's name. */
export function companyNameOf(e: ModuleEnabled): string | null {
  return str(e.profile.display_name) ?? str(e.profile.legal_name) ?? e.tenant.name;
}

/** The admins in the order they join: the company's owners first, then the others in the platform's order. */
export function adminsInOrder(admins: ProfileAdmin[]): ProfileAdmin[] {
  return [...admins.filter((a) => a.role === "owner"), ...admins.filter((a) => a.role !== "owner")];
}

/** The organisation details the profile gives (only what it has: empty fields give nothing). */
export function profileDetails(p: PlatformProfile): { displayName?: string; phone?: string; address?: string } {
  const out: { displayName?: string; phone?: string; address?: string } = {};
  const display = str(p.display_name);
  if (display) out.displayName = display.slice(0, 200);
  const phone = str(p.contact_phone);
  if (phone) out.phone = phone.slice(0, 50);
  const address = [p.address_line1, p.address_line2, p.city, p.region, p.postal_code].map(str).filter(Boolean).join(", ");
  if (address) out.address = address.slice(0, 500);
  return out;
}

/** The profile's currency when it is a three-letter code (CRM's own rule), upper case. */
export function profileCurrency(p: PlatformProfile): string | null {
  const c = str(p.currency);
  return c && /^[A-Za-z]{3}$/.test(c) ? c.toUpperCase() : null;
}

/** A free address for a new organisation: the platform's slug or the name, then -2, -3 ... Never a reserved one. */
export async function freeSlug(base: string): Promise<string> {
  const root = slugFor(base) || "organisation";
  for (let i = 1; i <= 50; i++) {
    const suffix = i === 1 ? "" : `-${i}`;
    const slug = `${root.slice(0, 63 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!SLUG.test(slug) || RESERVED_SLUGS.has(slug)) continue;
    if (!(await adminDb.organization.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
  return `${root.slice(0, 50).replace(/-+$/g, "")}-${Date.now().toString(36)}`;
}

export interface FigbloomAccount {
  sub: string;
  created: boolean;
}

export interface SetUpDeps {
  client?: Pick<PlatformClient, "linkTenant" | "putMember">;
  /** The person's Figbloom account, found by email (made only if it doesn't exist). */
  findAccount?: (email: string, name: string) => Promise<FigbloomAccount>;
  /** The "You've been added" email (tests). */
  notify?: (to: { email: string; name: string }, organization: { name: string; slug: string }) => Promise<void>;
}

export interface SetUpResult {
  result: "created" | "updated" | "ignored";
  organizationId?: string;
  /** The details filled from the profile this time. */
  filled?: string[];
  /** The admins added this time (their emails). */
  added?: string[];
  /** The event's admins who weren't added, and why (logged too). */
  leftOut?: { email: string; reason: LeftOutReason }[];
}

/** Written once CRM's default catalogues are complete for an organisation the platform made (organization_settings). */
export const DEFAULTS_SEEDED_KEY = "platform.defaults_seeded";

/**
 * Seeds CRM's defaults for an organisation set up from the platform, unless the marker says they are complete. The
 * seed adds only what is missing (seedOrganizationDefaults onlyMissing) and the marker is written after it finishes,
 * so a seed that failed part-way is completed by the next delivery. An organisation CRM registered itself (it has a
 * platform organisation link) was seeded when it was provisioned and is not touched.
 */
export async function ensureDefaultsSeeded(organizationId: string, createdNow: boolean): Promise<boolean> {
  const seeded = () =>
    adminDb.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: DEFAULTS_SEEDED_KEY } }, select: { id: true } });
  if (await seeded()) return false;
  if (!createdNow) {
    const registeredByCrm = await adminDb.platformLink.count({ where: { entityKind: ORGANIZATION, localId: organizationId } });
    if (registeredByCrm) return false;
  }
  // one seed at a time per organisation (two deliveries at once would race on the same rows): a transaction holds an
  // advisory lock for it, and the marker is checked again once the lock is ours
  return adminDb.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`crm-defaults:${organizationId}`}))`;
      if (await tx.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: DEFAULTS_SEEDED_KEY } }, select: { id: true } })) {
        return false;
      }
      await seedOrganizationDefaults(organizationId, { onlyMissing: true });
      await tx.organizationSetting.create({ data: { organizationId, key: DEFAULTS_SEEDED_KEY, value: { at: new Date().toISOString() } } });
      return true;
    },
    { timeout: 60_000, maxWait: 60_000 },
  );
}

/** Queue rows for a "You've been added" email owed to an admin (local_id "<organisationId>:<userId>"). */
export const ADDED_EMAIL = "added_email";
const ADDED_EMAIL_LEASE_MS = 5 * 60_000;

interface AddedEmailPayload {
  email?: unknown;
  name?: unknown;
  newUser?: unknown;
  linkedNow?: unknown;
}

/**
 * Sends the "You've been added" emails still owed (one organisation's, or every due one for `npm run platform:sync`).
 * Each row is leased before it is sent, so two runs never send the same one; it goes once sent. A failed email waits
 * with backoff and is tried again. Someone linked to Figbloom just now is reported in their other organisations too.
 * Never throws for one email.
 */
export async function sendAddedEmails(
  options: { organizationId?: string; notify?: SetUpDeps["notify"] } = {},
): Promise<{ sent: number; failed: number }> {
  const notify = options.notify ?? sendAddedEmail;
  const now = new Date();
  const due = await adminDb.platformSyncQueue.findMany({
    where: {
      entityKind: ADDED_EMAIL,
      nextAttemptAt: { lte: now },
      ...(options.organizationId ? { localId: { startsWith: `${options.organizationId}:` } } : {}),
    },
    orderBy: { nextAttemptAt: "asc" },
    take: 100,
  });
  let sent = 0;
  let failed = 0;
  for (const row of due) {
    const leased = await adminDb.platformSyncQueue.updateMany({
      where: { id: row.id, nextAttemptAt: row.nextAttemptAt },
      data: { nextAttemptAt: new Date(Date.now() + ADDED_EMAIL_LEASE_MS) },
    });
    if (!leased.count) continue;
    const [organizationId, userId] = row.localId.split(":");
    const p = (row.payload ?? {}) as AddedEmailPayload;
    const org = organizationId ? await adminDb.organization.findUnique({ where: { id: organizationId }, select: { name: true, slug: true } }) : null;
    if (!org || typeof p.email !== "string") {
      await adminDb.platformSyncQueue.deleteMany({ where: { id: row.id } });
      continue;
    }
    try {
      await notify({ email: p.email, name: typeof p.name === "string" ? p.name : p.email }, org);
    } catch (err) {
      failed += 1;
      console.error("[platform events] an admin's email failed; it is tried again later:", err instanceof Error ? err.name : "unknown");
      const attempts = row.attempts + 1;
      await adminDb.platformSyncQueue.updateMany({
        where: { id: row.id },
        data: { attempts, nextAttemptAt: new Date(Date.now() + backoffMs(attempts)), lastError: err instanceof Error ? err.name : "unknown" },
      });
      continue;
    }
    await adminDb.platformSyncQueue.deleteMany({ where: { id: row.id } });
    sent += 1;
    // linked just now: the organisations they were already in can be reported too (never throws)
    if (p.linkedNow === true && p.newUser !== true) await userMembershipsChanged(userId);
  }
  return { sent, failed };
}

/** Whether this delivery was applied before (platform_deliveries, shared with the decision webhook). */
export async function deliveryApplied(deliveryId: string): Promise<boolean> {
  return (await adminDb.platformDelivery.count({ where: { deliveryId } })) > 0;
}

export async function recordDelivery(deliveryId: string): Promise<void> {
  try {
    await adminDb.platformDelivery.create({ data: { deliveryId } });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
  }
}

/** The organisation already set up for this platform company, or the CRM id the event names (if free). */
async function existingOrganization(e: ModuleEnabled): Promise<string | null> {
  const byTenant = await organizationForTenant(e.tenantId);
  if (byTenant) return byTenant;
  if (!e.localId) return null;
  const org = await adminDb.organization.findUnique({ where: { id: e.localId }, select: { id: true } });
  if (!org) return null;
  const linked = await platformTenantIdOf(org.id);
  if (linked && linked !== e.tenantId) throw new EventRejectedError("This CRM organisation belongs to another Figbloom company.", 409);
  return org.id;
}

/**
 * A refusal from the platform that sending again can't fix (a 4xx other than 401, 408, 425 and 429) becomes a
 * rejection of the delivery, so the platform stops sending it (and raises its alarm) instead of retrying forever.
 * Anything else is thrown as it is, for a 5xx and a retry.
 */
export async function orRejected<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof PlatformError && err.status >= 400 && err.status < 500 && ![401, 408, 425, 429].includes(err.status)) {
      throw new EventRejectedError(`The platform refused: ${err.status} ${err.code}.`, err.status === 409 ? 409 : 400);
    }
    throw err;
  }
}

/**
 * Keeps the platform company's id for an organisation CRM already had. Refused for good (409) when that platform
 * company is already another CRM organisation's, or this organisation already belongs to another platform company:
 * never a link that doesn't match.
 */
export async function linkTenantHere(organizationId: string, tenantId: string): Promise<void> {
  const mismatch = () => new EventRejectedError("This Figbloom company is already linked to another CRM organisation.", 409);
  const holder = await organizationForTenant(tenantId);
  if (holder && holder !== organizationId) throw mismatch();
  if (holder === organizationId) return;
  try {
    await adminDb.platformLink.create({ data: { entityKind: TENANT, localId: organizationId, platformId: tenantId } });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    // someone else got there first: fine only if what is there now is this very link
    if ((await organizationForTenant(tenantId)) !== organizationId || (await platformTenantIdOf(organizationId)) !== tenantId) throw mismatch();
  }
}

type Tx = Parameters<Parameters<typeof adminDb.$transaction>[0]>[0];

/** Why an admin in the event wasn't added. */
export type LeftOutReason = "email_not_proven" | "email_linked_to_another_account" | "already_in_organisation";

/**
 * How an admin's Figbloom account becomes a CRM user (pure, so it is tested on its own):
 * - "existing": the CRM user already linked to that Figbloom account;
 * - "new": no CRM user has the email, so one is made, linked;
 * - "link": a CRM user has the email but no Figbloom account yet, and is linked to this one, only when the platform
 *   made the account just now (`created: true`). Nobody else can hold a brand-new account. The platform's POST /users
 *   doesn't say whether an existing account's email is verified, and CRM's own Figbloom sign-in never links by an
 *   unverified email, so an existing account is not trusted to take over a CRM user by email;
 * - otherwise the admin is left out, with the reason.
 */
export function linkDecision(
  bySub: { id: string } | null,
  byEmail: { id: string; identitySub: string | null } | null,
  account: FigbloomAccount,
): { kind: "existing" | "link"; userId: string } | { kind: "new" } | { kind: "left_out"; reason: LeftOutReason } {
  if (bySub) return { kind: "existing", userId: bySub.id };
  if (!byEmail) return { kind: "new" };
  if (byEmail.identitySub && byEmail.identitySub !== account.sub) return { kind: "left_out", reason: "email_linked_to_another_account" };
  if (!byEmail.identitySub && !account.created) return { kind: "left_out", reason: "email_not_proven" };
  return { kind: "link", userId: byEmail.id };
}

type AdminUser = { id: string; name: string; newUser: boolean; linkedNow: boolean };

/** The admin's CRM user, in the transaction (linkDecision), or why they are left out. */
async function adminUser(tx: Tx, admin: ProfileAdmin, account: FigbloomAccount): Promise<AdminUser | { leftOut: LeftOutReason }> {
  const bySub = await tx.user.findUnique({ where: { identitySub: account.sub }, select: { id: true, name: true } });
  const byEmail = bySub
    ? null
    : await tx.user.findFirst({ where: { email: { equals: admin.email, mode: "insensitive" } }, select: { id: true, name: true, identitySub: true } });
  const decision = linkDecision(bySub, byEmail, account);
  if (decision.kind === "left_out") return { leftOut: decision.reason };
  if (decision.kind === "existing") return { id: bySub!.id, name: bySub!.name, newUser: false, linkedNow: false };
  if (decision.kind === "link") {
    await tx.user.update({ where: { id: byEmail!.id }, data: { identitySub: account.sub } });
    return { id: byEmail!.id, name: byEmail!.name, newUser: false, linkedNow: true };
  }
  const user = await tx.user.create({
    data: { email: admin.email, name: admin.name ?? admin.email.split("@")[0]!, identitySub: account.sub },
    select: { id: true, name: true },
  });
  return { ...user, newUser: true, linkedNow: true };
}

/** Whether at least one admin can be added (linkDecision wouldn't leave them out). Reads only. */
async function anyUsable(accounts: { admin: ProfileAdmin; account: FigbloomAccount }[]): Promise<boolean> {
  for (const { admin, account } of accounts) {
    const bySub = await adminDb.user.findUnique({ where: { identitySub: account.sub }, select: { id: true } });
    const byEmail = bySub
      ? null
      : await adminDb.user.findFirst({ where: { email: { equals: admin.email, mode: "insensitive" } }, select: { id: true, identitySub: true } });
    if (linkDecision(bySub, byEmail, account).kind !== "left_out") return true;
  }
  return false;
}

/** "You've been added to <organisation> in Figbloom CRM": a link to sign in, never a password to choose. */
export async function sendAddedEmail(to: { email: string; name: string }, organization: { name: string; slug: string }): Promise<void> {
  const base = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  const link = `${base}/o/${organization.slug}`;
  const safe = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  await deliverOrLog("figbloom-crm-added", {
    to: to.email,
    subject: `You've been added to ${organization.name} in Figbloom CRM`,
    text:
      `Hello ${to.name},\n\nYou've been added to ${organization.name} in Figbloom CRM as an admin.\n\n` +
      `Sign in with your Figbloom account:\n\n${link}\n`,
    html:
      `<p>Hello ${safe(to.name)},</p><p>You've been added to ${safe(organization.name)} in Figbloom CRM as an admin.</p>` +
      `<p><a href="${link}">Sign in with your Figbloom account</a></p>`,
  });
}

/**
 * Applies one platform.module.enabled delivery (the steps above). Throws EventRejectedError for an event that can never
 * apply, anything else for a failure worth retrying.
 */
export async function setUpFromPlatform(deliveryId: string, e: ModuleEnabled, deps: SetUpDeps = {}): Promise<SetUpResult> {
  if (e.module !== MODULE) {
    await recordDelivery(deliveryId);
    return { result: "ignored" };
  }
  const client = deps.client ?? platformClient();
  const findAccount =
    deps.findAccount ??
    (async (email: string, name: string) => {
      const { user_sub, created } = await platformClient().createUser({ email, name });
      return { sub: user_sub, created };
    });
  const notify = deps.notify ?? sendAddedEmail;
  const name = companyNameOf(e);
  if (!name) throw new EventRejectedError("The company has no name.");

  let organizationId = await existingOrganization(e);
  let created = !organizationId;
  const admins = adminsInOrder(e.admins);
  if (created && !admins.length) throw new EventRejectedError("No admin to add: a new organisation needs one.");

  // everyone's Figbloom account first (found by email; made only if it doesn't exist), so a failure leaves nothing
  // half-made here and the platform retries
  const accounts: { admin: ProfileAdmin; account: FigbloomAccount }[] = [];
  for (const admin of admins) accounts.push({ admin, account: await orRejected(() => findAccount(admin.email, admin.name ?? admin.email)) });
  // a new organisation must get at least one Management member: refused before anything is made when no admin can be
  // added (each one's email belongs to a CRM user linked to another Figbloom account, or not proven: linkDecision)
  if (created && !(await anyUsable(accounts))) {
    throw new EventRejectedError("No admin in the event can be added to CRM safely, so no organisation was made.", 409);
  }

  const details = profileDetails(e.profile);
  if (!organizationId) {
    const slug = await freeSlug(e.tenant.slug ?? name);
    const currency = profileCurrency(e.profile);
    try {
      organizationId = await adminDb.$transaction(async (tx) => {
        const org = await tx.organization.create({ data: { name: name.slice(0, 200), slug, ...details, ...(currency ? { defaultCurrency: currency } : {}) } });
        // the unique index on the platform company's id: a second delivery at the same moment fails here and rolls back
        await tx.platformLink.create({ data: { entityKind: TENANT, localId: org.id, platformId: e.tenantId } });
        return org.id;
      });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      // made by another delivery meanwhile (or the address was taken just now): carry on with what is there now, which
      // this delivery didn't create; a taken address with no organisation for this company is retried by the platform
      organizationId = await organizationForTenant(e.tenantId);
      if (!organizationId) throw err;
      created = false;
    }
  } else {
    await linkTenantHere(organizationId, e.tenantId);
  }
  const orgId = organizationId;

  // CRM's default catalogues (lead sources, stages, lost reasons, services ...) for an organisation the platform made:
  // complete only once the marker written after the whole seed is there, so a retry after a failure part-way adds
  // what is missing (and leaves every existing row as it is). An organisation CRM registered itself was seeded when it
  // was provisioned and is left alone.
  await ensureDefaultsSeeded(orgId, created);

  // the admins, as Management; someone already in the organisation keeps what they have
  const role = await adminDb.role.findUniqueOrThrow({ where: { key: ADMIN_ROLE_KEY }, select: { id: true } });
  const added: { userId: string; email: string; name: string; newUser: boolean; linkedNow: boolean }[] = [];
  const leftOut: { email: string; reason: LeftOutReason }[] = [];
  for (const { admin, account } of accounts) {
    const join = () => adminDb.$transaction(async (tx) => {
      const user = await adminUser(tx, admin, account);
      if ("leftOut" in user) return user;
      const member = await tx.membership.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId: user.id } }, select: { id: true } });
      if (member) return { leftOut: "already_in_organisation" as const };
      await tx.membership.create({
        data: {
          organizationId: orgId,
          userId: user.id,
          roleId: role.id,
          status: "ACTIVE",
          joinedAt: new Date(),
          adminFromCompany: admin.role === "owner" || admin.role === "admin",
        },
      });
      // the "You've been added" email, owed from the moment they are in (same transaction): sent below, and by a
      // retry or `npm run platform:sync` if anything fails before it goes
      await tx.platformSyncQueue.create({
        data: {
          entityKind: ADDED_EMAIL,
          localId: `${orgId}:${user.id}`,
          payload: { email: admin.email, name: user.name, newUser: user.newUser, linkedNow: user.linkedNow },
        },
      });
      return user;
    });
    // the same person added by another delivery at the same moment: once more, now finding what it made
    const joined = await join().catch((err) => {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return join();
      throw err;
    });
    if ("leftOut" in joined) {
      leftOut.push({ email: admin.email, reason: joined.leftOut });
      if (joined.leftOut !== "already_in_organisation") {
        console.error(`[platform events] one of the event's admins was left out: ${joined.leftOut}`);
      }
    } else {
      added.push({ userId: joined.id, email: admin.email, name: joined.name, newUser: joined.newUser, linkedNow: joined.linkedNow });
    }
  }

  // details from the profile: only those the organisation hasn't set (missing, or only spaces). Each fill is
  // conditional on the value read, so a value someone set meanwhile is kept and not claimed as filled.
  const filled: string[] = [];
  if (!created) {
    const current = await adminDb.organization.findUniqueOrThrow({ where: { id: orgId }, select: { displayName: true, phone: true, address: true } });
    for (const [field, value] of Object.entries(details) as [keyof typeof details, string][]) {
      const before = current[field];
      if (before !== null && before.trim()) continue;
      const wrote = await adminDb.organization.updateMany({ where: { id: orgId, [field]: before }, data: { [field]: value } });
      if (wrote.count) filled.push(field);
    }
  } else {
    filled.push(...Object.keys(details));
  }

  const org = await adminDb.organization.findUniqueOrThrow({ where: { id: orgId }, select: { name: true, slug: true } });
  // the emails owed in this organisation: this delivery's, and any an earlier delivery couldn't finish
  await sendAddedEmails({ organizationId: orgId, notify });

  await recordAuditEvent({
    organizationId: orgId,
    action: created ? "organization.set_up_from_figbloom" : "organization.updated_from_figbloom",
    entityType: "Organization",
    entityId: orgId,
    metadata: { via: "figbloom-platform", source: e.source, eventId: e.eventId, deliveryId, filled, added: added.map((a) => a.email), leftOut },
  });

  // tell the platform which CRM organisation this is (an upsert there)
  await orRejected(() => client.linkTenant(e.tenantId, { local_tenant_id: orgId, local_slug: org.slug }));

  // who is in it, for the portal (when member reports are on); failures stay queued for platform:sync
  await reportOrganizationMembers(orgId, client);

  await recordDelivery(deliveryId);
  return { result: created ? "created" : "updated", organizationId: orgId, filled, added: added.map((a) => a.email), leftOut };
}
