import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveRequestContext } from "@/auth/requestContext";
import { getSocialOverview } from "@/services/socialConnectionService";

// The three networks, each connected or not, and for a connected account what the network reports now. Never a token. Needs social.view.
export async function GET(_request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const { orgSlug } = await params;
    const ctx = await resolveRequestContext(orgSlug);
    return getSocialOverview(ctx);
  });
}
