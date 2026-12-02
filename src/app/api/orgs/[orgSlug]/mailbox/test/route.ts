import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { z } from "zod";
import { testMailbox } from "@/services/mailboxService";

// Tries these settings (read, then send). Nothing is saved.
export async function POST(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return testMailbox(ctx, await parseJsonBody(request, z.record(z.string(), z.unknown())));
  });
}
