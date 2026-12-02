import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveGatedContext } from "@/app/api/_lib/gatedContext";
import { NextResponse } from "next/server";
import { searchMessages } from "@/services/mailboxService";

export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const ctx = await resolveGatedContext((await params).orgSlug, "communication.group");
    const result = await searchMessages(ctx, Object.fromEntries(new URL(request.url).searchParams));
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  });
}
