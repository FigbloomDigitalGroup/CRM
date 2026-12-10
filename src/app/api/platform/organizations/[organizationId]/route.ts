import { handleRoute } from "@/app/api/_lib/handleRoute";
import { NotFoundError } from "@/auth/errors";
import { requirePlatformApi } from "@/app/api/platform/_lib/platformRoute";
import { getOrganizationSummary } from "@/services/platformConsoleService";
import { getOrganizationDetail } from "@/services/platformOrganizationService";
import { consoleGate } from "../../_console";

export const dynamic = "force-dynamic";

/**
 * One organisation. Two callers share this address, told apart by the header only one of them sends (see ../route.ts):
 * Figbloom's console (`x-platform-secret`) gets the summary it reads; a platform identity signed in to CRM's own console
 * gets PL4: operational counts, owner contact, lifecycle trail, data requests, recent audit. No customer data. FIG-1136.
 */
export async function GET(request: Request, { params }: { params: Promise<{ organizationId: string }> }) {
  return handleRoute(async () => {
    if (request.headers.has("x-platform-secret")) {
      const closed = consoleGate(request);
      if (closed) return closed;
      const { organizationId: id } = await params;
      return { organization: await getOrganizationSummary(id) };
    }
    await requirePlatformApi("platform.organizations.view");
    const { organizationId } = await params;
    const detail = await getOrganizationDetail(organizationId);
    if (!detail) throw new NotFoundError("Organization", organizationId);
    return detail;
  });
}
