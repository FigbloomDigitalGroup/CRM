/**
 * Audit history page: the plain wording. Pure functions, so "what the table says" is a unit test. An audit event holds an action key such as
 * `lead.updated`, the record it touched and its values before and after (what the reader may not see arrives blank from the API, so nothing is masked here).
 */

export interface AuditEventItem {
  id: string;
  at: string;
  action: string;
  actor: { membershipId: string | null; name: string; email: string | null; roleKey: string | null };
  entity: { type: string; id: string | null; label: string | null; exists: boolean; archived: boolean; link: { path: string } | null };
  previousValue: unknown;
  newValue: unknown;
  metadata: unknown;
}

export interface Change {
  field: string;
  before: string | null;
  after: string | null;
  /** True where only "edited" is said (long free text). */
  edited?: boolean;
  /** True where both sides are ids the screen cannot name, so only "changed" is said. */
  changed?: boolean;
}

/** The lookups the lead screens already have (statuses, sources, services, members); a field that is not resolvable says "changed". */
export interface Resolve {
  status?: (id: string) => string | undefined;
  source?: (id: string) => string | undefined;
  service?: (id: string) => string | undefined;
  member?: (id: string) => string | undefined;
  dateTime: (iso: string) => string;
}

export const words = (s: string) => s.replace(/[._]/g, " ").replace(/\s+/g, " ").trim().replace(/^\w/, (c) => c.toUpperCase());
const lower = (s: string) => s.toLowerCase();
/** `nextFollowUpAt` to "Next follow up". */
const fromCamel = (s: string) => words(s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/\bAt$/, "").replace(/ Id$/, "")).trim();

export const ENTITY_LABEL: Record<string, string> = {
  Lead: "Lead",
  Deal: "Deal",
  Company: "Company",
  Contact: "Contact",
  Task: "Task",
  Quote: "Quote",
  Invoice: "Invoice",
  Membership: "Team member",
  RecurringService: "Renewal",
  AuditLog: "Audit log",
};
export const entityLabel = (type: string) => ENTITY_LABEL[type] ?? words(type.replace(/([a-z0-9])([A-Z])/g, "$1 $2"));

const VERB: Record<string, string> = {
  created: "Created",
  updated: "Updated",
  archived: "Archived",
  restored: "Restored",
  deleted: "Deleted",
  merged: "Merged",
  merged_from: "Merged a duplicate into",
  owner_reassigned: "Changed the owner of",
  outcome_changed: "Changed the outcome of",
  moved: "Moved",
  converted: "Converted",
  exported: "Exported",
  imported: "Imported",
  sent: "Sent",
  approved: "Approved",
  voided: "Voided",
};

/** "Updated lead", "Created task", "Moved deal to Won". */
export function actionLabel(item: Pick<AuditEventItem, "action" | "entity" | "newValue">): string {
  const dot = item.action.indexOf(".");
  const rest = dot >= 0 ? item.action.slice(dot + 1) : item.action;
  const noun = lower(entityLabel(item.entity.type));
  const after = item.newValue && typeof item.newValue === "object" ? (item.newValue as Record<string, unknown>) : {};
  if (item.action === "deal.moved" && typeof after.stage === "string") return `Moved deal to ${after.stage}`;
  if (item.action === "deal.outcome_changed" && typeof after.outcome === "string") return `Marked deal ${lower(after.outcome)}`;
  const verb = VERB[rest];
  return verb ? `${verb} ${noun}` : words(item.action);
}

const FIELD: Record<string, string> = {
  leadStatusId: "Status",
  leadSourceId: "Source",
  temperature: "Temperature",
  lostReasonId: "Lost reason",
  companyId: "Company",
  contactId: "Contact",
  nextFollowUpAt: "Next follow-up",
  serviceInterestId: "Service",
  ownerMembershipId: "Owner",
  pipelineStageId: "Stage",
  dueAt: "Due",
  title: "Title",
  status: "Status",
  name: "Name",
};

/** Keys that change on every save and say nothing a person would look for. */
const NOISE = new Set(["id", "updatedAt", "createdAt", "organizationId", "version", "archivedAt"]);
const LONG_TEXT = new Set(["notes", "description"]);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function show(key: string, value: unknown, r: Resolve): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (ISO.test(value)) return r.dateTime(value);
    if (key === "leadStatusId") return r.status?.(value) ?? "changed";
    if (key === "leadSourceId") return r.source?.(value) ?? "changed";
    if (key === "serviceInterestId") return r.service?.(value) ?? "changed";
    if (key === "ownerMembershipId") return r.member?.(value) ?? "another team member";
    if (/Id$/.test(key)) return "changed";
    // WARM and HOT read as Warm and Hot.
    if (/^[A-Z][A-Z_]+$/.test(value)) return words(value.toLowerCase());
    return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  }
  return "changed";
}

