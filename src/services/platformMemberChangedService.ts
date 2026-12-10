import { adminDb } from "../db/adminClient";
import { recordAuditEvent } from "../repositories/auditEvents";
import { invalidateMeContext } from "./meContextCache";
import { EventRejectedError } from "./platformEventsService";
import { organizationForTenant } from "./platformLinkService";
import { ADMIN_ROLE_KEY, memberChanged } from "./platformMembersService";

/**
 * The company Admin level (ERP PORTAL_CONTRACT.md 11.1): `platform.member.changed` says whether someone is an admin
 * of the company (is_admin: true for an Owner or a company Admin, who are admins in every product the company has).
 *
 * - is_admin true (and the person is active in the company): their CRM membership becomes Management. When it wasn't
 *   Management already, CRM remembers that the company level gave it (admin_from_company) and the role it replaced.
 *   Management given inside CRM is left as it is (and stays CRM's own).
 * - is_admin false, or they left the company: only Management the company level gave is taken away, back to the role
 *   it replaced (Sales when there was none: they joined as an admin at switch-on). Never the last active Management
 *   member: that one stays Management (logged) so the organisation is never without an admin.
 * - Only people already in the CRM organisation are changed; nobody is added or removed here. Unknown fields are
 *   ignored. Every step checks what is there first, so a repeat changes nothing.
 */

export const MEMBER_CHANGED = "platform.member.changed";
/** The role a company-made admin goes back to when CRM doesn't know an earlier one. */
export const DEMOTED_ROLE_KEY = "SALES";

