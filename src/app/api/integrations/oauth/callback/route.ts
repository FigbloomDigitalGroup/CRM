import { NextResponse } from "next/server";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { resolveRequestContext } from "@/auth/requestContext";
import { completeConnection, organizationSlugForState } from "@/services/oauthConnectionService";
import { completeSocialConnection, isSocialState } from "@/services/socialConnectionService";
import { settingsHref } from "@/lib/settingsLinks";

// Where Google and Microsoft send the person back (FIG-1153). The one fixed redirect address registered with the providers: the
// organisation is found from the one-time `state`, the session must be the one that started the connection, then the person
// lands back on Settings. A refusal is the usual error envelope.
export async function GET(request: Request) {
  return handleRoute(async () => {
    const url = new URL(request.url);
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    const slug = await organizationSlugForState(state);
    // An unknown or used state and a provider-side denial both go through the same refusal inside the service.
    const ctx = await resolveRequestContext(slug ?? "unknown");
    if (url.searchParams.get("error") || url.searchParams.get("error_code")) {
      if (await isSocialState(ctx.organizationId, state)) return NextResponse.redirect(new URL(`/o/${slug}/social?connection=denied`, url.origin));
      return NextResponse.redirect(new URL(settingsHref(slug ?? "unknown", "connect", { connection: "denied" }), url.origin));
    }
    // A social account (Instagram, Facebook, TikTok) is finished by its own service and lands back on the Social page.
    if (await isSocialState(ctx.organizationId, state)) {
      try {
        await completeSocialConnection(ctx, { state, code });
      } catch (err) {
        const reason = err instanceof Error ? err.message : "The connection could not be finished.";
        return NextResponse.redirect(new URL(`/o/${slug}/social?connection=failed&reason=${encodeURIComponent(reason.slice(0, 200))}`, url.origin));
      }
      return NextResponse.redirect(new URL(`/o/${slug}/social?connection=connected`, url.origin));
    }
    await completeConnection(ctx, { state, code });
    return NextResponse.redirect(new URL(settingsHref(slug ?? "unknown", "connect", { connection: "connected" }), url.origin));
  });
}
