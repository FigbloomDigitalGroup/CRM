import { redirect } from "next/navigation";
import { getCurrentUserId } from "@/auth/requestContext";
import { organizationSlugForFigbloomCompany } from "@/services/figbloomCompanyService";
import { cookies } from "next/headers";
import { SWITCH_PAUSE_COOKIE, switchPathFor } from "@/auth/figbloom/accountSwitch";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { linkSwitchWanted } from "@/services/accountSwitchService";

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
  // the company is one of CRM's, but not this person's: switch to the account Figbloom is signed in as, once per 5
  // minutes (src/auth/figbloom/accountSwitch.ts; the switch route checks it all again)
  if (!slug && typeof company === "string") {
    const next = `/?${new URLSearchParams({ figbloom_company: company })}`;
    const jar = await cookies();
    const to = switchPathFor(next);
    if (to && (await linkSwitchWanted({ token: jar.get(SESSION_COOKIE_NAME)?.value, paused: !!jar.get(SWITCH_PAUSE_COOKIE)?.value, next }))) {
      redirect(to);
    }
  }
  redirect(`/o/${slug ?? DEFAULT_ORG_SLUG}`);
}
