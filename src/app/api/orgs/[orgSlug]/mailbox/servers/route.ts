import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { discoverServers } from "@/services/mailboxService";

// Where an address's mail is read and sent (a big provider, mail.<domain>, or the domain's own mail server).
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return discoverServers(ctx, new URL(request.url).searchParams.get("email") ?? "");
  });
}
