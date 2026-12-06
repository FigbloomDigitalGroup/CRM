import { redirect } from "next/navigation";
import { getCurrentUserId } from "@/auth/requestContext";
import { organizationSlugForFigbloomCompany } from "@/services/figbloomCompanyService";

// V1 has exactly one organization (FigBloom itself), so this skips
// straight to it rather than building an organization picker nothing needs yet.
const DEFAULT_ORG_SLUG = "figbloom";

export default async function RootPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const userId = await getCurrentUserId();
  if (!userId) redirect("/login");
  // a link from the ERP portal or the Figbloom bar names the platform company (ERP PORTAL_CONTRACT.md 5.2): open that
  // organisation when the person is in it; otherwise the default, as before
  const company = (await searchParams).figbloom_company;
  const slug = typeof company === "string" ? await organizationSlugForFigbloomCompany(userId, company) : null;
  redirect(`/o/${slug ?? DEFAULT_ORG_SLUG}`);
}
