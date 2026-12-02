/**
 * "My mailbox" (a person's own IMAP/SMTP mailbox, as in Figbloom HR; docs/MY_MAILBOX.md). Not in the frozen V1 contract (`openapi.v1.json`):
 * they are listed here as deliberately left out of it, with the reason, and `tests/apiContract.test.ts` checks that each is a real route.
 * They join the contract at the next `npm run contract:update`. `accountOperations.ts` spreads this map into `NOT_IN_V1_CONTRACT`.
 */
const WHY = "My mailbox, V1.1 (personal IMAP/SMTP webmail, docs/MY_MAILBOX.md)";

export const MAILBOX_NOT_IN_V1_CONTRACT: Record<string, string> = Object.fromEntries(
  ["account", "servers", "test", "folders", "messages", "message", "attachment", "send", "flags", "move", "delete", "search", "unread", "log"].map((p) => [`/api/orgs/{orgSlug}/mailbox/${p}`, WHY]),
);
