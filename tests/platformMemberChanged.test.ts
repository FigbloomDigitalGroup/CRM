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

import { adminDb } from "../src/db/adminClient";
import * as membershipService from "../src/services/membershipService";
import { EventRejectedError } from "../src/services/platformEventsService";
import { TENANT } from "../src/services/platformLinkService";
import { applyMemberChanged, parseMemberChanged } from "../src/services/platformMemberChangedService";
import { createTestContext, createTestMembership, createTestOrganization } from "./helpers/fixtures";

const SECRET = "webhook-secret-for-tests";
beforeEach(() => {
  vi.stubEnv("PLATFORM_LINK_ENABLED", "true");
  vi.stubEnv("PLATFORM_EVENTS", "on");
  vi.stubEnv("PLATFORM_MEMBERS", "off");
  vi.stubEnv("PLATFORM_WEBHOOK_SECRET", SECRET);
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
  return { sub, membershipId: membership.id };
}

const roleOf = async (membershipId: string) =>
  adminDb.membership.findUniqueOrThrow({ where: { id: membershipId }, select: { adminFromCompany: true, role: { select: { key: true } } } });

const body = (tenantId: string, sub: string, data: Record<string, unknown>) => ({
  event: {
    source: "platform",
    id: randomUUID(),
    type: "platform.member.changed",
    platform_tenant_id: tenantId,
    data: { user_sub: sub, email: null, name: null, status: "active", is_owner: false, role: "member", is_admin: false, future_field: 1, ...data },
  },
});
const apply = (tenantId: string, sub: string, data: Record<string, unknown>) => applyMemberChanged(parseMemberChanged(body(tenantId, sub, data)));

describe("platform.member.changed", () => {
  it("parses is_admin and role, ignores unknown fields, refuses a broken event", () => {
    const t = randomUUID();
    expect(parseMemberChanged(body(t, "s", { is_admin: true, role: "admin" }))).toEqual({ tenantId: t, sub: "s", status: "active", isAdmin: true });
    expect(parseMemberChanged(body(t, "s", { role: "owner" })).isAdmin).toBe(true);
    expect(parseMemberChanged(body(t, "s", {})).isAdmin).toBe(false);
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

  it("a role chosen in CRM afterwards is CRM's own: the company level no longer takes it back", async () => {
    const { org, tenantId } = await linkedOrganization();
    const ctx = await createTestContext(org.id, "MANAGEMENT");
    const p = await member(org.id, "SALES");
    await apply(tenantId, p.sub, { is_admin: true, role: "admin" });
    await membershipService.changeMemberRole(ctx, p.membershipId, "MANAGEMENT");
    expect((await apply(tenantId, p.sub, { is_admin: false })).result).toBe("unchanged");
    expect((await roleOf(p.membershipId)).role.key).toBe("MANAGEMENT");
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

  it("people and companies CRM doesn't have are left alone (nobody is added)", async () => {
    const { org, tenantId } = await linkedOrganization();
    expect((await apply(randomUUID(), randomUUID(), { is_admin: true })).result).toBe("no_organization");
    expect((await apply(tenantId, randomUUID(), { is_admin: true })).result).toBe("not_in_organization");
    expect(await adminDb.membership.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("the webhook applies a signed delivery once", async () => {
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
    const send = () => POST(new Request("https://crm.example.test/api/platform/events", { method: "POST", body: raw, headers }));
    expect(await (await send()).json()).toMatchObject({ ok: true, result: "promoted" });
    expect(await (await send()).json()).toMatchObject({ ok: true, result: "repeated" });
    expect((await roleOf(p.membershipId)).role.key).toBe("MANAGEMENT");
    const bad = await POST(new Request("https://crm.example.test/api/platform/events", { method: "POST", body: raw, headers: { ...headers, "x-figbloom-signature": "sha256=00" } }));
    expect(bad.status).toBe(401);
  });
});
