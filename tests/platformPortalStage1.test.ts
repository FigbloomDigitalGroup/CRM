import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The ERP portal, stage 1 (ERP PORTAL_CONTRACT.md 4.2, 5 and 11.3), CRM's side: who is in each organisation is reported
 * to the platform (an outbox with retries, and a backfill); the platform's company id is kept; `platform.module.enabled`
 * sets an organisation up from the company profile. The platform is stubbed; CRM runs against the real test database.
 */

const platform = vi.hoisted(() => ({
  putOrganization: vi.fn(),
  putTenant: vi.fn(),
  putMember: vi.fn(),
  linkTenant: vi.fn(),
  createUser: vi.fn(),
  putDecisionWebhook: vi.fn(),
  putEventWebhook: vi.fn(),
}));
vi.mock("../src/auth/figbloom/platformClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/figbloom/platformClient")>()),
  platformClient: () => platform,
}));

import { PlatformError } from "../src/auth/figbloom/platformClient";
import { adminDb } from "../src/db/adminClient";
import { isCsrfProtectedRequest } from "../src/lib/csrf";
import * as membershipService from "../src/services/membershipService";
import { organizationSlugForFigbloomCompany } from "../src/services/figbloomCompanyService";
import {
  ADDED_EMAIL,
  adminsInOrder,
  DEFAULTS_SEEDED_KEY,
  ensureDefaultsSeeded,
  linkDecision,
  companyNameOf,
  EventRejectedError,
  freeSlug,
  orRejected,
  parseModuleEnabled,
  platformEventsEnabled,
  profileCurrency,
  profileDetails,
  setUpFromPlatform,
  type ModuleEnabled,
} from "../src/services/platformEventsService";
import {
  applyPlatformDecision,
  isLinkedToPlatform,
  organizationChanged,
  organizationForTenant,
  planOrganizationBackfill,
  platformTenantIdOf,
  queueOrganization,
  runPlatformSync,
  syncOrganization,
  TENANT,
} from "../src/services/platformLinkService";
import {
  applyMembersBackfill,
  memberChanged,
  memberKey,
  memberReport,
  parseMemberKey,
  planMembersBackfill,
  platformMembersEnabled,
  queueMember,
  runMemberSync,
  userMembershipsChanged,
} from "../src/services/platformMembersService";
import * as authService from "../src/services/authService";
import { signInWithFigbloom } from "../src/services/figbloomSignInService";
import { createTestContext, createTestMembership, createTestOrganization, createTestUser } from "./helpers/fixtures";

const ENV = {
  PLATFORM_LINK_ENABLED: "true",
  PLATFORM_MEMBERS: "on",
  PLATFORM_EVENTS: "on",
  PLATFORM_WEBHOOK_SECRET: "webhook-secret-for-tests",
  APP_BASE_URL: "https://crm.example.test",
};

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  for (const f of Object.values(platform)) f.mockReset();
  platform.putMember.mockResolvedValue({ matched: true, changed: true });
  platform.putTenant.mockImplementation(async () => ({ tenant_id: randomUUID() }));
  platform.putOrganization.mockImplementation(async () => ({ organization_id: randomUUID(), status: "active", status_reason: null }));
  platform.linkTenant.mockResolvedValue({});
  // one Figbloom account per email, as the platform has
  const subs = new Map<string, string>();
  platform.createUser.mockImplementation(async ({ email }: { email: string }) => {
    if (!subs.has(email)) subs.set(email, randomUUID());
    return { user_sub: subs.get(email), created: false };
  });
});

const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 8000, interval: 50 });
afterEach(() => vi.unstubAllEnvs());

const memberRows = (orgId: string) => adminDb.platformSyncQueue.findMany({ where: { entityKind: "member", localId: { startsWith: `${orgId}:` } } });

/** An organisation linked to the platform (organisation and company ids kept), as a registered one is. */
async function linkedOrganization(name = "Linked") {
  const org = await createTestOrganization(name);
  const tenantId = randomUUID();
  await adminDb.platformLink.createMany({
    data: [
      { entityKind: "organization", localId: org.id, platformId: randomUUID() },
      { entityKind: TENANT, localId: org.id, platformId: tenantId },
    ],
  });
  return { org, tenantId };
}

async function linkSub(userId: string) {
  const sub = randomUUID();
  await adminDb.user.update({ where: { id: userId }, data: { identitySub: sub } });
  return sub;
}

describe("the switches", () => {
  it("member reports and events need their own switch and the platform link", () => {
    expect(platformMembersEnabled({ PLATFORM_MEMBERS: "on" })).toBe(false);
    expect(platformMembersEnabled({ PLATFORM_MEMBERS: " ON ", PLATFORM_LINK_ENABLED: "true" })).toBe(true);
    expect(platformMembersEnabled({ PLATFORM_LINK_ENABLED: "true" })).toBe(false);
    expect(platformEventsEnabled({ PLATFORM_EVENTS: "on" })).toBe(false);
    expect(platformEventsEnabled({ PLATFORM_EVENTS: "on", PLATFORM_LINK_ENABLED: "true" })).toBe(true);
  });

  it("with PLATFORM_MEMBERS off nothing is queued or sent, and the CRM action still works", async () => {
    vi.stubEnv("PLATFORM_MEMBERS", "off");
    const { org } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const { user, membership } = await createTestMembership(org.id, "SALES");
    await linkSub(user.id);
    await membershipService.changeMemberRole(ctx, membership.id, "DELIVERY");
    expect(await memberRows(org.id)).toHaveLength(0);
    expect(platform.putMember).not.toHaveBeenCalled();
  });
});

