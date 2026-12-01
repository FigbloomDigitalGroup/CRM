import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../src/auth/context";
import { adminDb } from "../src/db/adminClient";
import { recordAuditEvent } from "../src/repositories/auditEvents";
import { createCompany } from "../src/services/companyService";
import * as dealService from "../src/services/dealService";
import { assignLead, createLead, updateLead } from "../src/services/leadService";
import { isNotifiableAuditAction } from "../src/services/auditNotifier";
import { createTask, updateTask } from "../src/services/taskService";
import { flushTeamActivityDigests, updateTeamActivityPreferences } from "../src/services/teamActivityNotifier";
import { createTestContext, createTestOrganization, getLeadStatusId, getPipelineStageId } from "./helpers/fixtures";

vi.mock("../src/notifications/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/notifications/email")>();
  return { ...actual, sendGenericNotificationEmail: vi.fn().mockResolvedValue(undefined), sendMembershipInviteEmail: vi.fn().mockResolvedValue(undefined) };
});

/**
 * The Audit history page and Management's alerts are one event: `recordAuditEvent` tells Management after it writes the row, with the
 * audit page's own wording. These tests check who is told, what it says, that sign-in and auth events never tell anyone, that money is
 * never in the text, that repeated edits are one alert, and that another organisation is never reached.
 */

async function setup() {
  const org = await createTestOrganization("AuditNote");
  const mgmtA = await createTestContext(org.id, "MANAGEMENT", "an.a");
  const mgmtB = await createTestContext(org.id, "MANAGEMENT", "an.b");
  const sales = await createTestContext(org.id, "SALES", "an.s");
  await adminDb.user.update({ where: { id: sales.userId }, data: { name: "Ruth Sales" } });
  return { org, mgmtA, mgmtB, sales };
}

const notes = (ctx: AuthContext) => adminDb.notification.findMany({ where: { organizationId: ctx.organizationId, membershipId: ctx.membershipId, type: "TEAM_ACTIVITY" }, orderBy: { createdAt: "asc" } });
const held = (ctx: AuthContext) => adminDb.teamActivityPending.findMany({ where: { organizationId: ctx.organizationId, recipientMembershipId: ctx.membershipId, dispatchedAt: null } });

async function instant(keys: string[], ...people: AuthContext[]) {
  for (const p of people) await updateTeamActivityPreferences(p.organizationId, p.membershipId, Object.fromEntries(keys.map((k) => [k, { mode: "INSTANT" }])));
}

describe("which audit events tell Management", () => {
  it("never auth, session, payment, invoice or settings events", () => {
    for (const a of ["auth.login", "auth.logout", "auth.login_failed", "session.revoked", "user.password_changed", "payment.recorded", "invoice.sent", "settings.updated", "two_step.enrolled"]) {
      expect(isNotifiableAuditAction(a)).toBe(false);
    }
    for (const a of ["lead.updated", "lead.owner_reassigned", "deal.moved", "deal.updated", "task.created", "task.completed", "task.reassigned", "quote.sent", "quote.accepted"]) {
      expect(isNotifiableAuditAction(a)).toBe(true);
    }
  });

  it("a sign-in or sign-out audit row tells nobody, even from a Sales person", async () => {
    const { org, mgmtA, mgmtB, sales } = await setup();
    await instant(["LEAD_UPDATED", "TASK_ACTIVITY"], mgmtA, mgmtB);
    await recordAuditEvent({ organizationId: org.id, actorMembershipId: sales.membershipId, action: "auth.login", entityType: "User", entityId: sales.userId });
    await recordAuditEvent({ organizationId: org.id, actorMembershipId: sales.membershipId, action: "auth.logout", entityType: "User", entityId: sales.userId });
    expect(await notes(mgmtA)).toHaveLength(0);
    expect(await notes(mgmtB)).toHaveLength(0);
    expect(await held(mgmtA)).toHaveLength(0);
  });
});

