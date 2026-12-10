import { describe, expect, it } from "vitest";
import { adminDb } from "../src/db/adminClient";
import { resolveActiveMembership } from "../src/repositories/memberships";
import { changeMemberRole } from "../src/services/membershipService";
import { createTestContext, createTestMembership, createTestOrganization } from "./helpers/fixtures";

/**
 * Switching a member's role in Settings -> Members changes what they can reach, at once, and never needs a new sign-in.
 * Sales <-> Marketing is the case the business asked for. DB-backed (needs the test database).
 */
describe("role switch: Sales to Marketing and back", () => {
  it("moves the keys with the role and writes the change to the same membership", async () => {
    const org = await createTestOrganization("RoleSwitch");
    const admin = await createTestContext(org.id, "MANAGEMENT");
    const { user, membership } = await createTestMembership(org.id, "SALES", "mark.mutesa");

    const before = (await resolveActiveMembership(user.id, org.id))!;
    expect(before.permissionKeys).toEqual(expect.arrayContaining(["deals.edit.own", "invoices.create"]));
    expect(before.permissionKeys).not.toContain("social.view");

    await changeMemberRole(admin, membership.id, "MARKETING");
    const asMarketing = (await resolveActiveMembership(user.id, org.id))!;
    expect(asMarketing.roleKey).toBe("MARKETING");
    expect(asMarketing.permissionKeys).toEqual(expect.arrayContaining(["social.view", "social.publish", "leads.create"]));
    for (const k of ["invoices.view", "invoices.create", "deals.edit.own", "finance.view.payments"]) {
      expect(asMarketing.permissionKeys, k).not.toContain(k);
    }

    await changeMemberRole(admin, membership.id, "SALES");
    const back = (await resolveActiveMembership(user.id, org.id))!;
    expect(back.permissionKeys).toEqual(expect.arrayContaining(["deals.edit.own", "invoices.create"]));
    expect(back.permissionKeys).not.toContain("social.view");
  });

  it("clears the sidebar pages and start page chosen for the old role, and keeps the rest of the member's preferences and records", async () => {
    const org = await createTestOrganization("RoleSwitchPrefs");
    const admin = await createTestContext(org.id, "MANAGEMENT");
    const { membership } = await createTestMembership(org.id, "SALES", "prefs.person");
    await adminDb.userPreference.create({
      data: { organizationId: org.id, membershipId: membership.id, startPage: "leads", density: "COMPACT", sidebar: { collapsed: true, hidden: ["deals", "social-inbox"] } },
    });

    await changeMemberRole(admin, membership.id, "MARKETING");

    const row = await adminDb.userPreference.findFirstOrThrow({ where: { organizationId: org.id, membershipId: membership.id } });
    expect(row.startPage).toBeNull();
    expect(row.sidebar).toEqual({ collapsed: true, hidden: [] });
    expect(row.density).toBe("COMPACT");
  });

  it("is refused to a Sales member, who cannot assign roles", async () => {
    const org = await createTestOrganization("RoleSwitchDeny");
    const sales = await createTestContext(org.id, "SALES");
    const { membership } = await createTestMembership(org.id, "DELIVERY");
    await expect(changeMemberRole(sales, membership.id, "MARKETING")).rejects.toMatchObject({ name: "ForbiddenError" });
  });
});
