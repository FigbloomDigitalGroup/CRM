import { withOrgContext } from "../db/orgScopedClient";
import { logger } from "../lib/logger";
import type { TeamEventKey } from "../notifications/teamActivity";
// One formatter for the Audit history page and for these alerts, so the two never word the same event differently.
import { actionLabel, changeText, changesOf, entityLabel, type AuditEventItem, type Resolve } from "@/ui/screens/audit/model";
import { companyNameFor, emitTeamActivity, leadLabelFor } from "./teamActivityNotifier";

/**
 * Audit trail to Management alerts. `recordAuditEvent` calls `notifyFromAuditEvent` after it writes a row, so every change that is
 * audited and that Management should hear about produces the alert from the SAME event: same person, same time, same record, same
 * wording. The delivery rules (never the person who did it, per-person channels and digests, the hourly cap, masking) are the ones of
 * `emitTeamActivity`; this file only decides which audit events count and how they read.
 *
 * Never notified: sign-in, sign-out and every other auth or session event (they are not in the table below), payment and invoice
 * records, settings changes, anything without a person behind it. Never throws: an alert must not fail the change that raised it.
 */

export interface AuditEventRow {
  id: string;
  organizationId: string | null;
  actorMembershipId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  previousValue: unknown;
  newValue: unknown;
  metadata: unknown;
  createdAt: Date;
}

type Row = AuditEventRow & { organizationId: string };

interface Rule {
  eventKey: TeamEventKey;
  /** Words after the person's name; the record's name follows the colon. */
  headline?: string;
}

/** The audit actions that tell Management something. Auth actions are deliberately absent. */
const RULES: Record<string, Rule> = {
  "lead.updated": { eventKey: "LEAD_UPDATED" },
  "lead.owner_reassigned": { eventKey: "LEAD_UPDATED" },
  "lead.archived": { eventKey: "LEAD_UPDATED" },
  "lead.restored": { eventKey: "LEAD_UPDATED" },
  "deal.moved": { eventKey: "DEAL_UPDATED" },
  "deal.updated": { eventKey: "DEAL_UPDATED" },
  "deal.owner_reassigned": { eventKey: "DEAL_UPDATED" },
  "task.created": { eventKey: "TASK_ACTIVITY", headline: "added a task" },
  "task.completed": { eventKey: "TASK_ACTIVITY", headline: "completed a task" },
  "task.reassigned": { eventKey: "TASK_ACTIVITY", headline: "reassigned a task" },
  "quote.sent": { eventKey: "QUOTE_ACTIVITY", headline: "sent a quote" },
  "quote.resent": { eventKey: "QUOTE_ACTIVITY", headline: "sent a quote again" },
  "quote.accepted": { eventKey: "QUOTE_ACTIVITY", headline: "recorded a quote as accepted" },
  "quote.declined": { eventKey: "QUOTE_ACTIVITY", headline: "recorded a quote as declined" },
};

/** Never turned into an alert, whatever the rules say (defence in depth for rule 7 and for noise). */
const NEVER = /^(auth|session|two_step|user|payment|invoice|platform|support|privacy|settings)[._]/;
/** Money fields: an alert says the value changed, never the figure (rule 7). */
const MONEY_KEYS = new Set(["value", "currency", "discountPercent", "discountAmount", "subtotal", "total", "costTotal", "margin", "price", "amount"]);

