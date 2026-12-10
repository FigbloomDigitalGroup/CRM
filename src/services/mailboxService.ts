import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { ImapFlow } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer";
import { simpleParser } from "mailparser";
import type { UserMailbox } from "@prisma/client";
import type { AuthContext } from "../auth/context";
import { requirePermission } from "../auth/context";
import { enforceRateLimit } from "../auth/rateLimiter";
import { withOrgContext } from "../db/orgScopedClient";
import {
  IMAP_PORTS,
  MAX_MESSAGE_BYTES,
  MAX_SEARCH_RESULTS,
  MAX_SEND_BYTES,
  PAGE_SIZE,
  SENDS_PER_HOUR,
  SMTP_PORTS,
  SPECIAL,
  SPECIAL_ORDER,
  EMAIL_RE,
  asFolder,
  asMailHost,
  asOptionalBool,
  asPage,
  asPart,
  asSearch,
  asSendInput,
  asUid,
  asUids,
  asIso,
  attachmentName,
  attachmentsOf,
  checkSmtp,
  closeTransport,
  connectImap,
  describeImapError,
  describeSendError,
  errorCode,
  findMailServers,
  findPart,
  findSentFolder,
  findTrashFolder,
  flagsOf,
  listEntry,
  logout,
  mailError,
  mailboxTransport,
  partSize,
  people,
  replyThreading,
  resolvePublicAddress,
  safeFilename,
  selectable,
  sendStatus,
  smtpErrorCode,
  threadHeaders,
  type FoundServers,
  type SendInput,
} from "../integrations/mailbox/imap";
import { SecretBoxError, openSecret, sealSecret } from "../lib/secretBox";
import { recordAuditEvent } from "../repositories/auditEvents";
import { createCommunication as createCommunicationRecord, findCommunicationByReference } from "../repositories/communications";
import { touchDealActivity } from "../repositories/deals";
import { assertCanAccessLinkedRecords, type LinkedRecordIds } from "./recordAccess";
import { rescoreCompanyQuietly, rescoreLeadQuietly } from "./scoreEngine";

/**
 * "My mailbox": a person's own IMAP/SMTP mailbox, read and sent from inside the CRM, the way Figbloom HR does it. It sits beside the
 * Google/Microsoft record-linked mail (`mailService.ts`) and does not replace it: this one is a personal webmail, nothing is stored or logged on
 * records unless the person links it later.
 *
 * Every request is on its own (Vercel keeps nothing between requests): it loads THIS member's mailbox (found by the signed-in membership,
 * never by anything in the request), opens the password, logs in to the mail server over TLS with short timeouts, does one thing and logs out.
 * Needs the `mail.use` permission and, for every person, only their own mailbox is ever touched. Nothing about a message or a password is logged.
 */
const HOUR = 60 * 60 * 1000;
const UNREADABLE = "Your saved mailbox password can't be read. Disconnect and connect your mailbox again.";
const NOT_CONNECTED = "Connect your mailbox first";
const bindingFor = (organizationId: string, membershipId: string) => `user-mailbox:${organizationId}:${membershipId}`;

const budgets = {
  login: { action: "MAILBOX_LOGIN", scope: "login", max: 20 },
  send: { action: "MAILBOX_SEND", scope: "send", max: SENDS_PER_HOUR },
  change: { action: "MAILBOX_MANAGE", scope: "change", max: 300 },
  search: { action: "MAILBOX_MANAGE", scope: "search", max: 60 },
  unread: { action: "MAILBOX_MANAGE", scope: "unread", max: 90 },
} as const;
const TOO_MANY = {
  login: "Too many tries. Wait a while and try again.",
  send: `You've sent ${SENDS_PER_HOUR} emails from here in the last hour. Wait a while and try again.`,
  change: "You've made a lot of changes to your mail in the last hour. Wait a while and try again.",
  search: "You've searched a lot in the last hour. Wait a while and try again.",
  unread: "Too many checks for new mail. Wait a while and try again.",
} as const;

async function takeBudget(ctx: AuthContext, kind: keyof typeof budgets): Promise<void> {
  const b = budgets[kind];
  try {
    await enforceRateLimit(b.action, [{ scope: b.scope, key: ctx.membershipId, windowMs: HOUR, max: b.max }]);
  } catch {
    throw mailError(429, TOO_MANY[kind]);
  }
}

function need(ctx: AuthContext): void {
  requirePermission(ctx, "mail.use");
}

const NOT_SET_UP = "Mailboxes are not set up on this system yet (a database update is waiting to be applied). Ask your administrator to run the latest database migrations.";
const NO_KEY = "Saving a mailbox password is not set up on this server yet (the encryption key is missing). Ask your administrator to set INTEGRATION_ENCRYPTION_KEY.";

