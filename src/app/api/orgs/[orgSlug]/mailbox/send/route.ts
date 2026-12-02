import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { z } from "zod";
import { sendFromMailbox } from "@/services/mailboxService";

// Sends from the person's own mailbox. JSON with base64 attachments (3 MB of files; Vercel refuses bodies over 4.5 MB).
export async function POST(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return sendFromMailbox(ctx, await parseJsonBody(request, z.record(z.string(), z.unknown())));
  });
}
