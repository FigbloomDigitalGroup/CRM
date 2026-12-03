"use client";

import { useMember } from "../../data/member";
import { MailWorkspace } from "./MailWorkspace";
import { MyMailbox } from "./mailbox/MyMailbox";

/**
 * The Mail page: the person's own IMAP/SMTP mailbox, like Figbloom HR's mail (docs/MY_MAILBOX.md). The separate "Record mail" tab (Google or
 * Microsoft sign-in) was removed from the page on 3 Dec 2026; mail read here is put on a record with "Log on a record". Someone without `mail.use`
 * still gets the explained no-access screen.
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
      <MyMailbox enabled />
    </div>
  );
}