async function loadBox(ctx: AuthContext): Promise<UserMailbox | null> {
  try {
    return await withOrgContext(ctx.organizationId, (tx) => tx.userMailbox.findUnique({ where: { organizationId_membershipId: { organizationId: ctx.organizationId, membershipId: ctx.membershipId } } }));
  } catch (err) {
    // P2021: the table is not in the database, because the migration has not been run there. Say so in plain words instead of a crash.
    if ((err as { code?: string })?.code === "P2021") throw mailError(503, NOT_SET_UP);
    throw err;
  }
}

/** The signed-in person's name and sign-in email (the membership's user). */
async function whoAmI(ctx: AuthContext): Promise<{ name: string; email: string }> {
  const row = await withOrgContext(ctx.organizationId, (tx) => tx.membership.findFirst({ where: { id: ctx.membershipId, organizationId: ctx.organizationId }, select: { user: { select: { name: true, email: true } } } }));
  return { name: row?.user.name ?? "", email: row?.user.email ?? "" };
}

/** Seals the password; with no encryption key on the server nothing is stored, and the person is told why in plain words. */
function sealPassword(password: string, binding: string): string {
  try {
    return sealSecret(password, binding);
  } catch (err) {
    if (err instanceof SecretBoxError) throw mailError(503, NO_KEY);
    throw err;
  }
}

function passwordOf(ctx: AuthContext, box: UserMailbox): string {
  try {
    return openSecret(box.passwordEnc, bindingFor(ctx.organizationId, ctx.membershipId));
  } catch {
    throw mailError(409, UNREADABLE);
  }
}

/** What the browser may see: everything but the password. */
export const publicMailbox = (row: UserMailbox | null) =>
  row
    ? { email: row.email, imapHost: row.imapHost, imapPort: row.imapPort, username: row.username, smtpHost: row.smtpHost, smtpPort: row.smtpPort, connectedAt: row.connectedAt.toISOString(), lastOkAt: row.lastOkAt?.toISOString() ?? null, lastError: row.lastError, passwordSet: true }
    : null;

/** How the last use went, kept on the row (only when it changed, or an hour on, so reading is not a write each time). */
async function recordOutcome(box: UserMailbox, error: string | null): Promise<void> {
  const recent = box.lastOkAt && Date.now() - box.lastOkAt.getTime() < HOUR;
  if (!error && !box.lastError && recent) return;
  if (error && box.lastError === error) return;
  try {
    await withOrgContext(box.organizationId, (tx) => tx.userMailbox.update({ where: { id: box.id }, data: error ? { lastError: error } : { lastError: null, lastOkAt: new Date() } }));
  } catch {
    // a status note is never worth failing the request
  }
}

/** Runs `fn(client, box)` logged in to the caller's own mailbox, and always logs out. */
async function withMailbox<T>(ctx: AuthContext, fn: (client: ImapFlow, box: UserMailbox, password: string) => Promise<T>, loaded?: UserMailbox | null): Promise<T> {
  const box = loaded ?? (await loadBox(ctx));
  if (!box) throw mailError(404, NOT_CONNECTED);
  const password = passwordOf(ctx, box);
  let client: ImapFlow;
  try {
    client = await connectImap(box, password);
  } catch (err) {
    await recordOutcome(box, (err as Error).message);
    throw err;
  }
  try {
    const result = await fn(client, box, password);
    await recordOutcome(box, null);
    return result;
  } catch (err) {
    if ((err as { name?: string })?.name === "ApiError") throw err;
    const e = err as { responseStatus?: string; serverResponseCode?: string };
    if (e?.responseStatus === "NO" || e?.serverResponseCode === "NONEXISTENT") throw mailError(404, "That folder or email isn't there any more. Refresh.");
    throw mailError(502, describeImapError(err, box));
  } finally {
    await logout(client);
  }
}

async function managed<T>(ctx: AuthContext, kind: "change" | "search" | "unread", fn: (client: ImapFlow, box: UserMailbox, password: string) => Promise<T>): Promise<T> {
  need(ctx);
  const box = await loadBox(ctx);
  if (!box) throw mailError(404, NOT_CONNECTED);
  await takeBudget(ctx, kind);
  return withMailbox(ctx, fn, box);
}

// ---------------------------------------------------------------------------------------------
// the connection
// ---------------------------------------------------------------------------------------------

const oneLine = (v: unknown, max: number, message: string): string => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max || /[\r\n\0]/.test(s)) throw mailError(400, message);
  return s;
};

export interface MailboxInput {
  email: string;
  imapHost: string;
  imapPort: number;
  username: string;
  smtpHost: string;
  smtpPort: number;
  password: string;
}