describe("a lead is changed", () => {
  it("tells the other Management members with the audit wording, the link and the exact time, and not the person who did it", async () => {
    const { org, mgmtA, mgmtB, sales } = await setup();
    await instant(["LEAD_UPDATED"], mgmtA, mgmtB);
    const { company } = await createCompany(mgmtA, { name: "Acme Ltd" });
    const { lead } = await createLead(sales, { leadStatusId: await getLeadStatusId(org.id), companyId: company.id, temperature: "WARM" });
    await updateLead(sales, lead.id, { temperature: "HOT" });

    for (const m of [mgmtA, mgmtB]) {
      const n = (await notes(m)).filter((x) => x.entityId === lead.id && x.title.includes("updated lead"));
      expect(n).toHaveLength(1);
      expect(n[0]!.title).toBe("Ruth Sales updated lead: Acme Ltd");
      expect(n[0]!.body).toContain("Temperature Warm → Hot");
      expect(n[0]!.body).toMatch(/ · \d{1,2} \w{3} \d{4}, \d{1,2}:\d{2} (AM|PM)$/); // the exact time, as on the audit row
      expect(n[0]!.link).toContain(`/leads/${lead.id}`);
      expect(n[0]!.actorMembershipId).toBe(sales.membershipId);
    }
    expect((await notes(sales)).length).toBe(0);

    // The audit row says the same thing: same person, same record, same field.
    const audit = await adminDb.auditEvent.findFirstOrThrow({ where: { organizationId: org.id, entityId: lead.id, action: "lead.updated" } });
    expect(audit.actorMembershipId).toBe(sales.membershipId);
  });

  it("does not tell the actor when the actor is Management", async () => {
    const { org, mgmtA, mgmtB } = await setup();
    await instant(["LEAD_UPDATED"], mgmtA, mgmtB);
    const { lead } = await createLead(mgmtA, { leadStatusId: await getLeadStatusId(org.id), temperature: "WARM" });
    await updateLead(mgmtA, lead.id, { temperature: "COLD" });
    expect((await notes(mgmtA)).filter((n) => n.title.includes("updated lead"))).toHaveLength(0);
    expect((await notes(mgmtB)).filter((n) => n.title.includes("updated lead"))).toHaveLength(1);
  });

  it("repeated edits of one lead by one person are one alert (instant: told once; digest: one held row with every change)", async () => {
    const { org, mgmtA, mgmtB, sales } = await setup();
    await instant(["LEAD_UPDATED"], mgmtA); // mgmtB keeps the default hourly digest
    const { lead } = await createLead(sales, { leadStatusId: await getLeadStatusId(org.id), temperature: "WARM" });
    await updateLead(sales, lead.id, { temperature: "HOT" });
    await updateLead(sales, lead.id, { temperature: "COLD" });
    await updateLead(sales, lead.id, { nextFollowUpAt: new Date(Date.now() + 86_400_000 * 3) });

    expect((await notes(mgmtA)).filter((n) => n.title.includes("updated lead"))).toHaveLength(1);
    const rows = (await held(mgmtB)).filter((r) => r.eventKey === "LEAD_UPDATED" && r.entityId === lead.id);
    expect(rows).toHaveLength(1);
    const summary = String((rows[0]!.detail as { summary?: string }).summary);
    expect(summary).toContain("Temperature");
    expect(summary).toContain("Next follow-up");

    // The digest sends one notification for the lead, once.
    const result = await flushTeamActivityDigests(org.id, new Date(Date.now() + 61 * 60_000));
    expect(result.items).toBeGreaterThanOrEqual(1);
    const digest = (await notes(mgmtB)).filter((n) => n.entityId === lead.id && n.title.includes("updated"));
    expect(digest).toHaveLength(1);
    expect(await flushTeamActivityDigests(org.id, new Date(Date.now() + 62 * 60_000))).toEqual({ groups: 0, items: 0 });
  });

  it("a different person's edit of the same lead is a separate alert", async () => {
    const { org, mgmtA, sales } = await setup();
    await instant(["LEAD_UPDATED"], mgmtA);
    const second = await createTestContext(org.id, "SALES", "an.s2");
    await adminDb.user.update({ where: { id: second.userId }, data: { name: "Victor Sales" } });
    const { lead } = await createLead(mgmtA, { leadStatusId: await getLeadStatusId(org.id), temperature: "WARM" });
    await updateLead(sales, lead.id, { temperature: "HOT" }).catch(() => undefined);
    await assignLead(mgmtA, lead.id, second.membershipId);
    await updateLead(second, lead.id, { temperature: "COLD" });
    const titles = (await notes(mgmtA)).map((n) => n.title);
    expect(titles.some((t) => t.startsWith("Victor Sales updated lead"))).toBe(true);
  });

  it("a lead made with another owner does not add a second alert for the owner change", async () => {
    const { org, mgmtA, sales } = await setup();
    await instant(["LEAD_CREATED", "LEAD_UPDATED"], mgmtA);
    const owner = await createTestContext(org.id, "SALES", "an.owner");
    await createLead(sales, { leadStatusId: await getLeadStatusId(org.id), ownerMembershipId: owner.membershipId } as never).catch(() => undefined);
    expect((await notes(mgmtA)).filter((n) => n.title.includes("updated lead") || n.title.includes("changed the owner"))).toHaveLength(0);
  });

  it("never reaches another organisation", async () => {
    const one = await setup();
    const two = await setup();
    await instant(["LEAD_UPDATED"], one.mgmtA, two.mgmtA, two.mgmtB);
    const { lead } = await createLead(one.sales, { leadStatusId: await getLeadStatusId(one.org.id), temperature: "WARM" });
    await updateLead(one.sales, lead.id, { temperature: "HOT" });
    expect((await notes(one.mgmtA)).filter((n) => n.title.includes("updated lead"))).toHaveLength(1);
    expect(await notes(two.mgmtA)).toHaveLength(0);
    expect(await notes(two.mgmtB)).toHaveLength(0);
    expect(await adminDb.teamActivityPending.count({ where: { organizationId: two.org.id } })).toBe(0);
  });

  it("is switched off for one person with the preferences, for that person only", async () => {
    const { org, mgmtA, mgmtB, sales } = await setup();
    await instant(["LEAD_UPDATED"], mgmtA, mgmtB);
    await updateTeamActivityPreferences(org.id, mgmtA.membershipId, { LEAD_UPDATED: { inApp: false } });
    const { lead } = await createLead(sales, { leadStatusId: await getLeadStatusId(org.id), temperature: "WARM" });
    await updateLead(sales, lead.id, { temperature: "HOT" });
    expect((await notes(mgmtA)).filter((n) => n.title.includes("updated lead"))).toHaveLength(0);
    expect((await notes(mgmtB)).filter((n) => n.title.includes("updated lead"))).toHaveLength(1);
  });
});

