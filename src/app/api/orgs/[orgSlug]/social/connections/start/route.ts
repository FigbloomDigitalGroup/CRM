import { z } from "zod";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { resolveRequestContext } from "@/auth/requestContext";
import { startSocialConnection } from "@/services/socialConnectionService";

const StartSchema = z.strictObject({ provider: z.enum(["INSTAGRAM", "FACEBOOK", "TIKTOK"]) });

// Begins connecting an Instagram, Facebook or TikTok account: returns the network's sign-in address. Needs social.publish.
export async function POST(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const { orgSlug } = await params;
    const ctx = await resolveRequestContext(orgSlug);
    return startSocialConnection(ctx, await parseJsonBody(request, StartSchema));
  });
}