/** The mailbox from a request body, checked. A password left out keeps the saved one, as long as the server and login are the same. */
function asMailboxInput(ctx: AuthContext, body: unknown, existing: UserMailbox | null): MailboxInput {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const email = oneLine(b.email, 254, "Enter a valid email address").toLowerCase();
  if (!EMAIL_RE.test(email)) throw mailError(400, "Enter a valid email address");
  const imapHost = asMailHost(oneLine(b.imapHost, 253, "Invalid mail server"), "Enter the mail server's name, e.g. mail.yourcompany.com");
  const imapPort = b.imapPort === undefined || b.imapPort === "" || b.imapPort === null ? 993 : Number(b.imapPort);
  if (!IMAP_PORTS.includes(imapPort)) throw mailError(400, "The incoming mail port must be 993 (SSL/TLS) or 143 (STARTTLS)");
  const username = oneLine(b.username ?? "", 254, "Invalid username") || email;
  const smtpHost = b.smtpHost ? asMailHost(oneLine(b.smtpHost, 253, "Invalid outgoing mail server"), "Enter the outgoing mail server's name") : imapHost;
  const smtpPort = b.smtpPort === undefined || b.smtpPort === "" || b.smtpPort === null ? 465 : Number(b.smtpPort);
  if (!SMTP_PORTS.includes(smtpPort)) throw mailError(400, `The outgoing mail port must be one of ${SMTP_PORTS.join(", ")}`);

  const sameLogin = existing && existing.imapHost === imapHost && existing.imapPort === imapPort && existing.username === username;
  let password: string;
  if (typeof b.password === "string" && b.password !== "") {
    if (b.password.length > 500) throw mailError(400, "Invalid password");
    password = b.password;
  } else if (sameLogin && existing) {
    password = passwordOf(ctx, existing);
  } else {
    throw mailError(400, "Enter your mailbox password");
  }
  return { email, imapHost, imapPort, username, smtpHost, smtpPort, password };
}

export async function getAccount(ctx: AuthContext) {
  need(ctx);
  const box = await loadBox(ctx);
  const email = (await whoAmI(ctx)).email.toLowerCase();
  const domain = EMAIL_RE.test(email) ? email.split("@")[1]! : "";
  const guess = domain ? `mail.${domain}` : "";
  return { account: publicMailbox(box), defaults: { email, imapHost: guess, imapPort: 993, smtpHost: guess, smtpPort: 465 } };
}

export async function discoverServers(ctx: AuthContext, email: string): Promise<FoundServers> {
  need(ctx);
  await takeBudget(ctx, "login");
  return findMailServers(email);
}

/** Tries these settings (read, then send): { ok, message }. Nothing is saved. */
export async function testMailbox(ctx: AuthContext, body: unknown): Promise<{ ok: boolean; message: string }> {
  need(ctx);
  const input = asMailboxInput(ctx, body, await loadBox(ctx));
  await takeBudget(ctx, "login");
  let client: ImapFlow;
  try {
    client = await connectImap(input, input.password);
  } catch (err) {
    if ((err as { name?: string })?.name !== "ApiError") throw err;
    return { ok: false, message: (err as Error).message };
  }
  await logout(client);
  const smtp = await checkSmtp(input, input.password);
  if (!smtp.ok) return { ok: false, message: `Reading works, but sending doesn't: ${smtp.message}` };
  return { ok: true, message: `Connected to ${input.imapHost}. Your mailbox is ready.` };
}

/** Connects (or changes) the mailbox: logs in first, saves only if that works. Reading is what connecting needs; whether sending works is reported alongside. */
export async function saveMailbox(ctx: AuthContext, body: unknown) {
  need(ctx);
  const existing = await loadBox(ctx);
  const input = asMailboxInput(ctx, body, existing);
  await takeBudget(ctx, "login");
  await logout(await connectImap(input, input.password));
  const sameServer = existing && existing.imapHost === input.imapHost && existing.username === input.username;
  const data = {
    email: input.email,
    imapHost: input.imapHost,
    imapPort: input.imapPort,
    username: input.username,
    smtpHost: input.smtpHost,
    smtpPort: input.smtpPort,
    passwordEnc: sealPassword(input.password, bindingFor(ctx.organizationId, ctx.membershipId)),
    connectedAt: sameServer && existing ? existing.connectedAt : new Date(),
    lastOkAt: new Date(),
    lastError: null,
  };
  const saved = await withOrgContext(ctx.organizationId, (tx) =>
    tx.userMailbox.upsert({
      where: { organizationId_membershipId: { organizationId: ctx.organizationId, membershipId: ctx.membershipId } },
      create: { organizationId: ctx.organizationId, membershipId: ctx.membershipId, ...data },
      update: data,
    }),
  );
  await recordAuditEvent({ organizationId: ctx.organizationId, actorMembershipId: ctx.membershipId, action: "mailbox.connected", entityType: "UserMailbox", entityId: saved.id, metadata: { host: input.imapHost } });
  return { account: publicMailbox(saved), smtp: await checkSmtp(input, input.password) };
}

