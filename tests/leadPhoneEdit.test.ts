import { describe, expect, it } from "vitest";
import { adminDb } from "../src/db/adminClient";
import { createLead, updateLead } from "../src/services/leadService";
import { createTestContext, createTestOrganization, getLeadStatusId } from "./helpers/fixtures";

/** A lead's phone number can be corrected from the lead's own edit form by whoever may edit the lead (Marketing included). */
describe("editing a lead's phone number", () => {
  async function setup(role: "MARKETING" | "SALES") {
    const org = await createTestOrganization("LeadPhone");
    const ctx = await createTestContext(org.id, role, "lp.user");
    const company = await adminDb.company.create({ data: { organizationId: org.id, name: "Mali", phone: "+254700000001" } });
    const contact = await adminDb.contact.create({ data: { organizationId: org.id, companyId: company.id, firstName: "Mali", phone: "+254700000002" } });
    const { lead } = await createLead(ctx, { leadStatusId: await getLeadStatusId(org.id), companyId: company.id, contactId: contact.id });
    return { org, ctx, company, contact, lead };
  }

  it("saves it on the lead's contact and records who changed it", async () => {
    const { org, ctx, contact, company, lead } = await setup("MARKETING");
    await updateLead(ctx, lead.id, { phone: " +254 711 222 333 " });
    expect((await adminDb.contact.findUniqueOrThrow({ where: { id: contact.id } })).phone).toBe("+254 711 222 333");
    expect((await adminDb.company.findUniqueOrThrow({ where: { id: company.id } })).phone).toBe("+254700000001");
    const event = await adminDb.auditEvent.findFirst({ where: { organizationId: org.id, entityId: lead.id, action: "lead.updated" }, orderBy: { createdAt: "desc" } });
    expect(event?.previousValue).toEqual({ phone: "+254700000002" });
    expect(event?.newValue).toEqual({ phone: "+254 711 222 333" });
  });

  it("clears it when sent empty, and ignores an unchanged number", async () => {
    const { ctx, contact, lead } = await setup("SALES");
    await updateLead(ctx, lead.id, { phone: "+254700000002" });
    expect((await adminDb.contact.findUniqueOrThrow({ where: { id: contact.id } })).phone).toBe("+254700000002");
    await updateLead(ctx, lead.id, { phone: "" });
    expect((await adminDb.contact.findUniqueOrThrow({ where: { id: contact.id } })).phone).toBeNull();
  });
});
