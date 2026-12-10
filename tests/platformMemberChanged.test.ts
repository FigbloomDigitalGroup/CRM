import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The company Admin level (ERP PORTAL_CONTRACT.md 11.1), CRM's side: platform.member.changed with is_admin makes a
 * company Owner or Admin Management in CRM, and is_admin:false takes back only what the company level gave, never
 * the last active Management member. The platform is stubbed; CRM runs against the real test database.
 */

const platform = vi.hoisted(() => ({ putMember: vi.fn(), putTenant: vi.fn(), putOrganization: vi.fn(), linkTenant: vi.fn() }));
vi.mock("../src/auth/figbloom/platformClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/figbloom/platformClient")>()),
  platformClient: () => platform,
}));

import { ValidationError } from "../src/auth/errors";
import { adminDb } from "../src/db/adminClient";
import { resolveActiveMembership } from "../src/repositories/memberships";
import * as authService from "../src/services/authService";
import * as membershipService from "../src/services/membershipService";
import { EventRejectedError } from "../src/services/platformEventsService";
import { TENANT } from "../src/services/platformLinkService";
import { applyMemberChanged, parseMemberChanged } from "../src/services/platformMemberChangedService";
import { memberFacts, memberReport, planMembersBackfill } from "../src/services/platformMembersService";
import { createTestContext, createTestMembership, createTestOrganization } from "./helpers/fixtures";

const SECRET = "webhook-secret-for-tests";
beforeEach(() => {
  vi.stubEnv("PLATFORM_LINK_ENABLED", "true");
  vi.stubEnv("PLATFORM_EVENTS", "on");
  vi.stubEnv("PLATFORM_MEMBERS", "off");
  vi.stubEnv("PLATFORM_WEBHOOK_SECRET", SECRET);
  for (const f of Object.values(platform)) f.mockReset();
  platform.putMember.mockResolvedValue({ matched: true, changed: true });
});
afterEach(() => vi.unstubAllEnvs());

async function linkedOrganization() {
  const org = await createTestOrganization("Admins");
  const tenantId = randomUUID();
  await adminDb.platformLink.create({ data: { entityKind: TENANT, localId: org.id, platformId: tenantId } });
  return { org, tenantId };
}

async function member(orgId: string, roleKey: string) {
  const { user, membership } = await createTestMembership(orgId, roleKey);
  const sub = randomUUID();
  await adminDb.user.update({ where: { id: user.id }, data: { identitySub: sub } });
  return { sub, userId: user.id, email: user.email, name: user.name, membershipId: membership.id };
}

const roleOf = async (membershipId: string) =>
  adminDb.membership.findUniqueOrThrow({ where: { id: membershipId }, select: { adminFromCompany: true, role: { select: { key: true } } } });

let clock = Date.parse("2026-12-08T09:00:00.000Z");
/** Each event is a second later than the last unless the test sets occurred_at. */
const nextAt = () => new Date((clock += 1000)).toISOString();
const body = (tenantId: string, sub: string, data: Record<string, unknown>, eventExtra: Record<string, unknown> = {}) => ({
  event: {
    source: "platform",
    id: randomUUID(),
    type: "platform.member.changed",
    platform_tenant_id: tenantId,
    occurred_at: nextAt(),
    ...eventExtra,
    data: { user_sub: sub, email: null, name: null, status: "active", is_owner: false, role: "member", is_admin: false, future_field: 1, ...data },
  },
});
const apply = (tenantId: string, sub: string, data: Record<string, unknown>, eventExtra: Record<string, unknown> = {}, deliveryId: string = randomUUID()) =>
  applyMemberChanged(parseMemberChanged(body(tenantId, sub, data, eventExtra)), deliveryId);

