import dns from "node:dns";
import net from "node:net";
import { ImapFlow, type FetchMessageObject, type ListResponse, type MessageStructureObject } from "imapflow";
import nodemailer from "nodemailer";
import { ApiError, type ApiErrorCode } from "../../lib/apiErrors";

/**
 * Talking to a person's own mail server (IMAP to read, SMTP to send), ported from Figbloom HR's `mailbox_routes.js`. Nothing here touches the
 * database: the service (`src/services/mailboxService.ts`) loads the mailbox, decrypts the password and calls these.
 *
 * Safety rules kept from HR: only IMAP ports 993 (TLS) and 143 (STARTTLS, required) and SMTP ports 25/465/587/2525; a server name that is
 * (or resolves to) this machine or a private network is refused, and the address that was checked is the one connected to; the password is
 * never put in a message; a mail server's own reply (which can quote the login, an address or a subject) is never shown or logged.
 */

export const IMAP_PORTS = [993, 143];
export const SMTP_PORTS = [25, 465, 587, 2525];
export const PAGE_SIZE = 50;
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
export const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;

const CODE_FOR_STATUS: Record<number, ApiErrorCode> = { 400: "VALIDATION_FAILED", 404: "NOT_FOUND", 409: "VALIDATION_FAILED", 413: "VALIDATION_FAILED", 429: "RATE_LIMITED", 500: "INTERNAL_ERROR", 502: "SERVICE_UNAVAILABLE", 503: "SERVICE_UNAVAILABLE" };

/** A refusal with a plain message: the standard error envelope carries it. */
export function mailError(status: number, message: string): ApiError {
  return new ApiError(status, CODE_FOR_STATUS[status] ?? "VALIDATION_FAILED", message);
}

// ---------------------------------------------------------------------------------------------
// where a mail server is
// ---------------------------------------------------------------------------------------------

export interface MailHosts {
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  username: string;
}

/** A mail server's name: a real public host name, lower case. IP addresses are refused (servers are entered by name). */
export function asMailHost(value: string, message: string): string {
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (!HOST_RE.test(host) || net.isIP(host)) throw mailError(400, message);
  return host;
}

/** Whether an address (as DNS returns it) is this machine or a private, link-local, shared or reserved range. IPv6 is judged by its mapped IPv4 or refused. */
export function isNonPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const ip = mapped ? mapped[1]! : address;
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    return l === "::" || l === "::1" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb") || l.startsWith("ff");
  }
  if (!net.isIPv4(ip)) return true;
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/**
 * The address to connect to for a mail server's name: refused when the name is (or resolves to) this machine or a private network.
 * Connecting to the address that was checked (the name kept for TLS) means a second lookup cannot point somewhere else.
 */
export async function resolvePublicAddress(host: string): Promise<string> {
  if (net.isIP(host)) {
    if (isNonPublicAddress(host)) throw mailError(400, `${host} is not a public mail server`);
    return host;
  }
  let found: dns.LookupAddress[];
  try {
    found = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw mailError(400, `Can't find a mail server called ${host}. Check the name.`);
  }
  if (!found.length) throw mailError(400, `Can't find a mail server called ${host}. Check the name.`);
  if (found.some((a) => isNonPublicAddress(a.address))) throw mailError(400, `${host} is not a public mail server`);
  return (found.find((a) => a.family === 4) ?? found[0]!).address;
}

const GOOGLE_NOTE = "Google mail needs an app password, not your normal password: turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords and use it here.";
const MICROSOFT_NOTE = "Microsoft 365 and Outlook.com don't let other apps sign in with a password, so connect Microsoft 365 as a provider instead.";

