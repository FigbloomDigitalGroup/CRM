import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { listFolders } from "@/services/mailboxService";

export async function GET(_request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => listFolders(await resolveGatedContext((await params).orgSlug, "communication.group")));
}