describe("platform.member.changed", () => {
  it("parses is_admin, fallback role/is_owner, occurred_at; ignores unknown fields; refuses broken events", () => {
    const t = randomUUID();
    const ts = "2026-12-08T10:15:30.000Z";
    expect(parseMemberChanged(body(t, "s", { is_admin: true, role: "admin" }, { occurred_at: ts }))).toEqual({
      tenantId: t,
      sub: "s",
      status: "active",
      isAdmin: true,
      occurredAt: new Date(ts),
    });
    // Explicit is_admin: false is authoritative and never overridden by role or is_owner
    expect(parseMemberChanged(body(t, "s", { is_admin: false, role: "owner", is_owner: true })).isAdmin).toBe(false);
    expect(parseMemberChanged(body(t, "s", { is_admin: false, role: "admin" })).isAdmin).toBe(false);
    // Older sender fallback only applies when is_admin is undefined
    expect(parseMemberChanged(body(t, "s", { is_admin: undefined, role: "owner", is_owner: false })).isAdmin).toBe(true);
    expect(parseMemberChanged(body(t, "s", { is_admin: undefined, role: "admin", is_owner: false })).isAdmin).toBe(true);
    expect(parseMemberChanged(body(t, "s", { is_admin: undefined, role: "member", is_owner: true })).isAdmin).toBe(true);
    expect(parseMemberChanged(body(t, "s", { is_admin: undefined, role: "member", is_owner: false })).isAdmin).toBe(false);
    // Invalid or missing admin fields are rejected rather than defaulting silently to false
    expect(() => parseMemberChanged(body(t, "s", { is_admin: undefined, role: undefined, is_owner: undefined }))).toThrow(EventRejectedError);
    expect(() => parseMemberChanged(body(t, "s", { is_admin: null }))).toThrow(EventRejectedError);
    expect(() => parseMemberChanged(body(t, "s", { is_admin: "true" }))).toThrow(EventRejectedError);
    // occurred_at is required: absent or unreadable is refused (400)
    expect(() => parseMemberChanged(body(t, "s", {}, { occurred_at: undefined }))).toThrow(EventRejectedError);
    expect(() => parseMemberChanged(body(t, "s", {}, { occurred_at: "not-a-date" }))).toThrow(EventRejectedError);
    expect(() => parseMemberChanged(body("nope", "s", {}))).toThrow(EventRejectedError);
    expect(() => parseMemberChanged(body(t, "", {}))).toThrow(EventRejectedError);
  });

  it("a company Admin becomes Management; is_admin:false takes back what the company gave, to the earlier role; repeats change nothing", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT"); // someone else stays admin
    const p = await member(org.id, "FINANCE");

    expect((await apply(tenantId, p.sub, { is_admin: true, role: "admin" })).result).toBe("promoted");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: true, role: { key: "MANAGEMENT" } });
    expect((await apply(tenantId, p.sub, { is_admin: true, role: "admin" })).result).toBe("unchanged");

    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("demoted");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "FINANCE" } });
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("unchanged");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "FINANCE" } });
  });

  it("Management given inside CRM stays when the company level is taken away", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT");
    const p = await member(org.id, "MANAGEMENT");
    expect((await apply(tenantId, p.sub, { is_admin: true, role: "owner", is_owner: true })).result).toBe("unchanged");
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("unchanged");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "MANAGEMENT" } });
  });

  it("a role chosen in CRM by another admin is CRM's own, and a company admin cannot self-launder their own role", async () => {
    const { org, tenantId } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const p = await member(org.id, "SALES");
    await apply(tenantId, p.sub, { is_admin: true, role: "admin" });

    // Self-laundering attempt must be rejected so adminFromCompany stays true
    const selfCtx = await resolveActiveMembership(p.userId, org.id);
    expect(selfCtx).not.toBeNull();
    await expect(membershipService.changeMemberRole(selfCtx!, p.membershipId, "MANAGEMENT")).rejects.toThrow(ValidationError);
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: true, role: { key: "MANAGEMENT" } });

    // Another Management member explicitly assigning Management makes it CRM's own
    await membershipService.changeMemberRole(ctx, p.membershipId, "MANAGEMENT");
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("unchanged");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "MANAGEMENT" } });
  });

  it("never takes away the last active Management member; leaving the company counts as is_admin:false", async () => {
    const { org, tenantId } = await linkedOrganization();
    const p = await member(org.id, "DELIVERY");
    await apply(tenantId, p.sub, { is_admin: true, role: "admin" });
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("kept_last_admin");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: true, role: { key: "MANAGEMENT" } });
    // another admin arrives: now it can be taken back (status removed with a stale is_admin:true)
    await member(org.id, "MANAGEMENT");
    expect((await apply(tenantId, p.sub, { is_admin: true, status: "removed" })).result).toBe("demoted");
    expect((await roleOf(p.membershipId)).role.key).toBe("DELIVERY");
  });

  it("an admin made at switch-on with no earlier role goes back to Sales", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT");
    const p = await member(org.id, "MANAGEMENT");
    await adminDb.membership.update({ where: { id: p.membershipId }, data: { adminFromCompany: true } });
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("demoted");
    expect((await roleOf(p.membershipId)).role.key).toBe("SALES");
  });

  it("orders two different events with the same occurred_at by delivery id instead of dropping the second", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT");
    const p = await member(org.id, "FINANCE");
    const t = "2026-12-08T11:00:00.000Z";
    expect((await apply(tenantId, p.sub, { is_admin: true }, { occurred_at: t }, "delivery-b")).result).toBe("promoted");
    // same instant, lower delivery id: older by the tie-break
    expect((await apply(tenantId, p.sub, { is_admin: false }, { occurred_at: t }, "delivery-a")).result).toBe("stale");
    // same delivery again: a repeat, never newer
    expect((await apply(tenantId, p.sub, { is_admin: false }, { occurred_at: t }, "delivery-b")).result).toBe("stale");
    // same instant, higher delivery id: applied, not silently dropped
    expect((await apply(tenantId, p.sub, { is_admin: false }, { occurred_at: t }, "delivery-c")).result).toBe("demoted");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "FINANCE" } });
  });

  it("does not make an invited (PENDING) membership Management until it is accepted", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT");
    const p = await member(org.id, "SALES");
    await adminDb.membership.update({ where: { id: p.membershipId }, data: { status: "PENDING" } });
    expect((await apply(tenantId, p.sub, { is_admin: true })).result).toBe("unchanged");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "SALES" } });
    await adminDb.membership.update({ where: { id: p.membershipId }, data: { status: "ACTIVE" } });
    expect((await apply(tenantId, p.sub, { is_admin: true })).result).toBe("promoted");
  });

  it("ignores stale or out-of-order events using occurred_at", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT");
    const p = await member(org.id, "FINANCE");

    const t1 = "2026-12-08T10:00:00.000Z";
    const t2 = "2026-12-08T10:05:00.000Z";
    const t3 = "2026-12-08T10:10:00.000Z";

    expect((await apply(tenantId, p.sub, { is_admin: true, role: "admin" }, { occurred_at: t2 })).result).toBe("promoted");
    // Older event (t1 < t2) is stale and ignored
    expect((await apply(tenantId, p.sub, { is_admin: false }, { occurred_at: t1 })).result).toBe("stale");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: true, role: { key: "MANAGEMENT" } });

    // Newer demotion (t3 > t2) applies, and delayed t2 promotion is then rejected as stale
    expect((await apply(tenantId, p.sub, { is_admin: false }, { occurred_at: t3 })).result).toBe("demoted");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "FINANCE" } });
    expect((await apply(tenantId, p.sub, { is_admin: true, role: "admin" }, { occurred_at: t2 })).result).toBe("stale");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "FINANCE" } });
  });

  it("reports adminFromCompany Management as is_admin:false, CRM Management as is_admin:true, and does not call putMember when status is non-active", async () => {
    vi.stubEnv("PLATFORM_MEMBERS", "on");
    const { org, tenantId } = await linkedOrganization();
    const crmAdmin = await member(org.id, "MANAGEMENT");
    const companyAdmin = await member(org.id, "SALES");

    expect((await apply(tenantId, companyAdmin.sub, { is_admin: true, role: "admin" })).result).toBe("promoted");
    // Wait for background memberChanged send and verify is_admin: false
    await vi.waitFor(() => expect(platform.putMember).toHaveBeenCalledWith(org.id, { sub: companyAdmin.sub, status: "active", is_admin: false }));

    // memberFacts & memberReport & planMembersBackfill distinguish CRM-granted vs company-granted Management
    expect(memberReport(await memberFacts(org.id, crmAdmin.userId))).toEqual({ sub: crmAdmin.sub, status: "active", is_admin: true });
    expect(memberReport(await memberFacts(org.id, companyAdmin.userId))).toEqual({ sub: companyAdmin.sub, status: "active", is_admin: false });
    const [plan] = await planMembersBackfill([org.id]);
    expect(plan!.members.find((m) => m.userId === crmAdmin.userId)?.report).toEqual({ sub: crmAdmin.sub, status: "active", is_admin: true });
    expect(plan!.members.find((m) => m.userId === companyAdmin.userId)?.report).toEqual({ sub: companyAdmin.sub, status: "active", is_admin: false });

    // Removing or suspending at company level demotes in CRM WITHOUT calling memberChanged/putMember (which would reactivate them on the platform)
    platform.putMember.mockClear();
    expect((await apply(tenantId, companyAdmin.sub, { is_admin: false, status: "removed" })).result).toBe("demoted");
    expect((await roleOf(companyAdmin.membershipId)).role.key).toBe("SALES");
    expect(platform.putMember).not.toHaveBeenCalled();
    expect(await adminDb.platformSyncQueue.count({ where: { entityKind: "member", localId: `${org.id}:${companyAdmin.userId}` } })).toBe(0);
  });

  it("clears adminFromCompany and roleBeforeCompanyAdminId when a member is removed and re-invited in CRM", async () => {
    const { org, tenantId } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const p = await member(org.id, "FINANCE");

    expect((await apply(tenantId, p.sub, { is_admin: true, role: "admin" })).result).toBe("promoted");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: true, role: { key: "MANAGEMENT" } });

    await membershipService.removeMember(ctx, p.membershipId);
    const removed = await adminDb.membership.findUniqueOrThrow({
      where: { id: p.membershipId },
      select: { status: true, adminFromCompany: true, roleBeforeCompanyAdminId: true },
    });
    expect(removed).toEqual({ status: "REMOVED", adminFromCompany: false, roleBeforeCompanyAdminId: null });

    let inviteToken = "";
    await membershipService.inviteMember(ctx, { email: p.email, name: p.name, roleKey: "MANAGEMENT" }, (t) => ((inviteToken = t), t));
    await authService.acceptMembershipInvite(inviteToken, "a-fine-password-123");

    // Re-invited as CRM Management: company-level demotion does not undo it
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("unchanged");
    expect(await roleOf(p.membershipId)).toEqual({ adminFromCompany: false, role: { key: "MANAGEMENT" } });
  });

  it("people and companies CRM doesn't have are left alone (nobody is added)", async () => {
    const { org, tenantId } = await linkedOrganization();
    expect((await apply(randomUUID(), randomUUID(), { is_admin: true })).result).toBe("no_organization");
    expect((await apply(tenantId, randomUUID(), { is_admin: true })).result).toBe("not_in_organization");
    expect(await adminDb.membership.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("the webhook applies a signed delivery once and falls back to body.event.type when x-figbloom-event is empty", async () => {
    const { org, tenantId } = await linkedOrganization();
    await member(org.id, "MANAGEMENT");
    const p = await member(org.id, "SALES");
    const raw = JSON.stringify(body(tenantId, p.sub, { is_admin: true, role: "admin" }));
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      "x-figbloom-signature": `sha256=${createHmac("sha256", SECRET).update(`${ts}.${raw}`).digest("hex")}`,
      "x-figbloom-timestamp": ts,
      "x-figbloom-delivery": randomUUID(),
      "x-figbloom-event": "platform.member.changed",
    };
    const { POST } = await import("../src/app/api/platform/events/route");
    const send = (over: Record<string, string> = {}) =>
      POST(new Request("https://crm.example.test/api/platform/events", { method: "POST", body: raw, headers: { ...headers, ...over } }));
    expect(await (await send()).json()).toMatchObject({ ok: true, result: "promoted" });
    expect(await (await send()).json()).toMatchObject({ ok: true, result: "repeated" });
    expect((await roleOf(p.membershipId)).role.key).toBe("MANAGEMENT");

    // Empty / whitespace x-figbloom-event header falls back to body.event.type instead of being ignored
    const demoteRaw = JSON.stringify(body(tenantId, p.sub, { is_admin: false }));
    const demoteSig = `sha256=${createHmac("sha256", SECRET).update(`${ts}.${demoteRaw}`).digest("hex")}`;
    const emptyHeaderRes = await POST(
      new Request("https://crm.example.test/api/platform/events", {
        method: "POST",
        body: demoteRaw,
        headers: {
          "x-figbloom-signature": demoteSig,
          "x-figbloom-timestamp": ts,
          "x-figbloom-delivery": randomUUID(),
          "x-figbloom-event": "   ",
        },
      }),
    );
    expect(await emptyHeaderRes.json()).toMatchObject({ ok: true, result: "demoted" });
    expect((await roleOf(p.membershipId)).role.key).toBe("SALES");

    const bad = await send({ "x-figbloom-signature": "sha256=00" });
    expect(bad.status).toBe(401);
  });
});
