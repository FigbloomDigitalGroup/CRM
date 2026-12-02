# My mailbox and Meet now

Two Communication features brought in line with the Figbloom HR platform (bloomHR): a person's own mailbox inside the CRM, and instant video rooms.

## My mailbox (Mail > My mailbox)

A person connects the mailbox they already use (for example `given@figbloom.org` on the company's cPanel host) and reads and sends from inside the CRM. It sits beside the Google/Microsoft "Record mail" tab; it does not replace it.

- **How it works.** Nothing is stored or synced. Every request loads the signed-in member's own mailbox row, opens the password, logs in to the mail server over TLS (IMAP to read, SMTP to send) with short timeouts, does one thing and logs out. That is why it works on Vercel.
- **Where.** `src/integrations/mailbox/imap.ts` (server talk and safety rules), `src/services/mailboxService.ts` (the actions), routes under `/api/orgs/{org}/mailbox/*` (account, servers, test, folders, messages, message, attachment, send, flags, move, delete, search, unread), screen in `src/ui/screens/communication/mailbox/`.
- **Who.** Needs `mail.use` and the Communication feature (`communication.group`). A person only ever touches their own mailbox: it is found by the signed-in membership, never by anything in the request.
- **The password.** Sealed with AES-256-GCM (`INTEGRATION_ENCRYPTION_KEY`) with the organisation and member bound in, so a stored value copied to another row does not open. It is never sent to the browser, never logged. Table `user_mailboxes` has row-level security and is left out of the organisation export (credentials).
- **Safety rules ported from HR.** IMAP ports 993 (TLS) and 143 (STARTTLS, required) only; SMTP 25/465/587/2525 only. A server name that is, or resolves to, this machine or a private network is refused, and the address that was checked is the one connected to. A mail server's own reply is never shown (it can quote the login). Emails and attachments over 25 MB are not opened. HTML email is shown in a sandboxed frame with no scripts, a strict policy, and remote images blocked until asked for.
- **Limits per person per hour.** 20 connection tests, 30 sends, 300 changes, 60 searches, 90 unread checks.
- **Sending.** The From is always the mailbox's own address. The copy goes to the Sent folder (Bcc kept); if that fails the email has still gone and the answer says so. Replies are threaded; forwards carry the original's attachments (read on the server, not through the browser). 3 MB of new files per email (Vercel refuses bodies over 4.5 MB), 20 MB in all.
- **Deleting.** To Trash; permanently only from Trash and only after a confirmation. With no Trash folder nothing is deleted.
- **Unread badge.** The sidebar's Mail item shows the unread count of the inbox (`/mailbox/unread`, a cheap IMAP STATUS), refreshed every two minutes while the tab is visible and every ten minutes when no mailbox is connected (`src/ui/shell/useMailUnread.ts`). A failure leaves the badge as it was.
- **Log on a record.** In the reader, "Log on a record" files the email on a lead, deal, company or contact (`POST /mailbox/log`). It is always the person's choice; nothing is logged by itself. Needs `communications.create` and write access to the record. It becomes the same timeline and Conversations entry as record mail, with the Message-ID as the reference, so logging the same email twice returns the first entry. Only the first 5,000 characters of text are kept; attachments are not copied.
- **Contract.** The routes are listed in `src/api/mailboxOperations.ts` as left out of the frozen V1 contract; the screen calls them with `callUncontracted`. They join the contract at the next `npm run contract:update`.
- **Migrations.** `20261202090000_user_mailboxes` (new table, three rate-limit actions) and `20261202100000_meeting_transcripts` (new table). Run `npm run migrate:deploy` (and, on Neon, `npm run migrate:deploy:direct` then `npm run db:grant-role`).

### If it says "Your saved mailbox password can't be read"

The key that sealed the password is not the key now on the server. Set the same `INTEGRATION_ENCRYPTION_KEY` as before, or disconnect and connect again. (HR shows the same message when its `MAIL_SERVER_ENCRYPTION_KEY` changes.)

## Meet now (Video Conference > Meet now)

An instant video room, as in HR: this period's code (for example `witty-gold-brief-15`; it changes every 5 days and matches HR's) or any code you type. Anyone in the organisation who types the same code lands in the same room.

- **Private rooms.** The Jitsi room name is `figbloom-` plus a hash of the code and a secret for the organisation, so the same code is a different room in every organisation and nobody outside can work out a room name. HR kept the secret in a table and sent it to the browser; here it is derived on the server (`src/lib/meetingRooms.ts`) from `INTEGRATION_ENCRYPTION_KEY` and never leaves it. With no key, no room opens (no fall back to a public room).
- **Who.** `meetings.schedule` and the Communication feature, checked in the server action `src/app/o/[orgSlug]/video/actions.ts`.
- **Video server.** `JITSI_DOMAIN` (default `meet.jit.si`) and optional `JITSI_VPAAS_MAGIC_COOKIE` (for 8x8.vc, as in HR's tenant template). The public meet.jit.si can ask the first person in to sign in; use 8x8.vc with the cookie or your own Jitsi for real use.
- **Nothing is recorded.** Audio and video are never stored.
- **Transcripts and summaries (as in HR).** In a call, "Transcribe my voice" writes down the person's OWN words in their browser (the browser's speech recognition; Chrome, Edge and Safari), after a confirmation that asks them to tell the others. The text is saved to their transcripts every 20 seconds and when they leave. The Transcripts tab lists them; "Write a summary" asks the assistant model (the same `ANTHROPIC_API_KEY` and `ASSISTANT_MODEL` as the assistant) for an overview, decisions, action items and open questions. Without the key it says plainly that summaries are not set up and sends nothing anywhere. Private to the person who made it; Management can read and delete everyone's, but only the owner can ask for a summary. Needs `meetings.schedule`. Table `meeting_transcripts` (row-level security, left out of the organisation export), service `src/services/meetingTranscriptService.ts`, server actions in `src/app/o/[orgSlug]/video/actions.ts`.
- **Speech recognition caveat.** Browser speech recognition may send audio to the browser vendor's service. The confirmation says only that the words are turned into text in the browser; if that matters for your clients, turn the feature off by removing the Transcribe button (`MeetNow.tsx`) or tell staff not to use it for confidential calls.
- The existing tabs (Upcoming, Past) still schedule Google Meet or Teams links through the connected calendar.