export interface MemberChangedEvent {
  tenantId: string;
  sub: string;
  status: string;
  isAdmin: boolean;
  occurredAt: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function parseOccurredAt(v: unknown): Date | null {
  const raw = str(v);
  if (!raw || !ISO_TIMESTAMP.test(raw)) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The event from the platform's body ({ event: {...} }), checked. Throws EventRejectedError. */
export function parseMemberChanged(body: unknown): MemberChangedEvent {
  const event = (body as { event?: Record<string, unknown> } | null)?.event;
  if (!event || typeof event !== "object") throw new EventRejectedError("Not a platform event.");
  if (event.type !== MEMBER_CHANGED) throw new EventRejectedError(`Not ${MEMBER_CHANGED}.`);
  const tenantId = str(event.platform_tenant_id) ?? str(event.tenant_id);
  if (!tenantId || !UUID.test(tenantId)) throw new EventRejectedError("platform_tenant_id is missing.");
  const data = (event.data ?? {}) as Record<string, unknown>;
  const sub = str(data.user_sub);
  if (!sub) throw new EventRejectedError("user_sub is missing.");
  const occurredAt = parseOccurredAt(event.occurred_at);
  // Required: without it a late, older event could undo a newer one.
  if (!occurredAt) throw new EventRejectedError("occurred_at is missing or not an ISO timestamp.");
  const role = str(data.role);
  let isAdmin: boolean;
  if (typeof data.is_admin === "boolean") {
    // Explicit is_admin is authoritative: never let role/is_owner override is_admin: false.
    isAdmin = data.is_admin;
  } else if (data.is_admin !== undefined) {
    throw new EventRejectedError("is_admin must be a boolean.");
  } else if (typeof data.is_owner === "boolean" || role !== null) {
    // Older sender fallback when is_admin is omitted.
    isAdmin = data.is_owner === true || role === "owner" || role === "admin";
  } else {
    throw new EventRejectedError("is_admin is missing.");
  }
  return { tenantId, sub, status: str(data.status) ?? "active", isAdmin, occurredAt };
}

export type MemberChangedResult =
  | "no_organization"
  | "not_in_organization"
  | "stale"
  | "promoted"
  | "demoted"
  | "kept_last_admin"
  | "unchanged";

/** Order of two events for one membership: occurred_at, then delivery id for the same instant (a repeat is never newer). */
export function isNewer(at: Date, deliveryId: string, prevAt: Date | null, prevDeliveryId: string | null): boolean {
  if (!prevAt) return true;
  if (at.getTime() !== prevAt.getTime()) return at.getTime() > prevAt.getTime();
  return prevDeliveryId === null ? true : deliveryId > prevDeliveryId;
}

export async function applyMemberChanged(e: MemberChangedEvent, deliveryId: string): Promise<{ result: MemberChangedResult; organizationId?: string }> {
  const organizationId = await organizationForTenant(e.tenantId);
  if (!organizationId) return { result: "no_organization" };
  const user = await adminDb.user.findUnique({ where: { identitySub: e.sub }, select: { id: true } });
  if (!user) return { result: "not_in_organization", organizationId };
  const wantAdmin = e.isAdmin && e.status === "active";
  const at = e.occurredAt;
  const stamp = { companyAdminAt: at, companyAdminDeliveryId: deliveryId };

  const outcome = await adminDb.$transaction(async (tx) => {
    // one change at a time per organisation, so two demotions can't both pass the last-admin check
    await tx.$executeRaw`SELECT 1 FROM organizations WHERE id = ${organizationId} FOR UPDATE`;
    const m = await tx.membership.findUnique({
      where: { organizationId_userId: { organizationId, userId: user.id } },
      select: {
        id: true,
        status: true,
        roleId: true,
        adminFromCompany: true,
        roleBeforeCompanyAdminId: true,
        companyAdminAt: true,
        companyAdminDeliveryId: true,
        role: { select: { key: true } },
      },
    });
    if (!m || m.status === "REMOVED") return { result: "not_in_organization" as const };
    if (!isNewer(at, deliveryId, m.companyAdminAt, m.companyAdminDeliveryId)) {
      return { result: "stale" as const };
    }
    const isManagement = m.role.key === ADMIN_ROLE_KEY;

    if (wantAdmin) {
      if (isManagement) {
        await tx.membership.update({ where: { id: m.id }, data: stamp });
        return { result: "unchanged" as const };
      }
      if (m.status !== "ACTIVE") {
        // An invited (PENDING) or inactive membership becomes Management only once accepted (the next event, or the backfill, does it then).
        await tx.membership.update({ where: { id: m.id }, data: stamp });
        return { result: "unchanged" as const };
      }
      const management = await tx.role.findUniqueOrThrow({ where: { key: ADMIN_ROLE_KEY }, select: { id: true } });
      await tx.membership.update({
        where: { id: m.id },
        data: { roleId: management.id, adminFromCompany: true, roleBeforeCompanyAdminId: m.roleId, ...stamp },
      });
      return { result: "promoted" as const, membershipId: m.id, from: m.role.key, to: ADMIN_ROLE_KEY };
    }

    if (!m.adminFromCompany) {
      await tx.membership.update({ where: { id: m.id }, data: stamp });
      return { result: "unchanged" as const };
    }
    if (!isManagement) {
      // the flag outlived the role (it shouldn't): just clear it
      await tx.membership.update({
        where: { id: m.id },
        data: { adminFromCompany: false, roleBeforeCompanyAdminId: null, ...stamp },
      });
      return { result: "unchanged" as const };
    }
    if (m.status === "ACTIVE") {
      const others = await tx.membership.count({
        where: { organizationId, status: "ACTIVE", role: { key: ADMIN_ROLE_KEY }, id: { not: m.id } },
      });
      if (others === 0) {
        await tx.membership.update({ where: { id: m.id }, data: stamp });
        return { result: "kept_last_admin" as const, membershipId: m.id };
      }
    }
    const back =
      (m.roleBeforeCompanyAdminId &&
        (await tx.role.findUnique({ where: { id: m.roleBeforeCompanyAdminId }, select: { id: true, key: true } }))) ||
      (await tx.role.findUniqueOrThrow({ where: { key: DEMOTED_ROLE_KEY }, select: { id: true, key: true } }));
    const to = back.key === ADMIN_ROLE_KEY ? await tx.role.findUniqueOrThrow({ where: { key: DEMOTED_ROLE_KEY }, select: { id: true, key: true } }) : back;
    await tx.membership.update({
      where: { id: m.id },
      data: { roleId: to.id, adminFromCompany: false, roleBeforeCompanyAdminId: null, ...stamp },
    });
    return { result: "demoted" as const, membershipId: m.id, from: ADMIN_ROLE_KEY, to: to.key };
  });

  if (outcome.result === "kept_last_admin") {
    console.error("[platform events] company admin rights not taken away: they are the organisation's last active Management member");
  }
  if (outcome.result === "promoted" || outcome.result === "demoted") {
    await recordAuditEvent({
      organizationId,
      action: "membership.role_changed",
      entityType: "Membership",
      entityId: outcome.membershipId,
      previousValue: { roleKey: outcome.from },
      newValue: { roleKey: outcome.to },
      metadata: { via: "figbloom-platform", reason: outcome.result === "promoted" ? "company_admin" : "company_admin_removed" },
    });
    invalidateMeContext({ organizationId });
    // Never report back as active when the platform told us the person was removed/suspended at company level.
    if (e.status === "active") {
      await memberChanged(organizationId, user.id);
    }
  }
  return { result: outcome.result, organizationId };
}