interface Provider {
  id: string;
  domains: string[];
  mx: RegExp;
  servers: (mx?: string) => { imapHost: string; smtpHost: string };
  supported: boolean;
  note: string;
}
const PROVIDERS: Provider[] = [
  { id: "google", domains: ["gmail.com", "googlemail.com"], mx: /(^|\.)(google|googlemail)\.com$/i, servers: () => ({ imapHost: "imap.gmail.com", smtpHost: "smtp.gmail.com" }), supported: true, note: GOOGLE_NOTE },
  { id: "microsoft", domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"], mx: /(^|\.)(outlook\.com|office365\.us)$/i, servers: () => ({ imapHost: "outlook.office365.com", smtpHost: "smtp.office365.com" }), supported: false, note: MICROSOFT_NOTE },
  {
    id: "zoho",
    domains: ["zoho.com", "zohomail.com"],
    mx: /(^|\.)zoho\.([a-z.]+)$/i,
    servers: (mx) => {
      const region = /(^|\.)zoho\.([a-z.]+)$/i.exec(mx ?? "")?.[2] ?? "com";
      return { imapHost: `imap.zoho.${region}`, smtpHost: `smtp.zoho.${region}` };
    },
    supported: true,
    note: "If it doesn't connect, turn on IMAP access in Zoho Mail's settings (Mail Accounts > IMAP).",
  },
];
// spam filters and forwarding services: their MX is where mail arrives, not where it is read
const FILTERING_MX = /(mailchannels|spamexperts|antispamcloud|mimecast|pphosted|proofpoint|barracuda|messagelabs|spamtitan|trendmicro|forcepoint|sophos|iphmx|eforward|registrar-servers|improvmx|forwardemail)/i;
const LOOKUP_MS = 4000;
const inTime = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), LOOKUP_MS))]);

async function resolvesPublic(host: string): Promise<boolean> {
  try {
    const found = await inTime(dns.promises.lookup(host, { all: true, verbatim: true }));
    return found.length > 0 && !found.some((a) => isNonPublicAddress(a.address));
  } catch {
    return false;
  }
}

async function mxHosts(domain: string): Promise<string[]> {
  try {
    const records = await inTime(dns.promises.resolveMx(domain));
    return records.slice().sort((a, b) => a.priority - b.priority).map((r) => String(r.exchange || "").toLowerCase().replace(/\.$/, "")).filter(Boolean);
  } catch {
    return [];
  }
}

export interface FoundServers {
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  provider: string | null;
  supported: boolean;
  note: string | null;
  found: "provider" | "name" | "mx" | null;
}

/**
 * Where an address's mail is read (IMAP) and sent (SMTP): a big provider by its domain or MX (with what to know about signing in), else
 * mail.<domain> when that name exists, else the domain's own MX server (cPanel hosts often have no mail.<domain>). `found` says how.
 */
export async function findMailServers(emailInput: string): Promise<FoundServers> {
  const email = EMAIL_RE.test(emailInput.trim()) ? emailInput.trim().toLowerCase() : "";
  if (!email) throw mailError(400, "Enter a valid email address");
  const domain = email.split("@")[1]!;
  const base = { email, imapPort: 993, smtpPort: 465 };
  const fromProvider = (p: Provider, mx?: string): FoundServers => ({ ...base, ...p.servers(mx), provider: p.id, supported: p.supported, note: p.note, found: "provider" });

  const byDomain = PROVIDERS.find((p) => p.domains.includes(domain));
  if (byDomain) return fromProvider(byDomain);
  const mx = await mxHosts(domain);
  const byMx = mx.length ? PROVIDERS.find((p) => p.mx.test(mx[0]!)) : undefined;
  if (byMx) return fromProvider(byMx, mx[0]);

  const plain = { provider: null, supported: true, note: null };
  const guess = `mail.${domain}`;
  if (await resolvesPublic(guess)) return { ...base, ...plain, imapHost: guess, smtpHost: guess, found: "name" };
  const direct = mx.find((h) => !FILTERING_MX.test(h));
  if (direct && (await resolvesPublic(direct))) return { ...base, ...plain, imapHost: direct, smtpHost: direct, found: "mx" };
  return { ...base, ...plain, imapHost: guess, smtpHost: guess, found: null };
}

// ---------------------------------------------------------------------------------------------
// logging in
// ---------------------------------------------------------------------------------------------

type ImapErr = { authenticationFailed?: boolean; code?: string; tlsFailed?: boolean; name?: string; responseStatus?: string; serverResponseCode?: string };