describe("what is reported", () => {
  it("active only with an ACTIVE membership and account; admin means CRM-granted Management; no sub, nothing", () => {
    const user = { identitySub: "s", status: "ACTIVE" };
    expect(memberReport({ user, membership: { status: "ACTIVE", roleKey: "MANAGEMENT" } })).toEqual({ sub: "s", status: "active", is_admin: true });
    expect(memberReport({ user, membership: { status: "ACTIVE", roleKey: "MANAGEMENT", adminFromCompany: false } })).toEqual({
      sub: "s",
      status: "active",
      is_admin: true,
    });
    expect(memberReport({ user, membership: { status: "ACTIVE", roleKey: "MANAGEMENT", adminFromCompany: true } })).toEqual({
      sub: "s",
      status: "active",
      is_admin: false,
    });
    expect(memberReport({ user, membership: { status: "ACTIVE", roleKey: "SALES" } })).toEqual({ sub: "s", status: "active", is_admin: false });
    for (const status of ["PENDING", "INACTIVE", "REMOVED"]) {
      expect(memberReport({ user, membership: { status, roleKey: "MANAGEMENT" } })).toEqual({ sub: "s", status: "removed", is_admin: false });
    }
    expect(memberReport({ user: { identitySub: "s", status: "INACTIVE" }, membership: { status: "ACTIVE", roleKey: "SALES" } })?.status).toBe("removed");
    expect(memberReport({ user: { identitySub: null, status: "ACTIVE" }, membership: { status: "ACTIVE", roleKey: "SALES" } })).toBeNull();
    expect(memberReport({ user: null, membership: null }, "gone")).toEqual({ sub: "gone", status: "removed", is_admin: false });
  });

  it("the queue key is <organisation>:<user>", () => {
    expect(parseMemberKey(memberKey("o", "u"))).toEqual({ organizationId: "o", userId: "u" });
    for (const bad of ["", "o", ":u", "o:", "a:b:c"]) expect(parseMemberKey(bad)).toBeNull();
  });
});