export async function disconnectMailbox(ctx: AuthContext) {
  need(ctx);
  const box = await loadBox(ctx);
  if (box) {
    await withOrgContext(ctx.organizationId, (tx) => tx.userMailbox.delete({ where: { id: box.id } }));
    await recordAuditEvent({ organizationId: ctx.organizationId, actorMembershipId: ctx.membershipId, action: "mailbox.disconnected", entityType: "UserMailbox", entityId: box.id, metadata: {} });
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------------------------

export async function listFolders(ctx: AuthContext) {
  need(ctx);
  const folders = await withMailbox(ctx, (client) => client.list({ statusQuery: { messages: true, unseen: true } }));
  const out = selectable(folders).map((f) => ({
    path: f.path,
    name: f.path.toUpperCase() === "INBOX" ? "Inbox" : f.name || f.path,
    special: (f.specialUse && SPECIAL[f.specialUse]) || (f.path.toUpperCase() === "INBOX" ? "inbox" : null),
    unread: Number(f.status?.unseen) || 0,
    total: Number(f.status?.messages) || 0,
    delimiter: f.delimiter || "/",
  }));
  const rank = (f: { special: string | null }) => (f.special ? SPECIAL_ORDER.indexOf(f.special) : SPECIAL_ORDER.length);
  out.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  return { folders: out };
}

export async function listMessages(ctx: AuthContext, query: { folder?: unknown; page?: unknown }) {
  need(ctx);
  const folder = asFolder(query.folder);
  const page = asPage(query.page);
  const result = await withMailbox(ctx, async (client) => {
    const mailbox = await client.mailboxOpen(folder, { readOnly: true });
    const total = Number(mailbox?.exists) || 0;
    const end = total - (page - 1) * PAGE_SIZE;
    const messages: { seq: number; entry: ReturnType<typeof listEntry> }[] = [];
    if (end >= 1) {
      const start = Math.max(1, end - PAGE_SIZE + 1);
      // envelope and body structure only: no message is downloaded for the list
      for await (const msg of client.fetch(`${start}:${end}`, { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true })) {
        messages.push({ seq: msg.seq, entry: listEntry(msg) });
      }
    }
    messages.sort((a, b) => b.seq - a.seq);
    return { total, messages: messages.map((m) => m.entry) };
  });
  return { folder, page, pageSize: PAGE_SIZE, total: result.total, hasMore: page * PAGE_SIZE < result.total, messages: result.messages };
}

const parsedPeople = (field: unknown) => {
  const list = field ? (Array.isArray(field) ? field : [field]) : [];
  return people((list as { value?: { name?: string; address?: string }[] }[]).flatMap((f) => f.value ?? []));
};

export async function readMessage(ctx: AuthContext, query: { folder?: unknown; uid?: unknown }) {
  need(ctx);
  const folder = asFolder(query.folder);
  const uid = asUid(query.uid);
  const message = await withMailbox(ctx, async (client) => {
    // opened for writing, so the email can be marked read (as every mail program does on opening it)
    await client.mailboxOpen(folder);
    const meta = await client.fetchOne(uid, { uid: true, size: true, flags: true, bodyStructure: true }, { uid: true });
    if (!meta) throw mailError(404, "That email isn't there any more. Refresh.");
    if (Number(meta.size) > MAX_MESSAGE_BYTES) throw mailError(413, "This email is too large to open here (over 25 MB).");
    const full = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
    if (!full || !full.source) throw mailError(404, "That email isn't there any more. Refresh.");
    const parsed = await simpleParser(full.source, { skipTextToHtml: true, skipTextLinks: true });
    let flags = flagsOf(meta);
    if (!flags.has("\\Seen")) {
      try {
        await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true });
        flags = new Set([...flags, "\\Seen"]);
      } catch {
        // a read-only folder: it stays unread
      }
    }
    return {
      uid: Number(uid),
      folder,
      subject: parsed.subject ?? "",
      from: parsedPeople(parsed.from),
      to: parsedPeople(parsed.to),
      cc: parsedPeople(parsed.cc),
      replyTo: parsedPeople(parsed.replyTo),
      date: asIso(parsed.date),
      messageId: parsed.messageId ?? null,
      seen: flags.has("\\Seen"),
      flagged: flags.has("\\Flagged"),
      // embedded images (cid:) are already data: URLs here; the browser shows the html in a sandbox
      html: typeof parsed.html === "string" ? parsed.html : null,
      text: parsed.text ?? "",
      attachments: attachmentsOf(meta.bodyStructure),
    };
  });
  return { message };
}