/** What went wrong logging in or reading, in plain words. Never the server's own reply. */
export function describeImapError(err: unknown, box: { imapHost: string; imapPort: number }): string {
  if (err instanceof ApiError) return err.message;
  const e = (err ?? {}) as ImapErr;
  const where = `${box.imapHost} on port ${box.imapPort}`;
  if (e.authenticationFailed) {
    if (/(^|\.)(gmail|googlemail)\.com$/i.test(box.imapHost)) return `Google didn't accept the password. ${GOOGLE_NOTE}`;
    if (/(^|\.)(office365|outlook)\.com$/i.test(box.imapHost)) return MICROSOFT_NOTE;
    return "Wrong email or password. Check them (the username is usually your full email address).";
  }
  const code = String(e.code ?? "");
  if (["ENOTFOUND", "EAI_AGAIN"].includes(code)) return `Can't find a mail server called ${box.imapHost}. Check the name.`;
  if (e.tlsFailed || /CERT|TLS|SSL|ALTNAME|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) {
    return `The secure connection to ${box.imapHost} failed: its certificate is not valid for that name. Ask your host for the right mail server name (often your hosting server's name).`;
  }
  if (["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ETIMEOUT", "EHOSTUNREACH", "ENETUNREACH", "CONNECT_TIMEOUT", "GREETING_TIMEOUT", "NoConnection", "EPIPE"].includes(code)) return `Can't reach ${where}. Check the server name and port.`;
  return `The mail server ${box.imapHost} did not accept the request.`;
}

/** Only what kind of error it was, for logs. */
export const errorCode = (err: unknown): string => {
  const e = (err ?? {}) as ImapErr;
  return e.authenticationFailed ? "AUTH" : String(e.code ?? e.name ?? "error");
};

export function safeClose(client: ImapFlow): void {
  try {
    client.close();
  } catch {
    // already closed
  }
}

export async function logout(client: ImapFlow): Promise<void> {
  try {
    await client.logout();
  } catch {
    safeClose(client);
  }
}