/** What changed, one entry per field: "Temperature Warm → Hot", "Next follow-up 27 Nov 2026, 9:00 AM → 3 Dec 2026, 9:00 AM", "Notes edited". */
export function changesOf(item: Pick<AuditEventItem, "previousValue" | "newValue">, r: Resolve): Change[] {
  const before = item.previousValue && typeof item.previousValue === "object" && !Array.isArray(item.previousValue) ? (item.previousValue as Record<string, unknown>) : {};
  const after = item.newValue && typeof item.newValue === "object" && !Array.isArray(item.newValue) ? (item.newValue as Record<string, unknown>) : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !NOISE.has(k));
  const out: Change[] = [];
  for (const k of keys) {
    const field = FIELD[k] ?? fromCamel(k);
    if (LONG_TEXT.has(k)) {
      // Long free text: the row only says it was edited (the trail keeps just the start of it; the details drawer shows that).
      if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) out.push({ field, before: null, after: null, edited: true });
      continue;
    }
    // Equal raw values are no change; a change between two ids the screen cannot name still counts, and says only that it changed.
    if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
    const b = show(k, before[k], r);
    const a = show(k, after[k], r);
    out.push(b === "changed" && a === "changed" ? { field, before: null, after: null, changed: true } : { field, before: b, after: a });
  }
  return out;
}

/** One line for a change, as the table prints it. */
export function changeText(c: Change): string {
  if (c.edited) return `${c.field} edited`;
  if (c.changed) return `${c.field} changed`;
  if (c.before === null) return `${c.field}: ${c.after ?? "none"}`;
  return `${c.field} ${c.before} → ${c.after ?? "none"}`;
}

/** The scalar values of an event's metadata, for the details drawer (source, reason, counts); nested data is not listed. */
export function metadataEntries(meta: unknown): { key: string; value: string }[] {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return [];
  return Object.entries(meta as Record<string, unknown>)
    .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
    .map(([k, v]) => ({ key: fromCamel(k) || words(k), value: String(v) }));
}

/**
 * "Filter what I can see": the kinds of entry a person can hide from their own view of the page. Every event belongs to exactly one kind
 * (sign-ins first, by action; then by the record's type; anything else is "Other"), so a hidden kind never leaves an event unaccounted for.
 */
export const AUDIT_KINDS = [
  { key: "signins", label: "Sign-ins and sign-outs", hint: "Auth login, logout" },
  { key: "leads", label: "Leads", hint: "" },
  { key: "deals", label: "Deals", hint: "" },
  { key: "companies", label: "Companies", hint: "" },
  { key: "contacts", label: "Contacts", hint: "" },
  { key: "tasks", label: "Tasks", hint: "" },
  { key: "billing", label: "Quotes and invoices", hint: "" },
  { key: "team", label: "Team and settings", hint: "Members, roles, organisation settings" },
  { key: "other", label: "Other", hint: "Everything else" },
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number]["key"];

const KIND_BY_TYPE: Record<string, AuditKind> = {
  Lead: "leads",
  Deal: "deals",
  Company: "companies",
  Contact: "contacts",
  Task: "tasks",
  Quote: "billing",
  Invoice: "billing",
  Membership: "team",
  Role: "team",
  Organization: "team",
  Organisation: "team",
  OrganizationSettings: "team",
  Invitation: "team",
};

export function kindOf(item: Pick<AuditEventItem, "action" | "entity">): AuditKind {
  const prefix = item.action.split(".")[0] ?? "";
  if (prefix === "auth") return "signins";
  const byType = KIND_BY_TYPE[item.entity.type];
  if (byType) return byType;
  if (["membership", "role", "organization", "organisation", "settings", "invitation"].includes(prefix)) return "team";
  return "other";
}

/** The search box: matches the visible text of a row. */
export function rowMatches(item: AuditEventItem, text: string, changes: Change[]): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const hay = [item.actor.name, item.actor.roleKey ?? "", actionLabel(item), item.action, entityLabel(item.entity.type), item.entity.label ?? "", ...changes.map(changeText)].join(" ").toLowerCase();
  return hay.includes(q);
}
