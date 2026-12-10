import { adminDb } from "../db/adminClient";
import { organizationForTenant } from "./platformLinkService";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `?figbloom_company=<platform company id>` (ERP PORTAL_CONTRACT.md 5.2): the slug of the CRM organisation linked to
 * that platform company, when the person has an active membership there; otherwise null (the caller does what it did
 * before). Never a way into an organisation the person isn't in: each page still checks the membership itself.
 */
export async function organizationSlugForFigbloomCompany(userId: string, tenantId: string): Promise<string | null> {
  const id = tenantId.trim();
  if (!UUID.test(id)) return null;
  const organizationId = await organizationForTenant(id);
  if (!organizationId) return null;
  const membership = await adminDb.membership.findFirst({
    where: { userId, organizationId, status: "ACTIVE" },
    select: { organization: { select: { slug: true } } },
  });
  return membership?.organization.slug ?? null;
}
