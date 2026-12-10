import { z } from "zod";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { logMessageOnRecord } from "@/services/mailboxService";

// Logs one email from the person's own mailbox on a lead, deal, company or contact (their choice; logged once).
export async function POST(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return logMessageOnRecord(ctx, await parseJsonBody(request, z.record(z.string(), z.unknown())));
  });
}