/**
 * One attachment as a stream. The connection stays open until the stream ends (or the browser goes away), then logs out.
 * Always served as a download, never shown by the browser: a file from an email could be a web page.
 */
export async function openAttachment(ctx: AuthContext, query: { folder?: unknown; uid?: unknown; part?: unknown }): Promise<{ body: ReadableStream; disposition: string }> {
  need(ctx);
  const folder = asFolder(query.folder);
  const uid = asUid(query.uid);
  const part = asPart(query.part);
  const box = await loadBox(ctx);
  if (!box) throw mailError(404, NOT_CONNECTED);
  const password = passwordOf(ctx, box);
  let client: ImapFlow;
  try {
    client = await connectImap(box, password);
  } catch (err) {
    await recordOutcome(box, (err as Error).message);
    throw err;
  }
  try {
    await client.mailboxOpen(folder, { readOnly: true });
    const meta = await client.fetchOne(uid, { uid: true, bodyStructure: true }, { uid: true });
    const node = meta ? findPart(meta.bodyStructure, part) : null;
    if (!node) throw mailError(404, "That attachment isn't there any more. Refresh.");
    if (partSize(node) > MAX_MESSAGE_BYTES) throw mailError(413, "This attachment is too large to download here (over 25 MB).");
    const download = await client.download(uid, part, { uid: true, maxBytes: MAX_MESSAGE_BYTES });
    if (!download?.content) throw mailError(404, "That attachment isn't there any more. Refresh.");
    const name = download.meta?.filename || node.dispositionParameters?.filename || node.parameters?.name || `attachment-${part}`;
    const done = () => void logout(client);
    download.content.once("close", done);
    download.content.once("error", done);
    return { body: Readable.toWeb(download.content) as ReadableStream, disposition: safeFilename(name) };
  } catch (err) {
    await logout(client);
    if ((err as { name?: string })?.name === "ApiError") throw err;
    throw mailError(502, describeImapError(err, box));
  }
}

// ---------------------------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------------------------

const TOO_LARGE = "The attachments are too large to send (over 20 MB in all).";

/** Reads one part of an email into memory, up to `limit` bytes. */
async function readPart(client: ImapFlow, uid: string, node: NonNullable<ReturnType<typeof findPart>>, part: string, limit: number) {
  if (partSize(node) > limit) throw mailError(413, TOO_LARGE);
  const download = await client.download(uid, part, { uid: true, maxBytes: limit + 1 });
  if (!download?.content) throw mailError(404, "An attachment you're forwarding isn't there any more. Refresh.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of download.content) {
    size += (chunk as Buffer).length;
    if (size > limit) throw mailError(413, TOO_LARGE);
    chunks.push(chunk as Buffer);
  }
  const type = String(node.type ?? "").toLowerCase();
  return {
    filename: attachmentName(download.meta?.filename || node.dispositionParameters?.filename || node.parameters?.name || `attachment-${part}`),
    contentType: /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(type) ? type : "application/octet-stream",
    content: Buffer.concat(chunks),
  };
}

/** The original's threading headers (replying) or the files being forwarded, read from the mailbox. */
async function readSource(client: ImapFlow, input: SendInput) {
  const source = input.reply ?? input.forward;
  if (!source) return { threading: {}, forwarded: [] as Awaited<ReturnType<typeof readPart>>[] };
  // opened for writing only when replying, to mark the original answered
  await client.mailboxOpen(source.folder, { readOnly: !input.reply });
  if (input.reply) {
    const original = await client.fetchOne(source.uid, { uid: true, headers: ["message-id", "references"] }, { uid: true });
    if (!original) throw mailError(404, "The email you're replying to isn't there any more. Refresh.");
    return { threading: replyThreading(threadHeaders(original.headers)), forwarded: [] as Awaited<ReturnType<typeof readPart>>[] };
  }
  const forwarded: Awaited<ReturnType<typeof readPart>>[] = [];
  if (!input.forward || !input.forward.parts.length) return { threading: {}, forwarded };
  const meta = await client.fetchOne(source.uid, { uid: true, bodyStructure: true }, { uid: true });
  if (!meta) throw mailError(404, "The email you're forwarding isn't there any more. Refresh.");
  let room = MAX_SEND_BYTES - input.uploaded;
  for (const part of input.forward.parts) {
    const node = findPart(meta.bodyStructure, part);
    if (!node) throw mailError(404, "An attachment you're forwarding isn't there any more. Refresh.");
    const file = await readPart(client, source.uid, node, part, room);
    room -= file.content.length;
    forwarded.push(file);
  }
  return { threading: {}, forwarded };
}

