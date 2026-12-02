import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { listMessages } from "@/services/mailboxService";

export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    const q = new URL(request.url).searchParams;
    return listMessages(ctx, { folder: q.get("folder") ?? undefined, page: q.get("page") ?? undefined });
  });
}