describe("reporting members as they change", () => {
  it("role change, deactivate, reactivate and remove each send the person's state now", async () => {
    const { org } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const { user, membership } = await createTestMembership(org.id, "SALES");
    const sub = await linkSub(user.id);
    const sent = () => platform.putMember.mock.lastCall;

    await membershipService.changeMemberRole(ctx, membership.id, "MANAGEMENT");
    await eventually(() => expect(sent()).toEqual([org.id, { sub, status: "active", is_admin: true }]));
    await membershipService.changeMemberRole(ctx, membership.id, "SALES");
    await eventually(() => expect(sent()).toEqual([org.id, { sub, status: "active", is_admin: false }]));
    await membershipService.deactivateMember(ctx, membership.id);
    await eventually(() => expect(sent()).toEqual([org.id, { sub, status: "removed", is_admin: false }]));
    await membershipService.reactivateMember(ctx, membership.id);
    await eventually(() => expect(sent()).toEqual([org.id, { sub, status: "active", is_admin: false }]));
    await membershipService.removeMember(ctx, membership.id);
    await eventually(() => expect(sent()).toEqual([org.id, { sub, status: "removed", is_admin: false }]));
    await eventually(async () => expect(await memberRows(org.id)).toHaveLength(0));
  });

  it("an invitation reports the person as not (yet) in the organisation", async () => {
    const { org } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const { user } = await createTestMembership(org.id, "SALES");
    const sub = await linkSub(user.id);
    await adminDb.membership.updateMany({ where: { userId: user.id }, data: { status: "INACTIVE", joinedAt: null } });
    await membershipService.inviteMember(ctx, { email: user.email, name: user.name, roleKey: "SALES" }, (t) => `https://x/${t}`);
    await eventually(() => expect(platform.putMember).toHaveBeenLastCalledWith(org.id, { sub, status: "removed", is_admin: false }));
  });

  it("a failure never breaks the CRM action: the report waits with backoff and platform:sync sends it later", async () => {
    const { org } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const { user, membership } = await createTestMembership(org.id, "SALES");
    const sub = await linkSub(user.id);
    platform.putMember.mockRejectedValueOnce(new PlatformError("down", 0, "unreachable"));

    await expect(membershipService.changeMemberRole(ctx, membership.id, "DELIVERY")).resolves.toBeTruthy();
    await eventually(async () => {
      const [row] = await memberRows(org.id);
      expect(row?.attempts).toBe(1);
      expect(row!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    });
    // due again: the sync run sends it with the state as it is now
    await adminDb.platformSyncQueue.updateMany({ where: { localId: memberKey(org.id, user.id) }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    const r = await runPlatformSync(platform);
    expect(r.failed).toBe(0);
    expect(platform.putMember).toHaveBeenLastCalledWith(org.id, { sub, status: "active", is_admin: false });
    expect(await memberRows(org.id)).toHaveLength(0);
  });

  it("a 404 from the platform drops the report for good; an unlinked organisation or no sub sends nothing", async () => {
    const { org } = await linkedOrganization();
    const { user } = await createTestMembership(org.id, "SALES");
    await linkSub(user.id);
    platform.putMember.mockRejectedValueOnce(new PlatformError("no", 404, "user_not_found"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await memberChanged(org.id, user.id, { wait: true });
    expect(await memberRows(org.id)).toHaveLength(0);
    error.mockRestore();

    const unlinked = await createTestOrganization("Unlinked");
    const other = await createTestMembership(unlinked.id, "SALES");
    await linkSub(other.user.id);
    const noSub = await createTestMembership(org.id, "SALES");
    platform.putMember.mockClear();
    await memberChanged(unlinked.id, other.user.id, { wait: true });
    await memberChanged(org.id, noSub.user.id, { wait: true });
    expect(platform.putMember).not.toHaveBeenCalled();
    expect(await memberRows(unlinked.id)).toHaveLength(0);
    expect(await memberRows(org.id)).toHaveLength(0);
  });

  it("a change while a send is on its way sends again with the newer state, never beside it", async () => {
    const { org } = await linkedOrganization();
    const { user, membership } = await createTestMembership(org.id, "SALES");
    const sub = await linkSub(user.id);
    const role = await adminDb.role.findUniqueOrThrow({ where: { key: "MANAGEMENT" } });
    let calls = 0;
    platform.putMember.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        // a newer change arrives during the first send
        await adminDb.membership.update({ where: { id: membership.id }, data: { roleId: role.id } });
        await queueMember(org.id, user.id);
        // and its own send finds the row leased, so it doesn't run beside this one
        await memberChanged(org.id, user.id, { wait: true });
      }
      return { matched: true };
    });
    await memberChanged(org.id, user.id, { wait: true });
    expect(platform.putMember).toHaveBeenCalledTimes(2);
    expect(platform.putMember).toHaveBeenLastCalledWith(org.id, { sub, status: "active", is_admin: true });
    expect(await memberRows(org.id)).toHaveLength(0);
  });

  it("linking a Figbloom account reports the person in every organisation they are in", async () => {
    const a = await linkedOrganization("A");
    const b = await linkedOrganization("B");
    const { user } = await createTestMembership(a.org.id, "SALES");
    const role = await adminDb.role.findUniqueOrThrow({ where: { key: "MANAGEMENT" } });
    await adminDb.membership.create({ data: { organizationId: b.org.id, userId: user.id, roleId: role.id, joinedAt: new Date() } });
    const sub = await linkSub(user.id);
    await userMembershipsChanged(user.id, { wait: true });
    expect(platform.putMember).toHaveBeenCalledWith(a.org.id, { sub, status: "active", is_admin: false });
    expect(platform.putMember).toHaveBeenCalledWith(b.org.id, { sub, status: "active", is_admin: true });
  });

  it("accepting an invitation, and a first Figbloom sign-in that links an account, report the person", async () => {
    const { org } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const invited = await createTestUser("invited");
    const sub = await linkSub(invited.id);
    let token = "";
    await membershipService.inviteMember(ctx, { email: invited.email, name: invited.name, roleKey: "SALES" }, (t) => ((token = t), `https://x/${t}`));
    platform.putMember.mockClear();
    await authService.acceptMembershipInvite(token, "a-long-enough-password-1!");
    await eventually(() => expect(platform.putMember).toHaveBeenLastCalledWith(org.id, { sub, status: "active", is_admin: false }));

    const { user } = await createTestMembership(org.id, "DELIVERY");
    const newSub = randomUUID();
    platform.putMember.mockClear();
    await signInWithFigbloom({ sub: newSub, email: user.email, emailVerified: true, name: null }, { userAgent: "vitest", ipAddress: "127.0.0.1", place: null });
    await eventually(() => expect(platform.putMember).toHaveBeenCalledWith(org.id, { sub: newSub, status: "active", is_admin: false }));
  });

  it("a change while the organisation is being linked waits for the link instead of being dropped (review 4)", async () => {
    const org = await createTestOrganization("BeingLinked");
    const { user } = await createTestMembership(org.id, "SALES");
    const sub = await linkSub(user.id);
    await queueOrganization(org.id); // its registration is on the way
    await memberChanged(org.id, user.id, { wait: true });
    expect(platform.putMember).not.toHaveBeenCalled();
    const [row] = await memberRows(org.id);
    expect(row).toMatchObject({ attempts: 0, lastError: "the organisation is being linked to the platform" });

    // the link lands; the row is retried and sent
    await adminDb.platformLink.create({ data: { entityKind: "organization", localId: org.id, platformId: randomUUID() } });
    await adminDb.platformSyncQueue.deleteMany({ where: { entityKind: "organization", localId: org.id } });
    await adminDb.platformSyncQueue.updateMany({ where: { id: row!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    expect((await runMemberSync(platform)).sent).toBeGreaterThanOrEqual(1);
    expect(platform.putMember).toHaveBeenCalledWith(org.id, { sub, status: "active", is_admin: false });
    expect(await memberRows(org.id)).toHaveLength(0);
  });

  it("claims with this process's clock: a row due later isn't taken, and two runs at once send a due row once (review 3)", async () => {
    const { org } = await linkedOrganization();
    const a = await createTestMembership(org.id, "SALES");
    const b = await createTestMembership(org.id, "SALES");
    await linkSub(a.user.id);
    await linkSub(b.user.id);
    await queueMember(org.id, a.user.id);
    await queueMember(org.id, b.user.id);
    await adminDb.platformSyncQueue.updateMany({ where: { localId: memberKey(org.id, a.user.id) }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await adminDb.platformSyncQueue.updateMany({ where: { localId: memberKey(org.id, b.user.id) }, data: { nextAttemptAt: new Date(Date.now() + 10 * 60_000) } });
    await Promise.all([runMemberSync(platform), runMemberSync(platform), runMemberSync(platform)]);
    expect(platform.putMember.mock.calls.filter(([id]) => id === org.id)).toHaveLength(1);
    expect((await memberRows(org.id)).map((r) => r.localId)).toEqual([memberKey(org.id, b.user.id)]);
  });

  it("runMemberSync does nothing while member reports are off", async () => {
    vi.stubEnv("PLATFORM_MEMBERS", "off");
    expect(await runMemberSync(platform)).toEqual({ sent: 0, failed: 0 });
  });
});

describe("the platform's company id", () => {
  it("registering keeps the company id, queues the organisation's people once, and the partial unique index exists", async () => {
    const org = await createTestOrganization("Register");
    const { user } = await createTestMembership(org.id, "MANAGEMENT");
    const sub = await linkSub(user.id);
    const tenantId = randomUUID();
    platform.putTenant.mockResolvedValue({ tenant_id: tenantId });

    await organizationChanged(org.id, platform);
    expect(await platformTenantIdOf(org.id)).toBe(tenantId);
    expect(await organizationForTenant(tenantId)).toBe(org.id);
    expect(await isLinkedToPlatform(org.id)).toBe(true);
    expect((await memberRows(org.id)).map((r) => r.localId)).toEqual([memberKey(org.id, user.id)]);
    await runPlatformSync(platform);
    expect(platform.putMember).toHaveBeenCalledWith(org.id, { sub, status: "active", is_admin: true });

    // a rename doesn't queue them again
    await organizationChanged(org.id, platform);
    expect(await memberRows(org.id)).toHaveLength(0);

    const [index] = await adminDb.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'platform_links_tenant_platform_id_key'`;
    expect(index?.indexdef).toMatch(/UNIQUE INDEX .* WHERE \(entity_kind = 'tenant'::text\)/);
    await expect(adminDb.platformLink.create({ data: { entityKind: TENANT, localId: randomUUID(), platformId: tenantId } })).rejects.toThrow();
  });

  it("an organisation the platform made is never registered as a CRM organisation", async () => {
    const org = await createTestOrganization("Made");
    const tenantId = randomUUID();
    await adminDb.platformLink.create({ data: { entityKind: TENANT, localId: org.id, platformId: tenantId } });
    // nothing sent: null, not an id (review 7)
    expect(await syncOrganization(org.id, platform, async () => undefined)).toBeNull();
    expect(platform.putOrganization).not.toHaveBeenCalled();
  });

  it("the organisation backfill counts organisations the platform made as linked, never to register again (review 8)", async () => {
    const made = await createTestOrganization("MadeByPlatform");
    await adminDb.platformLink.create({ data: { entityKind: TENANT, localId: made.id, platformId: randomUUID() } });
    const { org: registered } = await linkedOrganization("Registered");
    const fresh = await createTestOrganization("Fresh");
    const plan = await planOrganizationBackfill();
    const state = (id: string) => plan.find((o) => o.id === id)?.state;
    expect([state(made.id), state(registered.id), state(fresh.id)]).toEqual(["platform", "linked", "new"]);
  });

  it("a decision that links an organisation for the first time queues its people", async () => {
    const org = await createTestOrganization("Decided");
    const { user } = await createTestMembership(org.id, "SALES");
    await linkSub(user.id);
    await applyPlatformDecision(randomUUID(), { organization: { id: randomUUID(), local_id: org.id, status: "suspended", status_reason: "unpaid" } });
    expect(await memberRows(org.id)).toHaveLength(1);
  });

  it("?figbloom_company= opens the organisation only for its active members", async () => {
    const { org, tenantId } = await linkedOrganization();
    const { user } = await createTestMembership(org.id, "SALES");
    const stranger = await createTestMembership((await createTestOrganization("Else")).id, "SALES");
    expect(await organizationSlugForFigbloomCompany(user.id, tenantId)).toBe(org.slug);
    expect(await organizationSlugForFigbloomCompany(stranger.user.id, tenantId)).toBeNull();
    expect(await organizationSlugForFigbloomCompany(user.id, randomUUID())).toBeNull();
    expect(await organizationSlugForFigbloomCompany(user.id, "not-a-uuid")).toBeNull();
  });
});

describe("the members backfill", () => {
  it("plans every organisation (dry run reads only), then sends linked ones and counts the rest", async () => {
    const { org } = await linkedOrganization("Backfill");
    const admin = await createTestMembership(org.id, "MANAGEMENT");
    const adminSub = await linkSub(admin.user.id);
    await createTestMembership(org.id, "SALES"); // not on Figbloom yet
    const unlinked = await createTestOrganization("NotLinked");

    const plan = await planMembersBackfill([org.id, unlinked.id]);
    expect(platform.putMember).not.toHaveBeenCalled();
    const p = plan.find((o) => o.id === org.id)!;
    expect(p).toMatchObject({ linked: true, tenantKnown: true });
    expect(p.members.map((m) => m.report)).toEqual([{ sub: adminSub, status: "active", is_admin: true }, null]);
    expect(plan.find((o) => o.id === unlinked.id)).toMatchObject({ linked: false, tenantKnown: false });

    const lines: string[] = [];
    platform.putMember.mockResolvedValueOnce({ matched: true, changed: false });
    const result = await applyMembersBackfill(plan, platform, (l) => lines.push(l));
    expect(result).toEqual({ sent: 1, failed: 0, notOnFigbloom: 1, unlinkedOrganizations: 1 });
    expect(lines[0]).toMatch(/^sent .* active admin \(unchanged\)$/);

    platform.putMember.mockRejectedValueOnce(new PlatformError("x", 500, "platform_error"));
    const again = await applyMembersBackfill(plan, platform, (l) => lines.push(l));
    expect(again.failed).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED .* 500 platform_error$/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const event = (over: Partial<{ tenantId: string; localId: string | null; module: string; admins: unknown[]; profile: Record<string, unknown>; slug: string }> = {}) => ({
  event: {
    type: "platform.module.enabled",
    id: randomUUID(),
    platform_tenant_id: over.tenantId ?? randomUUID(),
    tenant_local_id: over.localId ?? null,
    data: {
      module: over.module ?? "crm",
      source: "console",
      tenant: { name: "Kiruti Farms Ltd", slug: over.slug ?? `kiruti-${randomUUID().slice(0, 6)}` },
      admins: over.admins ?? [{ email: `owner.${randomUUID().slice(0, 6)}@example.test`, name: "Owner", role: "owner" }],
      profile: over.profile ?? {
        legal_name: "Kiruti Farms Limited",
        display_name: "Kiruti Farms",
        contact_phone: "+254700000000",
        address_line1: "1 Farm Road",
        city: "Nakuru",
        currency: "usd",
      },
    },
  },
});
const parsed = (over: Parameters<typeof event>[0] = {}): ModuleEnabled => parseModuleEnabled(event(over));
const notify = vi.fn(async () => undefined);
const deps = () => ({ client: platform, notify });

describe("platform.module.enabled: reading the event", () => {
  it("checks the event and keeps only good admins, once each", () => {
    expect(() => parseModuleEnabled({})).toThrow(EventRejectedError);
    expect(() => parseModuleEnabled({ event: { type: "x" } })).toThrow(/Not platform.module.enabled/);
    expect(() => parseModuleEnabled({ event: { type: "platform.module.enabled", platform_tenant_id: "nope" } })).toThrow(/platform_tenant_id/);
    const e = parsed({ admins: [{ email: " A@Example.test ", name: "A", role: "admin" }, { email: "a@example.test" }, { email: "bad" }, null, { email: "o@example.test", role: "owner" }] });
    expect(e.admins.map((a) => a.email)).toEqual(["a@example.test", "o@example.test"]);
    expect(adminsInOrder(e.admins).map((a) => a.email)).toEqual(["o@example.test", "a@example.test"]);
    expect(companyNameOf(e)).toBe("Kiruti Farms");
    expect(companyNameOf({ ...e, profile: {} })).toBe("Kiruti Farms Ltd");
  });

  it("takes from the profile only what it has", () => {
    expect(profileDetails({ display_name: " D ", contact_phone: "", address_line1: "1 Road", city: "Nairobi", postal_code: null })).toEqual({
      displayName: "D",
      address: "1 Road, Nairobi",
    });
    expect(profileDetails({})).toEqual({});
    expect(profileCurrency({ currency: "kes" })).toBe("KES");
    expect(profileCurrency({ currency: "shillings" })).toBeNull();
  });

  it("never gives a new organisation the reserved figbloom address", async () => {
    const figbloomTaken = await adminDb.organization.findUnique({ where: { slug: "figbloom" } });
    const slug = await freeSlug("Figbloom");
    expect(slug).not.toBe("figbloom");
    expect(slug).toMatch(/^figbloom-\d+$/);
    expect(figbloomTaken === null || slug !== figbloomTaken.slug).toBe(true);
  });

  it("a lasting platform refusal rejects the delivery; a passing one is retried", async () => {
    await expect(orRejected(async () => Promise.reject(new PlatformError("bad", 400, "bad_request")))).rejects.toBeInstanceOf(EventRejectedError);
    await expect(orRejected(async () => Promise.reject(new PlatformError("slow", 429, "rate")))).rejects.toBeInstanceOf(PlatformError);
    await expect(orRejected(async () => Promise.reject(new PlatformError("down", 0, "unreachable")))).rejects.toBeInstanceOf(PlatformError);
  });
});

describe("platform.module.enabled: setting the organisation up", () => {
  it("creates the organisation from the profile, adds the admins as Management, links back and reports them", async () => {
    const tenantId = randomUUID();
    const owner = `owner.${randomUUID().slice(0, 6)}@example.test`;
    const other = `other.${randomUUID().slice(0, 6)}@example.test`;
    const ownerSub = randomUUID();
    platform.createUser.mockImplementation(async ({ email }: { email: string }) => ({ user_sub: email === owner ? ownerSub : randomUUID(), created: false }));
    notify.mockClear();

    const r = await setUpFromPlatform(randomUUID(), parsed({ tenantId, admins: [{ email: other, name: "Other", role: "admin" }, { email: owner, name: "Owner", role: "owner" }] }), deps());
    expect(r.result).toBe("created");
    const org = await adminDb.organization.findUniqueOrThrow({ where: { id: r.organizationId! } });
    expect(org).toMatchObject({ name: "Kiruti Farms", displayName: "Kiruti Farms", phone: "+254700000000", address: "1 Farm Road, Nakuru", defaultCurrency: "USD" });
    expect(await organizationForTenant(tenantId)).toBe(org.id);
    expect(await adminDb.leadSource.count({ where: { organizationId: org.id } })).toBeGreaterThan(0);

    const members = await adminDb.membership.findMany({ where: { organizationId: org.id }, include: { user: true, role: true } });
    expect(members.map((m) => [m.user.email, m.role.key, m.status]).sort()).toEqual([
      [other, "MANAGEMENT", "ACTIVE"],
      [owner, "MANAGEMENT", "ACTIVE"],
    ].sort());
    expect(members.find((m) => m.user.email === owner)!.user.identitySub).toBe(ownerSub);
    expect(r.added).toEqual([owner, other]); // the owner first
    expect(notify).toHaveBeenCalledTimes(2);
    expect(platform.linkTenant).toHaveBeenCalledWith(tenantId, { local_tenant_id: org.id, local_slug: org.slug });
    // Switch-on Owner/Admin gets Management from the company level (adminFromCompany: true), so CRM reports is_admin: false.
    expect(platform.putMember).toHaveBeenCalledWith(org.id, { sub: ownerSub, status: "active", is_admin: false });
    const audit = await adminDb.auditEvent.findFirst({ where: { organizationId: org.id, action: "organization.set_up_from_figbloom" } });
    expect(audit?.metadata).toMatchObject({ via: "figbloom-platform", source: "console" });
  });

  it("a second delivery for the same company makes no second organisation and emails nobody again", async () => {
    const tenantId = randomUUID();
    const e = parsed({ tenantId });
    const first = await setUpFromPlatform(randomUUID(), e, deps());
    notify.mockClear();
    const second = await setUpFromPlatform(randomUUID(), e, deps());
    expect(second).toMatchObject({ result: "updated", organizationId: first.organizationId, added: [] });
    expect(notify).not.toHaveBeenCalled();
    expect(await adminDb.platformLink.count({ where: { entityKind: TENANT, platformId: tenantId } })).toBe(1);
  });

  it("two deliveries at the same moment still make one organisation", async () => {
    const tenantId = randomUUID();
    const results = await Promise.all([setUpFromPlatform(randomUUID(), parsed({ tenantId }), deps()), setUpFromPlatform(randomUUID(), parsed({ tenantId }), deps())]);
    expect(new Set(results.map((r) => r.organizationId)).size).toBe(1);
    expect(results.filter((r) => r.result === "created")).toHaveLength(1);
  });

  it("an organisation CRM already has fills only empty details, keeps people's roles and its own catalogues", async () => {
    const org = await createTestOrganization("Existing");
    await adminDb.organization.update({ where: { id: org.id }, data: { phone: "+254711111111", address: "  ", displayName: null } });
    const stage = await adminDb.pipelineStage.findFirstOrThrow({ where: { organizationId: org.id } });
    await adminDb.pipelineStage.update({ where: { id: stage.id }, data: { name: "Our own stage" } });
    const { user } = await createTestMembership(org.id, "SALES");
    const sub = await linkSub(user.id);
    platform.createUser.mockResolvedValue({ user_sub: sub, created: false });
    const tenantId = randomUUID();

    const r = await setUpFromPlatform(randomUUID(), parsed({ tenantId, localId: org.id, admins: [{ email: user.email, name: "X", role: "owner" }] }), deps());
    expect(r).toMatchObject({ result: "updated", organizationId: org.id, added: [] });
    expect(r.filled!.sort()).toEqual(["address", "displayName"]);
    const after = await adminDb.organization.findUniqueOrThrow({ where: { id: org.id } });
    expect(after).toMatchObject({ name: org.name, slug: org.slug, phone: "+254711111111", address: "1 Farm Road, Nakuru", displayName: "Kiruti Farms" });
    expect((await adminDb.membership.findFirstOrThrow({ where: { organizationId: org.id, userId: user.id }, include: { role: true } })).role.key).toBe("SALES");
    expect((await adminDb.pipelineStage.findUniqueOrThrow({ where: { id: stage.id } })).name).toBe("Our own stage");
    expect(await platformTenantIdOf(org.id)).toBe(tenantId);
  });

  it("an existing unlinked user is linked by email only when the platform made the account just now", async () => {
    const org = await createTestOrganization("Joiner");
    const { user } = await createTestMembership((await createTestOrganization("Elsewhere")).id, "SALES");
    const sub = randomUUID();
    platform.createUser.mockResolvedValue({ user_sub: sub, created: true });
    const r = await setUpFromPlatform(randomUUID(), parsed({ localId: org.id, admins: [{ email: user.email, name: "U", role: "owner" }] }), deps());
    expect((await adminDb.user.findUniqueOrThrow({ where: { id: user.id } })).identitySub).toBe(sub);
    expect(await adminDb.membership.count({ where: { organizationId: org.id, userId: user.id, status: "ACTIVE" } })).toBe(1);
    expect(r.leftOut).toEqual([]);

    expect(await setUpFromPlatform(randomUUID(), parsed({ module: "hr" }), deps())).toEqual({ result: "ignored" });
  });

  it("security: an existing Figbloom account (email not proven) never takes over an unlinked CRM user by email", async () => {
    const org = await createTestOrganization("Victim");
    const { user } = await createTestMembership((await createTestOrganization("VictimsOwn")).id, "MANAGEMENT");
    const other = `other.${randomUUID().slice(0, 6)}@example.test`;
    const attacker = randomUUID();
    platform.createUser.mockImplementation(async ({ email }: { email: string }) => ({ user_sub: email === user.email ? attacker : randomUUID(), created: email !== user.email }));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await setUpFromPlatform(
      randomUUID(),
      parsed({ localId: org.id, admins: [{ email: user.email, name: "U", role: "owner" }, { email: other, name: "O", role: "admin" }] }),
      deps(),
    );
    expect(error).toHaveBeenCalledWith("[platform events] one of the event's admins was left out: email_not_proven");
    error.mockRestore();
    expect(r.leftOut).toEqual([{ email: user.email, reason: "email_not_proven" }]);
    expect(r.added).toEqual([other]);
    expect((await adminDb.user.findUniqueOrThrow({ where: { id: user.id } })).identitySub).toBeNull();
    expect(await adminDb.membership.count({ where: { organizationId: org.id, userId: user.id } })).toBe(0);
    expect(await adminDb.user.count({ where: { identitySub: attacker } })).toBe(0);
  });

  it("security: a new organisation whose only admin isn't proven is refused (409) before anything is made", async () => {
    const { user } = await createTestMembership((await createTestOrganization("Somebody")).id, "SALES");
    platform.createUser.mockResolvedValue({ user_sub: randomUUID(), created: false });
    const tenantId = randomUUID();
    await expect(setUpFromPlatform(randomUUID(), parsed({ tenantId, admins: [{ email: user.email, name: "U", role: "owner" }] }), deps())).rejects.toMatchObject({
      status: 409,
    });
    expect(await organizationForTenant(tenantId)).toBeNull();
    expect((await adminDb.user.findUniqueOrThrow({ where: { id: user.id } })).identitySub).toBeNull();
  });

  it("an admin already linked to that Figbloom account joins as before, whatever created says", async () => {
    const org = await createTestOrganization("Linked");
    const { user } = await createTestMembership((await createTestOrganization("TheirOwn")).id, "SALES");
    const sub = randomUUID();
    await adminDb.user.update({ where: { id: user.id }, data: { identitySub: sub } });
    platform.createUser.mockResolvedValue({ user_sub: sub, created: false });
    const r = await setUpFromPlatform(randomUUID(), parsed({ localId: org.id, admins: [{ email: user.email, name: "U", role: "owner" }] }), deps());
    expect(r.added).toEqual([user.email]);
    expect(await adminDb.membership.count({ where: { organizationId: org.id, userId: user.id, status: "ACTIVE" } })).toBe(1);
  });

  it("the link decision, case by case", () => {
    const account = (created: boolean) => ({ sub: "s", created });
    expect(linkDecision({ id: "u" }, null, account(false))).toEqual({ kind: "existing", userId: "u" });
    expect(linkDecision(null, null, account(false))).toEqual({ kind: "new" });
    expect(linkDecision(null, { id: "u", identitySub: null }, account(true))).toEqual({ kind: "link", userId: "u" });
    expect(linkDecision(null, { id: "u", identitySub: null }, account(false))).toEqual({ kind: "left_out", reason: "email_not_proven" });
    expect(linkDecision(null, { id: "u", identitySub: "other" }, account(true))).toEqual({ kind: "left_out", reason: "email_linked_to_another_account" });
  });

  it("refuses what can never apply: no name, no admin, every admin linked elsewhere, a company already another organisation's", async () => {
    await expect(setUpFromPlatform(randomUUID(), { ...parsed(), profile: {}, tenant: { name: null, slug: null } }, deps())).rejects.toThrow(/no name/);
    await expect(setUpFromPlatform(randomUUID(), parsed({ admins: [] }), deps())).rejects.toThrow(/No admin/);

    const taken = await createTestMembership((await createTestOrganization("Taken")).id, "SALES");
    await linkSub(taken.user.id);
    platform.createUser.mockResolvedValue({ user_sub: randomUUID(), created: false });
    await expect(setUpFromPlatform(randomUUID(), parsed({ admins: [{ email: taken.user.email, role: "owner" }] }), deps())).rejects.toMatchObject({ status: 409 });

    const { org } = await linkedOrganization("Mine");
    await expect(setUpFromPlatform(randomUUID(), parsed({ localId: org.id }), deps())).rejects.toMatchObject({ status: 409 });
  });

  it("a seed that stopped part-way is completed by the next delivery, keeping what the organisation already has (review 1)", async () => {
    // as if an earlier delivery made the organisation and its link, seeded the lead sources, then failed
    const org = await adminDb.organization.create({ data: { name: "Half seeded", slug: `half-${randomUUID().slice(0, 8)}` } });
    const tenantId = randomUUID();
    await adminDb.platformLink.create({ data: { entityKind: TENANT, localId: org.id, platformId: tenantId } });
    await adminDb.leadSource.create({ data: { organizationId: org.id, key: "WEBSITE", name: "Our website", sequence: 1 } });
    expect(await adminDb.pipelineStage.count({ where: { organizationId: org.id } })).toBe(0);

    await setUpFromPlatform(randomUUID(), parsed({ tenantId }), deps());
    for (const table of [adminDb.pipelineStage, adminDb.lostReason, adminDb.service, adminDb.leadStatus] as unknown as { count: (q: unknown) => Promise<number> }[]) {
      expect(await table.count({ where: { organizationId: org.id } })).toBeGreaterThan(0);
    }
    expect((await adminDb.leadSource.findFirstOrThrow({ where: { organizationId: org.id, key: "WEBSITE" } })).name).toBe("Our website");
    expect(await adminDb.organizationSetting.count({ where: { organizationId: org.id, key: DEFAULTS_SEEDED_KEY } })).toBe(1);

    // complete now: a later delivery seeds nothing again, even after an edit
    const stage = await adminDb.pipelineStage.findFirstOrThrow({ where: { organizationId: org.id } });
    await adminDb.pipelineStage.delete({ where: { id: stage.id } });
    expect(await ensureDefaultsSeeded(org.id, false)).toBe(false);
    expect(await adminDb.pipelineStage.count({ where: { id: stage.id } })).toBe(0);
  });

  it("an organisation CRM registered itself is never re-seeded by a delivery", async () => {
    const { org } = await linkedOrganization("Registered");
    expect(await ensureDefaultsSeeded(org.id, false)).toBe(false);
  });

  it("the 'You've been added' email is owed from the moment someone is added: a failed send is sent later (review 2)", async () => {
    const tenantId = randomUUID();
    const failing = vi.fn(async () => {
      throw new Error("SMTP down");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const e = parsed({ tenantId });
    const first = await setUpFromPlatform(randomUUID(), e, { client: platform, notify: failing });
    error.mockRestore();
    const orgId = first.organizationId!;
    const owed = await adminDb.platformSyncQueue.findMany({ where: { entityKind: ADDED_EMAIL, localId: { startsWith: `${orgId}:` } } });
    expect(owed).toHaveLength(1);
    expect(owed[0]!.attempts).toBe(1);

    // the retry of the delivery sends what is owed once it is due
    await adminDb.platformSyncQueue.updateMany({ where: { id: owed[0]!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    notify.mockClear();
    await setUpFromPlatform(randomUUID(), e, deps());
    expect(notify).toHaveBeenCalledTimes(1);
    expect((notify.mock.calls[0] as unknown[])[1]).toMatchObject({ slug: expect.any(String) });
    expect(await adminDb.platformSyncQueue.count({ where: { entityKind: ADDED_EMAIL, localId: { startsWith: `${orgId}:` } } })).toBe(0);
  });

  it("platform:sync sends an owed email, and someone linked just now is reported in their other organisations", async () => {
    const { org: other } = await linkedOrganization("TheirOther");
    const { user } = await createTestMembership(other.id, "SALES");
    const org = await createTestOrganization("Owes");
    const sub = await linkSub(user.id);
    await adminDb.platformSyncQueue.create({
      data: { entityKind: ADDED_EMAIL, localId: `${org.id}:${user.id}`, payload: { email: user.email, name: user.name, newUser: false, linkedNow: true } },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined); // the email, logged without SMTP
    await runPlatformSync(platform);
    log.mockRestore();
    expect(await adminDb.platformSyncQueue.count({ where: { entityKind: ADDED_EMAIL, localId: `${org.id}:${user.id}` } })).toBe(0);
    await eventually(() => expect(platform.putMember).toHaveBeenCalledWith(other.id, { sub, status: "active", is_admin: false }));
  });

  it("the platform being away fails the delivery so it is retried; nothing is made", async () => {
    platform.createUser.mockRejectedValue(new PlatformError("down", 0, "unreachable"));
    const tenantId = randomUUID();
    await expect(setUpFromPlatform(randomUUID(), parsed({ tenantId }), deps())).rejects.toBeInstanceOf(PlatformError);
    expect(await organizationForTenant(tenantId)).toBeNull();
  });
});

describe("POST /api/platform/events", () => {
  const sign = (body: string, ts = String(Math.floor(Date.now() / 1000))) => ({
    "x-figbloom-signature": `sha256=${createHmac("sha256", ENV.PLATFORM_WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex")}`,
    "x-figbloom-timestamp": ts,
  });
  const post = async (body: string, headers: Record<string, string>) => {
    const { POST } = await import("../src/app/api/platform/events/route");
    return POST(new Request("https://crm.example.test/api/platform/events", { method: "POST", body, headers }));
  };

  it("is a server-to-server route (no CSRF check), absent while off, and needs a good signature", async () => {
    expect(isCsrfProtectedRequest("POST", "/api/platform/events")).toBe(false);
    const body = JSON.stringify(event());
    vi.stubEnv("PLATFORM_EVENTS", "off");
    expect((await post(body, { ...sign(body), "x-figbloom-delivery": randomUUID() })).status).toBe(404);
    vi.stubEnv("PLATFORM_EVENTS", "on");
    expect((await post(body, { ...sign(body, "1"), "x-figbloom-delivery": randomUUID() })).status).toBe(401);
    expect((await post(body, sign(body))).status).toBe(400);
    expect((await post("{", { ...sign("{"), "x-figbloom-delivery": randomUUID() })).status).toBe(400);
  });

  it("sets the organisation up once per delivery; other events are acknowledged and left alone", async () => {
    const tenantId = randomUUID();
    const body = JSON.stringify(event({ tenantId }));
    const delivery = randomUUID();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined); // the "added" email, logged without SMTP
    const res = await post(body, { ...sign(body), "x-figbloom-delivery": delivery, "x-figbloom-event": "platform.module.enabled" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, result: "created" });
    const again = await post(body, { ...sign(body), "x-figbloom-delivery": delivery });
    expect(await again.json()).toMatchObject({ result: "repeated" });
    log.mockRestore();

    const other = JSON.stringify({ event: { type: "platform.tenant.profile_changed" } });
    expect(await (await post(other, { ...sign(other), "x-figbloom-delivery": randomUUID() })).json()).toMatchObject({ result: "ignored" });

    const refused = JSON.stringify(event({ admins: [] }));
    expect((await post(refused, { ...sign(refused), "x-figbloom-delivery": randomUUID() })).status).toBe(400);
  });

  it("answers 500 for a failure worth retrying", async () => {
    platform.createUser.mockRejectedValue(new PlatformError("down", 0, "unreachable"));
    const body = JSON.stringify(event());
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await post(body, { ...sign(body), "x-figbloom-delivery": randomUUID() })).status).toBe(500);
    error.mockRestore();
  });
});
