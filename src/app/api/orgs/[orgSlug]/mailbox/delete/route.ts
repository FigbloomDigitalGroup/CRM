import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { z } from "zod";
import { deleteMessages } from "@/services/mailboxService";

export async function POST(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return deleteMessages(ctx, await parseJsonBody(request, z.record(z.string(), z.unknown())));
  });
}