/**
 * Sends from the person's own mailbox. The From is always the mailbox's own address (never anything in the request), named with the
 * person's name in the app. It goes out through their own outgoing server with their own login, and a copy (Bcc kept, marked read) is
 * put in their Sent folder. If that copy can't be saved the email has still gone, and the answer says so.
 */
export async function sendFromMailbox(ctx: AuthContext, body: unknown) {
  need(ctx);
  const input = asSendInput(body);
  const box = await loadBox(ctx);
  if (!box) throw mailError(404, NOT_CONNECTED);
  // the outgoing server is checked before anything connects, and the address checked is the one connected to
  const smtpAddress = await resolvePublicAddress(asMailHost(box.smtpHost, "Your outgoing mail server's name is not valid. Change it under Change server settings."));
  await takeBudget(ctx, "send");
  // eslint-disable-next-line no-control-regex
  const name = (await whoAmI(ctx)).name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 100);

  const { sentFolder, rejected } = await withMailbox(
    ctx,
    async (client, mailbox, password) => {
      const { threading, forwarded } = await readSource(client, input);
      const mail = {
        from: { name, address: mailbox.email },
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        subject: input.subject,
        text: input.text || (input.html ? undefined : ""),
        html: input.html || undefined,
        attachments: [...input.attachments, ...forwarded],
        messageId: `<${randomUUID()}@${mailbox.email.split("@")[1] ?? "localhost"}>`,
        date: new Date(),
        ...threading,
        // only what is given here goes in: the mailer reads no files or web addresses
        disableFileAccess: true,
        disableUrlAccess: true,
      };
      // the copy for Sent, built before sending (the mailer may change what it is given), with the Bcc kept
      let raw: Buffer | null = null;
      try {
        const node = new MailComposer({ ...mail }).compile();
        node.keepBcc = true;
        raw = await node.build();
      } catch {
        raw = null;
      }
      const transport = mailboxTransport(mailbox, password, smtpAddress);
      let info: { rejected?: unknown[] } | undefined;
      try {
        info = await transport.sendMail({ ...mail });
      } catch (err) {
        console.error("[mailbox] send failed:", smtpErrorCode(err));
        throw mailError(sendStatus(err), describeSendError(err, mailbox));
      } finally {
        closeTransport(transport);
      }
      // sent: nothing below may turn this into an error (the person would send it again)
      let saved: string | null = null;
      try {
        const path = raw ? findSentFolder(await client.list()) : null;
        if (path && raw && (await client.append(path, raw, ["\\Seen"], mail.date))) saved = path;
      } catch (err) {
        console.error("[mailbox] could not save to Sent:", errorCode(err));
      }
      if (input.reply) {
        try {
          await client.messageFlagsAdd(input.reply.uid, ["\\Answered"], { uid: true });
        } catch {
          // a read-only folder: it just isn't marked answered
        }
      }
      const refused = Array.isArray(info?.rejected) ? info.rejected.map((a) => (typeof a === "string" ? a : (a as { address?: string })?.address)).filter((a): a is string => Boolean(a)) : [];
      return { sentFolder: saved, rejected: refused };
    },
    box,
  );
  let message = sentFolder ? "Sent." : "Sent, but couldn't save a copy to Sent.";
  if (rejected.length) message += ` Your mail server refused ${rejected.join(", ")}.`;
  return { ok: true, savedToSent: Boolean(sentFolder), sentFolder, rejected, message };
}

// ---------------------------------------------------------------------------------------------
// managing mail
// ---------------------------------------------------------------------------------------------

const NO_TRASH = "Your mailbox has no Trash folder, so nothing was deleted. Create a folder called Trash (in your webmail), then try again.";
const UNSAFE_EXPUNGE = "Your mail server can't remove only these emails: other emails in this folder are already marked deleted and would go too. Empty the folder's deleted emails in your webmail first.";
const hasCapability = (client: ImapFlow, name: string) => Boolean((client as unknown as { capabilities?: Map<string, unknown> }).capabilities?.has?.(name));

/** Whether removing `uids` for good removes only them. With UIDPLUS, by uid (yes). Without, a plain EXPUNGE removes every email marked deleted in the folder: only when those are all among `uids`. */
async function onlyTheseExpunge(client: ImapFlow, uids: string[]): Promise<boolean> {
  if (hasCapability(client, "UIDPLUS")) return true;
  const marked = (await client.search({ deleted: true }, { uid: true })) || [];
  const asked = new Set(uids.map(String));
  return marked.every((uid) => asked.has(String(uid)));
}

async function moveUids(client: ImapFlow, uids: string[], to: string): Promise<void> {
  if (!hasCapability(client, "MOVE") && !(await onlyTheseExpunge(client, uids))) throw mailError(409, UNSAFE_EXPUNGE);
  const moved = await client.messageMove(uids.join(","), to, { uid: true });
  if (!moved) throw mailError(502, "Your mail server didn't move the emails. Try again.");
}

