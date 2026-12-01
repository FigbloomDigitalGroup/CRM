import { resolveRequestContext } from "@/auth/requestContext";
import { AuditHistoryScreen } from "@/ui/screens/audit/AuditHistoryScreen";

/**
 * Audit history: every change made in the organisation, for Management. The page is only the frame; the screen shows the explained no-access
 * state to anyone without `audit.view`, and the audit API refuses the same people on its own.
 */
export default async function AuditHistoryPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  await resolveRequestContext(orgSlug); // a person outside the organisation is turned away here
  return <AuditHistoryScreen />;
}
