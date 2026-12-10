import { NextResponse } from "next/server";
import { z } from "zod";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { parseJsonBody, parseQueryParams } from "@/app/api/_lib/validation";
import { createOrganizationFromConsole, listOrganizationSummaries } from "@/services/platformConsoleService";
import { consoleGate } from "../_console";

export const dynamic = "force-dynamic";

/**
 * Two callers share this address, told apart by the header that only one of them sends:
 *  - Figbloom's console, a server that sends `x-platform-secret` (ERP/CRM_PLATFORM_CONTRACT.md), gets every CRM
 *    organisation and can create one;
 *  - a platform identity signed in to CRM's own console (a session, no secret header) gets the counts view (PL2, FIG-1136)
 *    and can provision an organisation (PL3).
 */
const fromFigbloomConsole = (request: Request) => request.headers.has("x-platform-secret");

const ListQuery = z.object({
  q: z.string().optional(),
  status: z.string().optional(),
  createdFrom: z.coerce.date().optional(),
  createdTo: z.coerce.date().optional(),
  sort: z.enum(["name", "createdAt", "members", "status"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().optional(),
  pageSize: z.coerce.number().int().optional(),
});

/** Organisations: the console's summaries, or CRM's own console list with operational counts only (numbers, no records or values). */
export async function GET(request: Request) {
  return handleRoute(async () => {
    if (fromFigbloomConsole(request)) {
      const closed = consoleGate(request);
      if (closed) return closed;
      return { organizations: await listOrganizationSummaries() };
    }
    // CRM's own console: loaded only for its callers, so Figbloom's console path stays light.
    const { requirePlatformApi } = await import("@/app/api/platform/_lib/platformRoute");
    const { listOrganizations } = await import("@/services/platformOrganizationService");
    await requirePlatformApi("platform.organizations.view");
    return listOrganizations(parseQueryParams(new URL(request.url).searchParams, ListQuery));
  });
}

const ProvisionBody = z.strictObject({
  name: z.string({ error: "Name is required." }),
  slug: z.string({ error: "Slug is required." }),
  ownerName: z.string({ error: "The first Management user's name is required." }),
  ownerEmail: z.string({ error: "The first Management user's email is required." }),
});

const CreateFromConsoleSchema = z.object({
  name: z.string(),
  slug: z.string().optional(),
  adminName: z.string(),
  adminEmail: z.string(),
  staffEmail: z.string(),
});

/** Create an organisation: from Figbloom's console for a customer, or provisioned in CRM's own console (seeded defaults, first Management invite; honours Idempotency-Key; audited). */
export async function POST(request: Request) {
  return handleRoute(async () => {
    if (fromFigbloomConsole(request)) {
      const closed = consoleGate(request);
      if (closed) return closed;
      const body = await parseJsonBody(request, CreateFromConsoleSchema);
      const organization = await createOrganizationFromConsole(body);
      return NextResponse.json({ organization }, { status: 201 });
    }
    const { requirePlatformApi } = await import("@/app/api/platform/_lib/platformRoute");
    const { provisionPlatformOrganization } = await import("@/services/platformOrganizationService");
    const platform = await requirePlatformApi("platform.organizations.provision");
    const body = await parseJsonBody(request, ProvisionBody);
    const done = await provisionPlatformOrganization(platform, body, {
      idempotencyKey: request.headers.get("idempotency-key"),
      requestId: request.headers.get("x-request-id"),
    });
    return NextResponse.json(done, { status: done.replayed ? 200 : 201, headers: done.replayed ? { "Idempotent-Replayed": "true" } : undefined });
  });
}