export async function setFlags(ctx: AuthContext, body: { folder?: unknown; uids?: unknown; seen?: unknown; flagged?: unknown }) {
  need(ctx); // the permission is checked before anything in the request is looked at
  const folder = asFolder(body.folder);
  const uids = asUids(body.uids);
  const seen = asOptionalBool(body.seen, "read state");
  const flagged = asOptionalBool(body.flagged, "flag");
  if (seen === undefined && flagged === undefined) throw mailError(400, "Nothing to change");
  await managed(ctx, "change", async (client) => {
    await client.mailboxOpen(folder);
    const range = uids.join(",");
    const change = async (flag: string, on: boolean | undefined) => {
      if (on === undefined) return;
      const ok = on ? await client.messageFlagsAdd(range, [flag], { uid: true }) : await client.messageFlagsRemove(range, [flag], { uid: true });
      if (ok === false) throw mailError(502, "Your mail server didn't accept the change. Try again.");
    };
    await change("\\Seen", seen);
    await change("\\Flagged", flagged);
  });
  return { ok: true, folder, uids: uids.map(Number), ...(seen !== undefined ? { seen } : {}), ...(flagged !== undefined ? { flagged } : {}) };
}

export async function moveMessages(ctx: AuthContext, body: { folder?: unknown; uids?: unknown; to?: unknown }) {
  need(ctx); // the permission is checked before anything in the request is looked at
  const folder = asFolder(body.folder);
  const uids = asUids(body.uids);
  if (typeof body.to !== "string" || !body.to) throw mailError(400, "Choose a folder to move to");
  const to = asFolder(body.to);
  if (to === folder) throw mailError(400, "The emails are already in that folder");
  await managed(ctx, "change", async (client) => {
    // only a folder from the account's own list, that can hold mail
    if (!selectable(await client.list()).some((f) => f.path === to)) throw mailError(400, "That folder isn't in your mailbox. Refresh.");
    await client.mailboxOpen(folder);
    await moveUids(client, uids, to);
  });
  return { ok: true, folder, to, uids: uids.map(Number) };
}

export async function deleteMessages(ctx: AuthContext, body: { folder?: unknown; uids?: unknown; permanent?: unknown }) {
  need(ctx); // the permission is checked before anything in the request is looked at
  const folder = asFolder(body.folder);
  const uids = asUids(body.uids);
  if (body.permanent !== undefined && body.permanent !== null && typeof body.permanent !== "boolean") throw mailError(400, "Invalid request");
  const permanent = body.permanent === true;
  const result = await managed(ctx, "change", async (client) => {
    const trash = findTrashFolder(await client.list());
    if (folder !== trash) {
      if (permanent) throw mailError(400, "Emails are deleted permanently only from Trash. Delete them to Trash first.");
      if (!trash) throw mailError(409, NO_TRASH);
      await client.mailboxOpen(folder);
      await moveUids(client, uids, trash);
      return { permanent: false, trash };
    }
    if (!permanent) throw mailError(400, "These emails are in Trash: deleting them here is permanent. Confirm to delete them permanently.");
    await client.mailboxOpen(folder);
    if (!(await onlyTheseExpunge(client, uids))) throw mailError(409, UNSAFE_EXPUNGE);
    if (!(await client.messageDelete(uids.join(","), { uid: true }))) throw mailError(502, "Your mail server didn't delete the emails. Try again.");
    return { permanent: true, trash };
  });
  return { ok: true, folder, uids: uids.map(Number), permanent: result.permanent, trash: result.trash };
}

export async function searchMessages(ctx: AuthContext, query: Record<string, unknown>) {
  need(ctx); // the permission is checked before anything in the request is looked at
  const folder = asFolder(query.folder);
  const page = asPage(query.page);
  const { search, echo } = asSearch(query);
  const result = await managed(ctx, "search", async (client) => {
    await client.mailboxOpen(folder, { readOnly: true });
    const found = ((await client.search(search, { uid: true })) || []).map(Number).filter((n) => n > 0);
    // newest first (uids grow as mail arrives), at most 500
    found.sort((a, b) => b - a);
    const capped = found.length > MAX_SEARCH_RESULTS;
    const kept = found.slice(0, MAX_SEARCH_RESULTS);
    const pageUids = kept.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const messages: ReturnType<typeof listEntry>[] = [];
    if (pageUids.length) {
      for await (const msg of client.fetch(pageUids.join(","), { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true }, { uid: true })) messages.push(listEntry(msg));
    }
    messages.sort((a, b) => b.uid - a.uid);
    return { total: kept.length, capped, messages };
  });
  return { folder, ...echo, page, pageSize: PAGE_SIZE, total: result.total, capped: result.capped, hasMore: page * PAGE_SIZE < result.total, messages: result.messages };
}

