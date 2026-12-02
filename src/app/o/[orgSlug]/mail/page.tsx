import { resolveRequestContext } from "@/auth/requestContext";
import { MailHub } from "@/ui/screens/communication";

/** mail (V1.1): My mailbox (IMAP/SMTP) and record mail, on the real API. The screen explains no-access and the V1.1 release gate itself. */
export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  await resolveRequestContext(orgSlug);
  return <MailHub />;
}
