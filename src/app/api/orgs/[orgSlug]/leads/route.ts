import { findOrAddServiceForLead } from "@/services/referenceAdminService";
import { customFieldFilters } from "@/app/api/_lib/pageQuery";
import { buildCustomFieldWhere } from "@/services/customFieldService";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { pageQueryShape, toPageRequest } from "@/app/api/_lib/pageQuery";
import { parseJsonBody, parseQueryParams } from "@/app/api/_lib/validation";
import {
  CreateLeadBodySchema,
  CreateLeadResponseSchema,
  LEAD_SORTS,
  ListLeadsQuerySchema,
  ListLeadsResponseSchema,
  toLeadDto,
} from "@/api/dto/leads";
import { respond } from "@/api/respond";
import { resolveRequestContext } from "@/auth/requestContext";
import { withIdempotency } from "@/lib/idempotency";
import { parseSort } from "@/lib/listQuery";
import { lastUpdatesForLeads, listLeadsPage } from "@/services/leadService";
import { createLeadFromForm } from "@/services/leadIntakeService";

// Reference implementation of the API conventions (FIG-1014, B0.06): schemas
// in `src/api/dto/leads.ts`, standard list query, checked response, standard
// error envelope, idempotent create. See `docs/API_CONVENTIONS.md`.

export async function GET(
  request: Request,
  { params }: { params: Promise<{ orgSlug: string }> },
) {
  return handleRoute(async () => {
    const { orgSlug } = await params;
    const ctx = await resolveRequestContext(orgSlug);
    const { searchParams } = new URL(request.url);
    const customFieldClauses = await buildCustomFieldWhere(ctx.organizationId, "LEAD", customFieldFilters(searchParams));
    const query = parseQueryParams(
      searchParams,
      ListLeadsQuerySchema.extend(pageQueryShape),
    );
    const page = await listLeadsPage(
      ctx,
      {
        query: query.q,
        ownerMembershipId: query.ownerMembershipId,
        leadStatusId: query.leadStatusId,
        leadSourceId: query.leadSourceId,
        temperature: query.temperature,
        includeArchived: query.includeArchived === "true",
        archivedOnly: query.archivedOnly === "true",
        customFieldClauses,
        tagIds: query.tagId ? query.tagId.split(",").filter(Boolean) : undefined,
        sort: parseSort(query.sort, LEAD_SORTS),
      },
      toPageRequest(query),
    );
    // "Last updated by": one lookup for the whole page, only for people who may read the audit trail.
    const lastUpdates = await lastUpdatesForLeads(ctx, page.items.map((lead) => lead.id));
    return respond(ListLeadsResponseSchema, {
      ...page,
      items: page.items.map((lead) => {
        const last = lastUpdates.get(lead.id);
        return { ...toLeadDto(ctx, lead), ...(last ? { lastUpdate: { at: last.at, byMembershipId: last.byMembershipId } } : {}) };
      }),
    });
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ orgSlug: string }> },
) {
  return handleRoute(async () => {
    const { orgSlug } = await params;
    const ctx = await resolveRequestContext(orgSlug);
    const { serviceInterestName, ...parsed } = await parseJsonBody(request, CreateLeadBodySchema);
    const body = serviceInterestName?.trim() && !parsed.serviceInterestId ? { ...parsed, serviceInterestId: await findOrAddServiceForLead(ctx, serviceInterestName) } : parsed;
    return withIdempotency(ctx, request, body, async () =>
      respond(CreateLeadResponseSchema, await createLeadFromForm(ctx, body)),
    );
  });
}