/** INBOX's unread count, for the badge. Not connected: nothing to ask. */
export async function unreadCount(ctx: AuthContext) {
  need(ctx);
  const box = await loadBox(ctx);
  if (!box) return { connected: false, unread: 0 };
  await takeBudget(ctx, "unread");
  // STATUS, without opening the folder: the cheapest question IMAP has
  const status = await withMailbox(ctx, (client) => client.status("INBOX", { unseen: true }), box);
  return { connected: true, unread: Number(status ? (status as { unseen?: number }).unseen : 0) || 0 };
}


// ---------------------------------------------------------------------------------------------
// logging an email on a record
// ---------------------------------------------------------------------------------------------

const MAX_SUMMARY = 5000;
const LINK_KEYS = ["companyId", "contactId", "leadId", "dealId"] as const;

/**
 * Logs one email from the person's own mailbox on a lead, deal, company or contact (the same timeline entry the record mail makes): the person
 * chose it, so nothing is logged by itself. Needs `communications.create` and write access to the record. Logged once: the email's Message-ID
 * is the reference, so logging it again returns the first entry instead of a duplicate. Only the start of the text (5,000 characters) is kept;
 * attachments are not copied.
 */
export async function logMessageOnRecord(ctx: AuthContext, body: { folder?: unknown; uid?: unknown } & Partial<Record<(typeof LINK_KEYS)[number], unknown>>) {
  need(ctx);
  requirePermission(ctx, "communications.create");
  const folder = asFolder(body.folder);
  const uid = asUid(body.uid);
  const links: LinkedRecordIds = {};
  for (const key of LINK_KEYS) {
    const v = body[key];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || v.length > 100) throw mailError(400, "Choose a lead, deal, company or contact.");
    links[key] = v;
  }
  if (Object.keys(links).length === 0) throw mailError(400, "Choose a lead, deal, company or contact.");
  await assertCanAccessLinkedRecords(ctx, links, { requireAtLeastOne: true, requireWritable: true });

  const found = await withMailbox(ctx, async (client, box) => {
    await client.mailboxOpen(folder, { readOnly: true });
    const meta = await client.fetchOne(uid, { uid: true, size: true }, { uid: true });
    if (!meta) throw mailError(404, "That email is not there any more. Refresh.");
    if (Number(meta.size) > MAX_MESSAGE_BYTES) throw mailError(413, "This email is too large to log here (over 25 MB).");
    const full = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
    if (!full || !full.source) throw mailError(404, "That email is not there any more. Refresh.");
    return { parsed: await simpleParser(full.source, { skipTextToHtml: true, skipTextLinks: true }), own: box.email, boxId: box.id };
  });
  const { parsed, own } = found;
  const from = parsedPeople(parsed.from)[0];
  const to = parsedPeople(parsed.to)[0];
  const outbound = Boolean(from && from.address.toLowerCase() === own.toLowerCase());
  const other = outbound ? to : from;
  const reference = parsed.messageId ?? `mailbox:${found.boxId}:${folder}:${uid}`;

  const existing = await findCommunicationByReference(ctx.organizationId, reference);
  if (existing) return { ok: true, alreadyLogged: true, communicationId: existing.id };

  const text = (parsed.text ?? "").trim();
  const communication = await createCommunicationRecord({
    organizationId: ctx.organizationId,
    channel: "EMAIL",
    direction: outbound ? "OUTBOUND" : "INBOUND",
    occurredAt: parsed.date ?? new Date(),
    subject: (parsed.subject ?? "").slice(0, 300),
    summary: text.slice(0, MAX_SUMMARY) || "(no message body)",
    externalReference: reference,
    authorMembershipId: ctx.membershipId,
    counterpartyEmail: other?.address || undefined,
    counterpartyName: other?.name || undefined,
    ...links,
  });
  await recordAuditEvent({
    organizationId: ctx.organizationId,
    actorMembershipId: ctx.membershipId,
    action: "communication.logged",
    entityType: "Communication",
    entityId: communication.id,
    newValue: { channel: "EMAIL", direction: outbound ? "OUTBOUND" : "INBOUND", subject: parsed.subject ?? "", via: "mailbox", ...links },
  });
  await rescoreLeadQuietly(ctx.organizationId, links.leadId);
  if (links.dealId) await touchDealActivity(ctx.organizationId, links.dealId);
  await rescoreCompanyQuietly(ctx.organizationId, links.companyId);
  return { ok: true, alreadyLogged: false, communicationId: communication.id };
}
