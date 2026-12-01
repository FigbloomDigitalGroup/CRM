import { Prisma } from "@prisma/client";
import { withOrgContext } from "../db/orgScopedClient";

export interface RecordAuditEventInput {
  organizationId: string;
  actorMembershipId?: string;
  actorUserId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  previousValue?: Prisma.InputJsonValue;
  newValue?: Prisma.InputJsonValue;
  metadata?: Prisma.InputJsonValue;
}

/**
 * Audit events are append-only: the `figbloom_app` role has UPDATE/DELETE
 * revoked on this table at the database level (see
 * prisma/migrations/*_tenant_integrity_and_rls), so this function only ever
 * needs (and only ever should) call `create`.
 */
export async function recordAuditEvent(input: RecordAuditEventInput) {
  const created = await withOrgContext(input.organizationId, (tx) =>
    tx.auditEvent.create({
      data: {
        organizationId: input.organizationId,
        actorMembershipId: input.actorMembershipId,
        actorUserId: input.actorUserId,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        previousValue: input.previousValue,
        newValue: input.newValue,
        metadata: input.metadata,
      },
    }),
  );
  // The same event tells Management (never for sign-in, sign-out or other auth events; see auditNotifier). Loaded on demand so this
  // low-level repository does not import the notification services at start-up; the notifier never throws.
  if (input.actorMembershipId) {
    try {
      const { notifyFromAuditEvent, isNotifiableAuditAction } = await import("../services/auditNotifier");
      if (isNotifiableAuditAction(input.action)) await notifyFromAuditEvent(created);
    } catch {
      // an alert must never fail the change that raised it
    }
  }
  return created;
}

export async function listAuditEventsForEntity(
  organizationId: string,
  entityType: string,
  entityId: string,
) {
  return withOrgContext(organizationId, (tx) =>
    tx.auditEvent.findMany({
      where: { organizationId, entityType, entityId },
      orderBy: { createdAt: "asc" },
    }),
  );
}

/**
 * The newest audit event of each entity in `entityIds`, in ONE query (the leads list shows "Last updated · who" for a whole page).
 * An entity with no event is simply absent from the map. Runs inside the organisation's RLS context and filters by organisation too.
 */
export async function latestAuditEventsForEntities(organizationId: string, entityType: string, entityIds: string[]) {
  const latest = new Map<string, { createdAt: Date; actorMembershipId: string | null }>();
  if (entityIds.length === 0) return latest;
  const rows = await withOrgContext(organizationId, (tx) =>
    tx.auditEvent.findMany({
      where: { organizationId, entityType, entityId: { in: entityIds } },
      orderBy: [{ entityId: "asc" }, { createdAt: "desc" }],
      distinct: ["entityId"],
      select: { entityId: true, createdAt: true, actorMembershipId: true },
    }),
  );
  for (const row of rows) if (row.entityId) latest.set(row.entityId, { createdAt: row.createdAt, actorMembershipId: row.actorMembershipId });
  return latest;
}