export function isNotifiableAuditAction(action: string): boolean {
  return !NEVER.test(action) && action in RULES;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

const lcfirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Looks up only the names the change mentions: lead statuses, services and team members. */
async function resolverFor(organizationId: string, ...values: Record<string, unknown>[]): Promise<Pick<Resolve, "status" | "service" | "member">> {
  const ids = (key: string) => [...new Set(values.map((v) => v[key]).filter((x): x is string => typeof x === "string"))];
  const [statuses, services, members] = await withOrgContext(organizationId, async (tx) => [
    ids("leadStatusId").length ? await tx.leadStatus.findMany({ where: { organizationId, id: { in: ids("leadStatusId") } }, select: { id: true, name: true } }) : [],
    ids("serviceInterestId").length ? await tx.service.findMany({ where: { organizationId, id: { in: ids("serviceInterestId") } }, select: { id: true, name: true } }) : [],
    ids("ownerMembershipId").length ? await tx.membership.findMany({ where: { organizationId, id: { in: ids("ownerMembershipId") } }, select: { id: true, user: { select: { name: true } } } }) : [],
  ] as const);
  const s = new Map(statuses.map((x) => [x.id, x.name]));
  const v = new Map(services.map((x) => [x.id, x.name]));
  const m = new Map(members.map((x) => [x.id, x.user.name]));
  return { status: (id) => s.get(id), service: (id) => v.get(id), member: (id) => m.get(id) };
}

/** The record's name and where it lives, or null when it is gone or belongs to another organisation. */
async function recordFor(row: Row): Promise<{ label: string; route: string; entityType: string; entityId: string } | null> {
  const orgId = row.organizationId;
  const id = row.entityId;
  if (!id) return null;
  if (row.entityType === "Lead") {
    const lead = await withOrgContext(orgId, (tx) => tx.lead.findFirst({ where: { id, organizationId: orgId }, select: { companyId: true, contactId: true } }));
    return lead ? { label: await leadLabelFor(orgId, lead), route: `leads/${id}`, entityType: "Lead", entityId: id } : null;
  }
  if (row.entityType === "Deal") {
    const deal = await withOrgContext(orgId, (tx) => tx.deal.findFirst({ where: { id, organizationId: orgId }, select: { companyId: true } }));
    return deal ? { label: await companyNameFor(orgId, deal.companyId), route: `deals/${id}`, entityType: "Deal", entityId: id } : null;
  }
  if (row.entityType === "Task") {
    const task = await withOrgContext(orgId, (tx) => tx.task.findFirst({ where: { id, organizationId: orgId }, select: { title: true } }));
    return task ? { label: task.title, route: "tasks", entityType: "Task", entityId: id } : null;
  }
  if (row.entityType === "Quote") {
    const quote = await withOrgContext(orgId, (tx) => tx.quote.findFirst({ where: { id, organizationId: orgId }, select: { number: true, dealId: true } }));
    return quote ? { label: quote.number, route: `quotes/${quote.dealId}`, entityType: "Quote", entityId: id } : null;
  }
  return null;
}

/** "Temperature Warm â†’ Hot; Next follow-up 27 Nov 2026, 9:00 AM â†’ 3 Dec 2026, 9:00 AM": the Audit history page's own text for the change. */
async function summaryFor(row: Row, record: { entityType: string }): Promise<string> {
  const before = { ...asRecord(row.previousValue) };
  const after = { ...asRecord(row.newValue) };
  let moneyChanged = false;
  for (const k of MONEY_KEYS) {
    if (k in before || k in after) {
      if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) moneyChanged = true;
      delete before[k];
      delete after[k];
    }
  }
  // Quotes carry whole snapshots (lines, totals); only the version and status are worth saying.
  if (record.entityType === "Quote") {
    const v = asRecord(row.newValue);
    return [typeof v.version === "number" ? `Version ${v.version}` : "", typeof v.status === "string" ? `Status ${v.status.toLowerCase()}` : ""].filter(Boolean).join(" Â· ") || "Quote";
  }
  if (row.action === "deal.moved") {
    const stage = asRecord(row.newValue).stage;
    const was = asRecord(row.previousValue).stage;
    return typeof stage === "string" ? (typeof was === "string" ? `Stage ${was} â†’ ${stage}` : `Moved to ${stage}`) : "Stage changed";
  }
  const resolve = await resolverFor(row.organizationId, before, after);
  const changes = changesOf({ previousValue: before, newValue: after }, { ...resolve, dateTime: (iso) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) });
  const parts = changes.map(changeText);
  if (moneyChanged) parts.push("Value updated");
  if (record.entityType === "Task") {
    const t = asRecord(row.newValue);
    if (row.action === "task.created" && typeof t.title === "string" && parts.length === 0) return t.title;
  }
  return parts.slice(0, 4).join("; ") || "Details updated";
}

function headlineFor(row: Row, rule: Rule, record: { label: string; entityType: string }): string {
  const item: Pick<AuditEventItem, "action" | "entity" | "newValue"> = {
    action: row.action,
    newValue: row.newValue,
    entity: { type: row.entityType, id: row.entityId, label: record.label, exists: true, archived: false, link: null },
  };
  if (rule.headline) return `${rule.headline}: ${record.label}`;
  // "Updated lead" becomes "updated lead: Nyambura Githinji"; "Moved deal to Won" becomes "moved deal to Won: Acme".
  const text = actionLabel(item);
  const known = text.toLowerCase().includes(entityLabel(row.entityType).toLowerCase());
  return `${lcfirst(text)}${known ? "" : ` ${entityLabel(row.entityType).toLowerCase()}`}: ${record.label}`;
}

/** Called by `recordAuditEvent` after the row is written. Tells every other Management member; never throws. */
export async function notifyFromAuditEvent(input: AuditEventRow): Promise<void> {
  try {
    if (!input.organizationId || !input.actorMembershipId || !isNotifiableAuditAction(input.action)) return;
    const row = { ...input, organizationId: input.organizationId };
    const rule = RULES[row.action]!;
    // A lead made with an owner other than the creator audits an owner change as part of the creation; the creation alert covers it.
    if (asRecord(row.metadata).on === "create") return;
    const record = await recordFor(row);
    if (!record) return;
    await emitTeamActivity(
      {
        organizationId: row.organizationId,
        eventKey: rule.eventKey,
        actorMembershipId: row.actorMembershipId,
        entityType: record.entityType,
        entityId: record.entityId,
        label: record.label,
        route: record.route,
        coalesce: true,
        detail: { headline: headlineFor(row, rule, record), summary: await summaryFor(row, record), at: row.createdAt.toISOString(), auditEventId: row.id },
      },
      row.createdAt,
    );
  } catch (err) {
    logger.error({ err, organizationId: input.organizationId, action: input.action }, "Audit alert failed");
  }
}
