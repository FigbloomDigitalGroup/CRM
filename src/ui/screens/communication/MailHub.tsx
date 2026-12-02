"use client";

import { Tabs } from "../../components/overlays";
import { useMember } from "../../data/member";
import { MailWorkspace } from "./MailWorkspace";
import { MyMailbox } from "./mailbox/MyMailbox";

/**
 * The Mail page: "My mailbox" (the person's own IMAP/SMTP mailbox, like Figbloom HR's mail, docs/MY_MAILBOX.md) and "Record mail" (email logged on
 * leads, deals and companies through a connected Google or Microsoft account, docs/MAIL_AND_CALENDAR_SYNC.md). Someone without `mail.use` gets
 * the explained no-access screen of the record mail.
 */
export function MailHub() {
  const { can } = useMember();
  if (!can("mail.use")) return <MailWorkspace />;
  return (
    <div className="fb-comm">
      <div className="fb-comm__head">
        <div>
          <h1 className="fb-comm__title">Mail</h1>
          <p className="fb-comm__sub">Read and send from your own mailbox, and keep customer email on the record it is about.</p>
        </div>
      </div>
      <Tabs
        label="Mail"
        tabs={[
          { id: "mine", label: "My mailbox", panel: <MyMailbox enabled /> },
          { id: "records", label: "Record mail", panel: <MailWorkspace /> },
        ]}
      />
    </div>
  );
}
