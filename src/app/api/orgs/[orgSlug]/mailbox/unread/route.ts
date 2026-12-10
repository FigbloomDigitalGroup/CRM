import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { NextResponse } from "next/server";
import { unreadCount } from "@/services/mailboxService";

// INBOX's unread count, for the badge.
export async function GET(_request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    return NextResponse.json(await unreadCount(ctx), { headers: { "cache-control": "no-store" } });
  });
}
