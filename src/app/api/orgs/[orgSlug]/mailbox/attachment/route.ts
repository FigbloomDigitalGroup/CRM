import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { NextResponse } from "next/server";
import { openAttachment } from "@/services/mailboxService";

// One attachment, always as a download (a file from an email could be a web page).
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    const q = new URL(request.url).searchParams;
    const file = await openAttachment(ctx, { folder: q.get("folder") ?? undefined, uid: q.get("uid") ?? undefined, part: q.get("part") ?? undefined });
    return new NextResponse(file.body, {
      status: 200,
      headers: { "content-type": "application/octet-stream", "content-disposition": file.disposition, "x-content-type-options": "nosniff", "cache-control": "no-store" },
    });
  });
}
