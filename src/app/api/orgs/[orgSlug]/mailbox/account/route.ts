import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { z } from "zod";
import { disconnectMailbox, getAccount, saveMailbox } from "@/services/mailboxService";

// "My mailbox" (IMAP/SMTP, as in Figbloom HR). Never returns the password. See docs/MY_MAILBOX.md.
const Loose = z.record(z.string(), z.unknown());

export async function GET(_request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => getAccount(await resolveGatedContext((await params).orgSlug, "communication.group")));
}
export async function PUT(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return saveMailbox(ctx, await parseJsonBody(request, Loose));
  });
}
export async function DELETE(_request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => disconnectMailbox(await resolveGatedContext((await params).orgSlug, "communication.group")));
}