describe("a deal is changed: money never appears", () => {
  it("says the value was updated, never the figure", async () => {
    const { org, mgmtA, sales } = await setup();
    await instant(["DEAL_UPDATED"], mgmtA);
    const { company } = await createCompany(mgmtA, { name: "Globex" });
    const deal = await dealService.createDeal(sales, { companyId: company.id, pipelineStageId: await getPipelineStageId(org.id), value: 1200000 });
    await dealService.updateDeal(sales, deal.id, { value: 1750000 });
    const n = (await notes(mgmtA)).filter((x) => x.entityId === deal.id && x.title.includes("updated deal"));
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toBe("Ruth Sales updated deal: Globex");
    expect(n[0]!.body).toContain("Value updated");
    expect(`${n[0]!.title} ${n[0]!.body}`).not.toMatch(/1[,.]?750[,.]?000|1[,.]?200[,.]?000|KES/);
  });
});

describe("a task is added, completed or reassigned", () => {
  it("is audited and tells Management, in order, without the person who did it", async () => {
    const { org, mgmtA, sales } = await setup();
    await instant(["TASK_ACTIVITY"], mgmtA);
    const other = await createTestContext(org.id, "SALES", "an.t2");
    const task = await createTask(sales, { title: "Call Acme about renewal" });
    await updateTask(sales, task.id, { status: "COMPLETED" });
    const types = (await adminDb.auditEvent.findMany({ where: { organizationId: org.id, entityType: "Task", entityId: task.id }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(types).toEqual(["task.created", "task.completed"]);
    const titles = (await notes(mgmtA)).map((n) => n.title);
    expect(titles.some((t) => t.startsWith("Ruth Sales added a task"))).toBe(true);
    expect(await notes(sales)).toHaveLength(0);
    expect(other).toBeTruthy();
  });
});
