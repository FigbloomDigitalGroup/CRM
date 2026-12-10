import { z } from "zod";
import { handleRoute } from "@/app/api/_lib/handleRoute";
import { parseJsonBody } from "@/app/api/_lib/validation";
import { resolveRequestContext } from "@/auth/requestContext";
import { publishSocialPost } from "@/services/socialConnectionService";

const PublishSchema = z.strictObject({
  connectionId: z.string().uuid(),
  text: z.string().trim().min(1).max(2200),
  /** A public picture link. Instagram needs one; Facebook posts text alone or with a picture. */
  imageUrl: z.string().url().max(2000).nullable().optional(),
});

// Posts now to a connected Instagram or Facebook account. Needs social.publish.
export async function POST(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  return handleRoute(async () => {
    const { orgSlug } = await params;
    const ctx = await resolveRequestContext(orgSlug);
    return publishSocialPost(ctx, await parseJsonBody(request, PublishSchema));
  });
}
