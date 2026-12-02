"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { callUncontracted } from "../../../data/client";
import { useMember } from "../../../data/member";
import { describeError } from "../../../errors";

/**
 * The data module of "My mailbox" (a person's own IMAP/SMTP mailbox; docs/MY_MAILBOX.md). The routes are under /api/orgs/{org}/mailbox and are
 * not in the frozen V1 contract yet, so they are called through `callUncontracted` (same error envelope as every other call).
 */

export interface MailPerson {
  name: string;
  address: string;
}
export interface MailAttachment {
  part: string;
  filename: string;
  size: number;
  contentType: string;
}
export interface MailAccount {
  email: string;
  imapHost: string;
  imapPort: number;
  username: string;
  smtpHost: string;
  smtpPort: number;
  connectedAt: string;
  lastOkAt: string | null;
  lastError: string | null;
  passwordSet: boolean;
}
export interface MailDefaults {
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}
export interface MailFolder {
  path: string;
  name: string;
  special: string | null;
  unread: number;
  total: number;
  delimiter: string;
}
export interface MailListEntry {
  uid: number;
  from: MailPerson | null;
  to: MailPerson[];
  subject: string;
  date: string | null;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
  size: number;
}
export interface MailPage {
  folder: string;
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  capped?: boolean;
  messages: MailListEntry[];
}
export interface MailMessage {
  uid: number;
  folder: string;
  subject: string;
  from: MailPerson[];
  to: MailPerson[];
  cc: MailPerson[];
  replyTo: MailPerson[];
  date: string | null;
  messageId: string | null;
  seen: boolean;
  flagged: boolean;
  html: string | null;
  text: string;
  attachments: MailAttachment[];
}
export interface MailServers {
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
export interface ConnectForm {
  email: string;
  imapHost: string;
  imapPort: number;
  username: string;
  smtpHost: string;
  smtpPort: number;
  password: string;
}
export interface SendBody {
  to: MailPerson[];
  cc: MailPerson[];
  bcc: MailPerson[];
  subject: string;
  text: string;
  attachments: { filename: string; contentType: string; data: string }[];
  reply?: { folder: string; uid: number };
  forward?: { folder: string; uid: number; parts: string[] };
}
export interface Search {
  q: string;
  unread: boolean;
  attachments: boolean;
  since: string;
  before: string;
}
export const NO_SEARCH: Search = { q: "", unread: false, attachments: false, since: "", before: "" };
export const isSearching = (s: Search) => Boolean(s.q.trim() || s.unread || s.attachments || s.since || s.before);

/** The plain sentence the server wrote for the person (the mail errors are all written for people), else the standard wording. */
export function mailMessageOf(err: unknown): string {
  const e = err as { status?: number; envelope?: { message?: string } } | null;
  if (e && typeof e.status === "number" && [400, 404, 409, 413, 429, 500, 502, 503].includes(e.status) && e.envelope?.message) return e.envelope.message;
  return describeError(err).body;
}

const qs = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "" && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export function useMailboxApi(enabled: boolean) {
  const { orgSlug } = useMember();
  const base = `/api/orgs/${encodeURIComponent(orgSlug)}/mailbox`;
  const client = useQueryClient();
  const key = (...rest: unknown[]) => ["mailbox", orgSlug, ...rest];
  const call = <T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) => callUncontracted<T>(method, `${base}${path}`, body);
  const refreshAll = () => client.invalidateQueries({ queryKey: ["mailbox", orgSlug] });

  const account = useQuery({ queryKey: key("account"), queryFn: () => call<{ account: MailAccount | null; defaults: MailDefaults }>("GET", "/account"), enabled, staleTime: 60_000 });
  const connected = Boolean(account.data?.account);

  return {
    account,
    connected,
    base,
    key,
    refreshAll,
    useFolders: (on = true) => useQuery({ queryKey: key("folders"), queryFn: () => call<{ folders: MailFolder[] }>("GET", "/folders"), enabled: enabled && connected && on, staleTime: 30_000, retry: false }),
    useMessages: (folder: string, page: number, search: Search, on = true) =>
      useQuery({
        queryKey: key("messages", folder, page, search),
        queryFn: () =>
          isSearching(search)
            ? call<MailPage>("GET", `/search${qs({ folder, page, q: search.q.trim(), unread: search.unread || undefined, attachments: search.attachments || undefined, since: search.since, before: search.before })}`)
            : call<MailPage>("GET", `/messages${qs({ folder, page })}`),
        enabled: enabled && connected && on,
        retry: false,
      }),
    useMessage: (folder: string, uid: number | null) =>
      useQuery({ queryKey: key("message", folder, uid), queryFn: () => call<{ message: MailMessage }>("GET", `/message${qs({ folder, uid: uid ?? undefined })}`), enabled: enabled && connected && uid !== null, retry: false, staleTime: Infinity }),
    useUnread: () => useQuery({ queryKey: key("unread"), queryFn: () => call<{ connected: boolean; unread: number }>("GET", "/unread"), enabled: enabled && connected, refetchInterval: 120_000, retry: false }),
    servers: (email: string) => call<MailServers>("GET", `/servers${qs({ email })}`),
    test: useMutation({ mutationFn: (b: ConnectForm | Partial<ConnectForm>) => call<{ ok: boolean; message: string }>("POST", "/test", b) }),
    save: useMutation({ mutationFn: (b: ConnectForm | Partial<ConnectForm>) => call<{ account: MailAccount; smtp: { ok: boolean; message: string } }>("PUT", "/account", b), onSuccess: () => void refreshAll() }),
    disconnect: useMutation({ mutationFn: () => call<{ ok: boolean }>("DELETE", "/account"), onSuccess: () => void refreshAll() }),
    send: useMutation({ mutationFn: (b: SendBody) => call<{ ok: boolean; savedToSent: boolean; rejected: string[]; message: string }>("POST", "/send", b), onSuccess: () => void refreshAll() }),
    flags: useMutation({ mutationFn: (b: { folder: string; uids: number[]; seen?: boolean; flagged?: boolean }) => call<{ ok: boolean }>("POST", "/flags", b), onSuccess: () => void refreshAll() }),
    move: useMutation({ mutationFn: (b: { folder: string; uids: number[]; to: string }) => call<{ ok: boolean }>("POST", "/move", b), onSuccess: () => void refreshAll() }),
    remove: useMutation({ mutationFn: (b: { folder: string; uids: number[]; permanent?: boolean }) => call<{ ok: boolean; permanent: boolean }>("POST", "/delete", b), onSuccess: () => void refreshAll() }),
    logOnRecord: useMutation({ mutationFn: (b: { folder: string; uid: number; companyId?: string; contactId?: string; leadId?: string; dealId?: string }) => call<{ ok: boolean; alreadyLogged: boolean }>("POST", "/log", b) }),
    attachmentUrl: (folder: string, uid: number, part: string) => `${base}/attachment${qs({ folder, uid, part })}`,
  };
}
