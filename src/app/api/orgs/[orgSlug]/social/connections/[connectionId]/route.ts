import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveRequestContext } from "@/auth/requestContext";
import { disconnectSocial } from "@/services/socialConnectionService";

// Disconnects a social account: tells the network to drop the grant, wipes the stored tokens. Needs social.publish.
export async function DELETE(_request: Request, { params }: { params: Promise<{ orgSlug: string; connectionId: string }> }) {
  return handleRoute(async () => {
    const { orgSlug, connectionId } = await params;
    const ctx = await resolveRequestContext(orgSlug);
    return disconnectSocial(ctx, connectionId);
  });
}
