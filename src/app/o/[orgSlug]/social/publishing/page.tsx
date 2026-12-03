import { hasPermission } from "@/auth/context";
import { resolveRequestContext } from "@/auth/requestContext";
import { getSocialOverview } from "@/services/socialConnectionService";
import { SocialPublishing } from "@/ui/screens/social";

/** Social media: shows only what the connected accounts report, or the Connect prompt when none is connected. The screen explains no-access itself. */
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const ctx = await resolveRequestContext(orgSlug);
  const data = hasPermission(ctx, "social.view") ? await getSocialOverview(ctx) : null;
  return <SocialPublishing data={data} />;
}
