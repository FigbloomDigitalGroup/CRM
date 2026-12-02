import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { NextResponse } from "next/server";
import { readMessage } from "@/services/mailboxService";

// One email: headers, text, html, attachments. Marks it read. Never cached.
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    const q = new URL(request.url).searchParams;
    const result = await readMessage(ctx, { folder: q.get("folder") ?? undefined, uid: q.get("uid") ?? undefined });
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  });
}