/** Logs in to the mailbox. Throws a plain-message error (400 for a refused login, 502 when the server can't be reached). */
export async function connectImap(box: { imapHost: string; imapPort: number; username: string }, password: string): Promise<ImapFlow> {
  const address = await resolvePublicAddress(box.imapHost);
  const client = new ImapFlow({
    host: address,
    servername: box.imapHost, // the certificate is checked against the name, not the address
    port: box.imapPort,
    secure: box.imapPort === 993,
    doSTARTTLS: box.imapPort === 143 ? true : undefined,
    auth: { user: box.username, pass: password },
    tls: { minVersion: "TLSv1.2" },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  // a socket error after logging in must not crash the process
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (err) {
    safeClose(client);
    throw mailError((err as ImapErr)?.authenticationFailed ? 400 : 502, describeImapError(err, box));
  }
  return client;
}

// ---------------------------------------------------------------------------------------------
// reading: folders, lists, parts
// ---------------------------------------------------------------------------------------------

export const asFolder = (v: unknown): string => {
  const s = v === undefined || v === "" || v === null ? "INBOX" : typeof v === "string" ? v : "";
  if (!s || s.length > 512 || /[\r\n\0]/.test(s)) throw mailError(400, "Invalid folder");
  return s;
};
export const asUid = (v: unknown): string => {
  const s = String(v ?? "");
  if (!/^[1-9]\d{0,9}$/.test(s) || Number(s) > 4294967295) throw mailError(400, "Invalid email id");
  return s;
};
export const asPage = (v: unknown): number => {
  if (v === undefined || v === "" || v === null) return 1;
  const s = String(v);
  if (!/^[1-9]\d{0,4}$/.test(s)) throw mailError(400, "Invalid page");
  return Number(s);
};
export const asPart = (v: unknown): string => {
  const s = String(v ?? "");
  if (!/^\d{1,3}(\.\d{1,3}){0,9}$/.test(s)) throw mailError(400, "Invalid attachment");
  return s;
};

export const SPECIAL: Record<string, string> = { "\\Inbox": "inbox", "\\Sent": "sent", "\\Drafts": "drafts", "\\Trash": "trash", "\\Junk": "junk", "\\Archive": "archive" };
export const SPECIAL_ORDER = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

interface Addr {
  name?: string;
  address?: string;
}
export const person = (a: Addr | undefined | null) => ({ name: a?.name ?? "", address: a?.address ?? "" });
export const people = (list: Addr[] | undefined) => (Array.isArray(list) ? list.map(person) : []);

type Structure = MessageStructureObject & { dispositionParameters?: Record<string, string>; parameters?: Record<string, string>; id?: string; part?: string; size?: number; encoding?: string };
const filenameOf = (node: Structure): string => node.dispositionParameters?.filename ?? node.parameters?.name ?? "";

/** Decoded size of a part, roughly: base64 grows things by a third. */
export const partSize = (node: Structure): number => {
  const size = Number(node.size) || 0;
  return String(node.encoding ?? "").toLowerCase() === "base64" ? Math.floor((size * 3) / 4) : size;
};

export interface AttachmentInfo {
  part: string;
  filename: string;
  size: number;
  contentType: string;
}

/** The attachments in a body structure: parts sent as attachments, or with a file name that are not the message's own text or an image shown inside it. */
export function attachmentsOf(structure: MessageStructureObject | undefined): AttachmentInfo[] {
  const found: AttachmentInfo[] = [];
  const walk = (n: Structure | undefined) => {
    if (!n) return;
    if (Array.isArray(n.childNodes) && n.childNodes.length) {
      n.childNodes.forEach((c) => walk(c as Structure));
      return;
    }
    const type = String(n.type ?? "").toLowerCase();
    const disposition = String(n.disposition ?? "").toLowerCase();
    const filename = filenameOf(n);
    const embedded = disposition === "inline" && n.id && type.startsWith("image/");
    const isText = (type === "text/plain" || type === "text/html") && !filename;
    if (disposition === "attachment" || (filename && !embedded && !isText) || (type === "message/rfc822" && n !== structure)) {
      found.push({ part: n.part ?? "1", filename: filename || `attachment-${n.part ?? "1"}`, size: partSize(n), contentType: type || "application/octet-stream" });
    }
  };
  walk(structure as Structure | undefined);
  return found;
}

export function findPart(node: MessageStructureObject | undefined, part: string): Structure | null {
  const n = node as Structure | undefined;
  if (!n) return null;
  if ((n.part ?? "1") === part && !(Array.isArray(n.childNodes) && n.childNodes.length)) return n;
  for (const child of n.childNodes ?? []) {
    const hit = findPart(child, part);
    if (hit) return hit;
  }
  return null;
}

export const flagsOf = (msg: { flags?: Set<string> | string[] }): Set<string> => (msg.flags instanceof Set ? msg.flags : new Set(msg.flags ?? []));
export const listFlags = (f: ListResponse): Set<string> => (f.flags instanceof Set ? f.flags : new Set(f.flags ?? []));
export const asIso = (d: unknown): string | null => {
  const t = d ? new Date(d as string) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString() : null;
};

export interface ListEntry {
  uid: number;
  from: { name: string; address: string } | null;
  to: { name: string; address: string }[];
  subject: string;
  date: string | null;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
  size: number;
}

/** One line of the message list. */
export function listEntry(msg: FetchMessageObject): ListEntry {
  const flags = flagsOf(msg);
  const env = msg.envelope ?? {};
  return {
    uid: msg.uid,
    from: env.from?.[0] ? person(env.from[0]) : null,
    to: people(env.to),
    subject: env.subject ?? "",
    date: asIso(env.date ?? msg.internalDate),
    seen: flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    answered: flags.has("\\Answered"),
    hasAttachments: attachmentsOf(msg.bodyStructure).length > 0,
    size: Number(msg.size) || 0,
  };
}

/** A file name safe for a Content-Disposition header: no paths, quotes or control characters, with an ASCII fallback. */
export function safeFilename(name: string): string {
  const clean =
    String(name || "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/g, "_")
      .replace(/^[.\s]+/, "")
      .trim()
      .slice(0, 150) || "attachment";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/[%;]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

// ---------------------------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------------------------

export const MAX_RECIPIENTS = 50;
export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
export const MAX_SEND_BYTES = 20 * 1024 * 1024;
export const MAX_BODY_CHARS = 256 * 1024;
export const MAX_ATTACHMENTS = 20;
export const SENDS_PER_HOUR = 30;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const LABELS = { to: "To", cc: "Cc", bcc: "Bcc" } as const;
const MB = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

export interface Recipient {
  name: string;
  address: string;
}

function asRecipients(value: unknown, field: keyof typeof LABELS): Recipient[] {
  if (value === undefined || value === null || value === "") return [];
  const list = Array.isArray(value) ? value : [value];
  if (list.length > MAX_RECIPIENTS) throw mailError(400, `Send to at most ${MAX_RECIPIENTS} people at once`);
  return list.map((item) => {
    const raw = (typeof item === "string" ? { address: item } : item && typeof item === "object" ? item : {}) as { address?: unknown; name?: unknown };
    const address = typeof raw.address === "string" ? raw.address.trim() : "";
    if (!address || address.length > 254 || !EMAIL_RE.test(address)) {
      const shown = address ? `"${address.replace(CONTROL, "").slice(0, 80)}"` : "An empty address";
      throw mailError(400, `${shown} in ${LABELS[field]} is not a valid email address`);
    }
    const name = typeof raw.name === "string" ? raw.name.replace(CONTROL, " ").trim().slice(0, 100) : "";
    return { name, address };
  });
}

const asBody = (v: unknown, what: string): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw mailError(400, `Invalid ${what}`);
  if (v.length > MAX_BODY_CHARS) throw mailError(413, "The message is too long to send from here.");
  return v;
};

/** A file name for an attachment: no paths or control characters. */
export const attachmentName = (name: unknown): string =>
  String(name ?? "").replace(CONTROL, "").replace(/[\\/]+/g, "_").replace(/^[.\s]+/, "").trim().slice(0, 150) || "attachment";

const asSource = (v: unknown, what: string): { folder: string; uid: string } => {
  if (!v || typeof v !== "object") throw mailError(400, `Invalid ${what}`);
  const o = v as { folder?: unknown; uid?: unknown };
  return { folder: asFolder(o.folder), uid: asUid(o.uid) };
};

export interface SendInput {
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  text: string;
  html: string;
  attachments: { filename: string; contentType: string; content: Buffer }[];
  uploaded: number;
  reply: { folder: string; uid: string } | null;
  forward: { folder: string; uid: string; parts: string[] } | null;
}

/** The body of a send, checked, with the uploaded files decoded. */
export function asSendInput(body: unknown): SendInput {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const to = asRecipients(b.to, "to");
  const cc = asRecipients(b.cc, "cc");
  const bcc = asRecipients(b.bcc, "bcc");
  const everyone = to.length + cc.length + bcc.length;
  if (!everyone) throw mailError(400, "Add at least one recipient");
  if (everyone > MAX_RECIPIENTS) throw mailError(400, `Send to at most ${MAX_RECIPIENTS} people at once`);
  if (b.subject !== undefined && b.subject !== null && typeof b.subject !== "string") throw mailError(400, "Invalid subject");
  const subject = String(b.subject ?? "").replace(CONTROL, " ").trim().slice(0, 900);
  const text = asBody(b.text, "message");
  const html = asBody(b.html, "message");

  const files = b.attachments === undefined || b.attachments === null ? [] : b.attachments;
  if (!Array.isArray(files)) throw mailError(400, "Invalid attachments");
  let uploaded = 0;
  const attachments = files.map((f: unknown) => {
    const file = f as { data?: unknown; filename?: unknown; contentType?: unknown } | null;
    if (!file || typeof file !== "object" || typeof file.data !== "string" || file.data.length > MAX_UPLOAD_BYTES * 2 || !BASE64.test(file.data)) throw mailError(400, "An attachment could not be read. Attach it again.");
    const content = Buffer.from(file.data, "base64");
    uploaded += content.length;
    if (uploaded > MAX_UPLOAD_BYTES) throw mailError(413, `Attachments are too large: up to ${MB(MAX_UPLOAD_BYTES)} of files can be added at once.`);
    const type = typeof file.contentType === "string" && CONTENT_TYPE.test(file.contentType) ? file.contentType.toLowerCase() : "application/octet-stream";
    return { filename: attachmentName(file.filename), contentType: type, content };
  });

  const reply = b.reply ? asSource(b.reply, "reply") : null;
  let forward: SendInput["forward"] = null;
  if (b.forward) {
    const f = asSource(b.forward, "forward");
    const parts = (b.forward as { parts?: unknown }).parts ?? [];
    if (!Array.isArray(parts)) throw mailError(400, "Invalid attachment");
    forward = { ...f, parts: [...new Set(parts.map(asPart))] };
  }
  if (reply && forward) throw mailError(400, "Reply or forward, not both");
  if (attachments.length + (forward?.parts.length ?? 0) > MAX_ATTACHMENTS) throw mailError(400, `Attach at most ${MAX_ATTACHMENTS} files`);
  return { to, cc, bcc, subject, text, html, attachments, uploaded, reply, forward };
}

/** Message-ID and References of an email, from its raw header lines: the ids only. */
export function threadHeaders(raw: Buffer | string | undefined): { messageId: string | null; references: string[] } {
  const headers = String(raw ?? "").replace(/\r?\n[ \t]+/g, " ");
  const ids = (name: string) => {
    const line = new RegExp(`^${name}:(.*)$`, "im").exec(headers);
    return line ? (line[1]!.match(/<[^<>\s"]{1,250}>/g) ?? []) : [];
  };
  return { messageId: ids("message-id")[0] ?? null, references: ids("references") };
}

/** In-Reply-To and References for a reply to `original`: the original's chain plus the original (the last 20). */
export function replyThreading(original: { messageId: string | null; references: string[] }): { inReplyTo?: string; references?: string[] } {
  if (!original.messageId) return {};
  const chain = [...original.references.filter((id) => id !== original.messageId), original.messageId].slice(-20);
  return { inReplyTo: original.messageId, references: chain };
}

export interface SmtpBox {
  username: string;
  smtpHost: string;
  smtpPort: number;
}

/** The person's outgoing server (their login), at the address that was checked, with the name kept for the certificate. 465 is TLS from the start; the rest require STARTTLS. */
export function mailboxTransport(box: SmtpBox, password: string, address: string) {
  const port = box.smtpPort;
  return nodemailer.createTransport({
    host: address,
    port,
    secure: port === 465,
    requireTLS: port !== 465, // never send the password unencrypted
    auth: { user: box.username, pass: password },
    tls: { servername: box.smtpHost, minVersion: "TLSv1.2" },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    logger: false,
    debug: false,
  });
}

type SmtpErr = { code?: string; responseCode?: number; rejected?: unknown[] };
export const smtpErrorCode = (err: unknown): string => {
  const e = (err ?? {}) as SmtpErr;
  return `${String(e.code ?? (err as Error)?.name ?? "error")}${e.responseCode ? ` ${e.responseCode}` : ""}`;
};

/** What went wrong sending, in plain words. Never the server's reply. */
export function describeSendError(err: unknown, box: SmtpBox): string {
  if (err instanceof ApiError) return err.message;
  const e = (err ?? {}) as SmtpErr;
  const host = box.smtpHost;
  const code = String(e.code ?? "");
  const reply = Number(e.responseCode) || 0;
  if (code === "EAUTH" || reply === 535 || reply === 534) return "Your mail server refused your password for sending. If you changed your email password, enter the new one under Change server settings.";
  if (reply === 552 || reply === 523) return "This email is too large for your mail server. Remove some attachments and try again.";
  if (code === "EENVELOPE") {
    const refused = Array.isArray(e.rejected) ? e.rejected.filter((a): a is string => typeof a === "string") : [];
    return refused.length ? `Your mail server refused to send to ${refused.slice(0, 5).join(", ")}${refused.length > 5 ? " and others" : ""}. Check the address${refused.length > 1 ? "es" : ""}.` : "Your mail server would not send this email from or to these addresses.";
  }
  if (["ENOTFOUND", "EAI_AGAIN", "EDNS"].includes(code)) return `Can't find an outgoing mail server called ${host}. Check it under Change server settings.`;
  if (code === "ETLS" || /CERT|TLS|SSL|ALTNAME|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) return `The secure connection to ${host} failed. Try the other outgoing port (465 or 587) under Change server settings.`;
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) return `Can't reach ${host} on port ${box.smtpPort} to send. Check the outgoing server and port under Change server settings.`;
  if (reply === 550 || reply === 553 || reply === 554) return "Your mail server refused this email (it may look like spam to it, or sending to these people isn't allowed).";
  return "Your mail server didn't accept the email. Try again in a moment.";
}

export const sendStatus = (err: unknown): number => {
  const e = (err ?? {}) as SmtpErr;
  const code = String(e.code ?? "");
  const reply = Number(e.responseCode) || 0;
  if (reply === 552 || reply === 523) return 413;
  if (code === "EAUTH" || reply === 535 || reply === 534 || code === "EENVELOPE" || reply === 550 || reply === 553 || reply === 554) return 400;
  return 502;
};

export const closeTransport = (transport: { close(): void } | undefined): void => {
  try {
    transport?.close();
  } catch {
    // already closed
  }
};

/** Whether sending works with these settings. Used when connecting. */
export async function checkSmtp(box: SmtpBox, password: string): Promise<{ ok: boolean; message: string }> {
  let transport: ReturnType<typeof mailboxTransport> | undefined;
  try {
    if (!SMTP_PORTS.includes(box.smtpPort)) throw mailError(400, `The outgoing mail port must be one of ${SMTP_PORTS.join(", ")}`);
    transport = mailboxTransport(box, password, await resolvePublicAddress(box.smtpHost));
    await transport.verify();
    return { ok: true, message: `Sending works through ${box.smtpHost}.` };
  } catch (err) {
    return { ok: false, message: describeSendError(err, box) };
  } finally {
    closeTransport(transport);
  }
}

const SENT_NAMES = ["sent", "inbox.sent", "inbox/sent", "sent items", "sent messages", "inbox.sent items", "inbox.sent messages"];
const selectable = (folders: ListResponse[]) => (folders ?? []).filter((f) => !listFlags(f).has("\\Noselect"));

/** The Sent folder: the one the server marks \Sent, else the first called Sent (INBOX.Sent on cPanel), or null. */
export function findSentFolder(folders: ListResponse[]): string | null {
  const usable = selectable(folders);
  const special = usable.find((f) => f.specialUse === "\\Sent");
  if (special) return special.path;
  for (const name of SENT_NAMES) {
    const hit = usable.find((f) => f.path.toLowerCase() === name);
    if (hit) return hit.path;
  }
  return null;
}

const TRASH_NAMES = ["trash", "inbox.trash", "inbox/trash", "deleted items", "inbox.deleted items", "inbox/deleted items", "deleted messages", "inbox.deleted messages"];

/** The Trash folder: the one the server marks \Trash, else Trash (INBOX.Trash on cPanel), else Deleted Items, or null. */
export function findTrashFolder(folders: ListResponse[]): string | null {
  const usable = selectable(folders);
  const special = usable.find((f) => f.specialUse === "\\Trash");
  if (special) return special.path;
  for (const name of TRASH_NAMES) {
    const hit = usable.find((f) => f.path.toLowerCase() === name);
    if (hit) return hit.path;
  }
  return null;
}
export { selectable };

// ---------------------------------------------------------------------------------------------
// managing: uids and search
// ---------------------------------------------------------------------------------------------

export const MAX_UIDS = 200;
export const MAX_SEARCH_RESULTS = 500;
export const MAX_QUERY_CHARS = 200;

/** The emails to act on: 1 to 200 uids, each checked, without repeats. */
export function asUids(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) throw mailError(400, "Choose at least one email");
  if (v.length > MAX_UIDS) throw mailError(400, `Choose at most ${MAX_UIDS} emails at a time`);
  return [...new Set(v.map(asUid))];
}

export const asOptionalBool = (v: unknown, what: string): boolean | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw mailError(400, `Invalid ${what}`);
  return v;
};

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const asDay = (v: unknown, what: string): Date | null => {
  if (v === undefined || v === "" || v === null) return null;
  const m = DAY.exec(String(v));
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!d || d.toISOString().slice(0, 10) !== String(v)) throw mailError(400, `Invalid ${what} date`);
  return d;
};
const asFlag = (v: unknown) => v === "1" || v === "true" || v === true;

/** The search from the query: the IMAP SEARCH object, checked. */
export function asSearch(query: Record<string, unknown>) {
  const raw = query.q === undefined || query.q === null ? "" : typeof query.q === "string" ? query.q : null;
  if (raw === null) throw mailError(400, "Invalid search");
  const q = raw.replace(CONTROL, " ").trim();
  if (q.length > MAX_QUERY_CHARS) throw mailError(400, `Search for at most ${MAX_QUERY_CHARS} characters`);
  const since = asDay(query.since, "from");
  const before = asDay(query.before, "to");
  if (since && before && since > before) throw mailError(400, "The from date is after the to date");
  const unread = asFlag(query.unread);
  const attachments = asFlag(query.attachments);
  if (!q && !unread && !attachments && !since && !before) throw mailError(400, "Type something to search for");

  const search: Record<string, unknown> = {};
  if (q) search.or = [{ subject: q }, { from: q }, { to: q }, { body: q }];
  if (unread) search.seen = false;
  // IMAP has no "has attachments": an email with files is (almost always) multipart/mixed
  if (attachments) search.header = { "content-type": "multipart/mixed" };
  if (since) search.since = since;
  // "to" is inclusive: before the next day
  if (before) search.before = new Date(before.getTime() + 24 * 60 * 60 * 1000);
  return { search, echo: { q, unread, attachments, since: since ? String(query.since) : null, before: before ? String(query.before) : null } };
}
