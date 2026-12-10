"use client";

import { Archive, Eye, EyeOff, Flag, Link2, Forward, ImageOff, Inbox, Mail, MailOpen, Paperclip, PenSquare, RefreshCw, Reply, ReplyAll, Search, Send, Settings2, Star, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Banner, Button, IconButton } from "../../../components/basics";
import { Checkbox, Input, Textarea } from "../../../components/forms";
import { ConfirmDialog, Dialog } from "../../../components/overlays";
import { EmptyState, LoadingState } from "../../../components/states";
import { useToast } from "../../../components/toast";
import { type ComposeDraft, fileSize, fileToBase64, forwardDraft, newDraft, parseRecipients, replyDraft } from "./mailCompose";
import { MAIL_SANDBOX, hasRemoteContent, linkifyText, mailSrcDoc } from "./mailHtml";
import { mailLinkFields, type RecordRef } from "../api";
import { RecordPicker } from "../RecordPicker";
import { type ConnectForm, type MailAccount, type MailListEntry, type MailMessage, NO_SEARCH, type Search as SearchState, isSearching, mailMessageOf, useMailboxApi } from "./mailboxApi";

type Api = ReturnType<typeof useMailboxApi>;

const MAX_UPLOAD = 3 * 1024 * 1024;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const nameOf = (p: { name: string; address: string } | null) => (p ? p.name || p.address : "(no sender)");

/**
 * My mailbox: the person's own mailbox (IMAP to read, SMTP to send) inside the CRM, like Figbloom HR's mail (docs/MY_MAILBOX.md). Folders, the list,
 * a safe reader (HTML in a sandboxed frame, remote images blocked until asked for), search, compose, reply, reply all, forward with attachments,
 * read/unread, flag, move and delete. No mail is stored here: every action logs in to the mail server, does one thing and logs out.
 */
export function MyMailbox({ enabled }: { enabled: boolean }) {
  const api = useMailboxApi(enabled);
  if (api.account.isLoading) return <LoadingState label="Checking your mailbox" />;
  if (api.account.error) return <Banner tone="danger" title="Your mailbox could not be checked.">{mailMessageOf(api.account.error)}</Banner>;
  const account = api.account.data?.account ?? null;
  if (!account) return <ConnectPanel api={api} account={null} defaults={api.account.data?.defaults} onDone={() => undefined} />;
  return <Mailbox api={api} account={account} />;
}

/* Connect --------------------------------------------------------------------------------------------------------------------------- */

const EMAIL_OK = /^\S+@\S+\.\S+$/;

/**
 * Connect your mailbox, laid out like the Figbloom HR platform: the person's email (filled in from their sign-in), the password with a
 * show/hide eye, and one line saying which mail server was found ("Mail server: mail.figbloom.org, port 993; sending through ..., port 465")
 * with "Change server settings" for the rare case it is wrong. The servers are looked up as soon as there is an address, so most people only
 * type their password. Test connection tries both reading and sending without saving; Connect saves only when logging in works.
 */
function ConnectPanel({ api, account, defaults, onDone, onCancel }: { api: Api; account: MailAccount | null; defaults?: { email: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }; onDone: () => void; onCancel?: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState<ConnectForm>({
    email: account?.email ?? defaults?.email ?? "",
    imapHost: account?.imapHost ?? defaults?.imapHost ?? "",
    imapPort: account?.imapPort ?? defaults?.imapPort ?? 993,
    username: account?.username ?? "",
    smtpHost: account?.smtpHost ?? defaults?.smtpHost ?? "",
    smtpPort: account?.smtpPort ?? defaults?.smtpPort ?? 465,
    password: "",
  });
  const [advanced, setAdvanced] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [note, setNote] = useState<{ tone: "info" | "warning" | "danger" | "success"; text: string } | null>(null);
  const [finding, setFinding] = useState(false);
  // once the person has typed a server name themselves, a lookup never overwrites it
  const edited = useRef(Boolean(account));
  const set = (patch: Partial<ConnectForm>) => setForm((f) => ({ ...f, ...patch }));

  async function find(email: string) {
    if (!EMAIL_OK.test(email.trim()) || edited.current) return;
    setFinding(true);
    try {
      const found = await api.servers(email.trim());
      if (!edited.current) set({ imapHost: found.imapHost, imapPort: found.imapPort, smtpHost: found.smtpHost, smtpPort: found.smtpPort });
      setNote(found.note ? { tone: found.supported ? "info" : "warning", text: found.note } : null);
    } catch {
      // the lookup is a convenience: the suggested server stays, and "Change server settings" is there
    } finally {
      setFinding(false);
    }
  }
  useEffect(() => {
    if (!account) void find(form.email);
    // the address from the sign-in is looked up once, when the panel opens
  }, []);

  const body = () => ({ ...form, email: form.email.trim(), username: form.username.trim() || form.email.trim(), password: form.password });
  const busy = api.test.isPending || api.save.isPending;
  const missing = !EMAIL_OK.test(form.email.trim()) ? "Enter your email address." : !form.password && !account ? "Enter your mailbox password." : !form.imapHost.trim() ? "Enter your mail server under Change server settings." : undefined;

  return (
    <section className="fb-mbx__connect" aria-labelledby="fb-mbx-connect-title">
      <div className="fb-mbx__connecthead">
        <span className="fb-mbx__connecticon" aria-hidden="true"><Mail size={20} /></span>
        <div>
          <h2 id="fb-mbx-connect-title">{account ? "Change your mailbox settings" : "Connect your mailbox"}</h2>
          <p>Read and send your work email here. Enter your email address and its password; your password is stored encrypted and only you can use this mailbox.</p>
        </div>
      </div>

      {note ? <Banner tone={note.tone} title={note.tone === "success" ? "Connected" : note.tone === "danger" ? "It did not work" : "Note"}>{note.text}</Banner> : null}

      <div className="fb-mbx__form">
        <Input
          label="Email address"
          required
          type="email"
          autoComplete="email"
          value={form.email}
          onChange={(e) => set({ email: e.target.value })}
          onBlur={() => void find(form.email)}
        />
        <div>
          <div className="fb-mbx__pw">
            <Input
              label={account ? "Password (leave empty to keep the saved one)" : "Password"}
              required={!account}
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={form.password}
              onChange={(e) => set({ password: e.target.value })}
            />
            <IconButton className="fb-mbx__eye" label={showPassword ? "Hide password" : "Show password"} pressed={showPassword} onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            </IconButton>
          </div>
          <p className="fb-mbx__hint">The password you use for webmail or your mail app.</p>
        </div>

        <p className="fb-mbx__server" aria-live="polite">
          {form.imapHost ? (
            <>
              Mail server: <strong>{form.imapHost}</strong>, port {form.imapPort}; sending through {form.smtpHost || form.imapHost}, port {form.smtpPort}.
            </>
          ) : finding ? (
            "Looking for your mail server..."
          ) : (
            "We could not find your mail server yet. Open Change server settings to enter it."
          )}
          <br />
          <button type="button" className="fb-mbx__link" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>Change server settings</button>
        </p>

        {advanced ? (
          <div className="fb-mbx__advanced">
            <Input label="Username" help="Usually your full email address." value={form.username} placeholder={form.email} onChange={(e) => set({ username: e.target.value })} />
            <div className="fb-mbx__row">
              <Input label="Incoming mail server (IMAP)" required value={form.imapHost} onChange={(e) => { edited.current = true; set({ imapHost: e.target.value }); }} />
              <Input label="Port" inputMode="numeric" value={String(form.imapPort)} help="993 (SSL/TLS) or 143" onChange={(e) => { edited.current = true; set({ imapPort: Number(e.target.value) || 0 }); }} />
            </div>
            <div className="fb-mbx__row">
              <Input label="Outgoing mail server (SMTP)" value={form.smtpHost} onChange={(e) => { edited.current = true; set({ smtpHost: e.target.value }); }} />
              <Input label="Port" inputMode="numeric" value={String(form.smtpPort)} help="465, 587, 25 or 2525" onChange={(e) => { edited.current = true; set({ smtpPort: Number(e.target.value) || 0 }); }} />
            </div>
          </div>
        ) : null}
      </div>

      <div className="fb-mbx__actions">
        <Button
          disabledReason={busy ? "Working." : missing}
          onClick={() => api.test.mutate(body(), { onSuccess: (r) => setNote({ tone: r.ok ? "success" : "danger", text: r.message }), onError: (e) => setNote({ tone: "danger", text: mailMessageOf(e) }) })}
        >
          Test connection
        </Button>
        <Button
          variant="primary"
          disabledReason={busy ? "Connecting." : missing}
          onClick={() =>
            api.save.mutate(body(), {
              onSuccess: (r) => {
                toast.show({ message: r.smtp.ok ? "Mailbox connected." : `Mailbox connected for reading. Sending: ${r.smtp.message}`, tone: r.smtp.ok ? "success" : "info" });
                onDone();
              },
              onError: (e) => setNote({ tone: "danger", text: mailMessageOf(e) }),
            })
          }
        >
          {account ? "Save" : "Connect"}
        </Button>
        {onCancel ? <Button variant="ghost" onClick={onCancel}>Cancel</Button> : null}
      </div>
    </section>
  );
}

/* The mailbox ----------------------------------------------------------------------------------------------------------------------- */

function Mailbox({ api, account }: { api: Api; account: MailAccount }) {
  const toast = useToast();
  const [folder, setFolder] = useState("INBOX");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState<SearchState>(NO_SEARCH);
  const [typed, setTyped] = useState<SearchState>(NO_SEARCH);
  const [filters, setFilters] = useState(false);
  const [openUid, setOpenUid] = useState<number | null>(null);
  const [compose, setCompose] = useState<ComposeDraft | null>(null);
  const [settings, setSettings] = useState(false);
  const [confirm, setConfirm] = useState<{ uids: number[]; permanent: boolean } | "disconnect" | null>(null);

  const folders = api.useFolders();
  const list = api.useMessages(folder, page, search);
  const message = api.useMessage(folder, openUid);
  const unread = api.useUnread();
  const fail = (e: unknown) => toast.show({ message: mailMessageOf(e), tone: "danger" });
  const current = folders.data?.folders.find((f) => f.path === folder);
  const inTrash = current?.special === "trash";
  const messages = list.data?.messages ?? [];

  useEffect(() => {
    setPage(1);
    setOpenUid(null);
  }, [folder, search]);

  function refresh() {
    void api.refreshAll();
  }
  const mark = (uids: number[], patch: { seen?: boolean; flagged?: boolean }) => api.flags.mutate({ folder, uids, ...patch }, { onError: fail });
  function open(m: MailListEntry) {
    setOpenUid(m.uid);
  }

  if (settings) return <ConnectPanel api={api} account={account} onDone={() => setSettings(false)} onCancel={() => setSettings(false)} />;

  return (
    <div className="fb-mbx">
      <div className="fb-mbx__bar">
        <div className="fb-mbx__who">
          <strong>{account.email}</strong>
          <span>{account.imapHost}</span>
        </div>
        <form
          className="fb-mbx__search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(typed);
          }}
        >
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Search this folder" placeholder="Search this folder" value={typed.q} onChange={(e) => setTyped({ ...typed, q: e.target.value })} />
          <Button type="button" variant="ghost" size="sm" aria-expanded={filters} onClick={() => setFilters((f) => !f)}>Filters</Button>
        </form>
        <Button variant="ghost" aria-label="Refresh" onClick={refresh}><RefreshCw size={16} aria-hidden="true" /></Button>
        <Button variant="ghost" aria-label="Server settings" onClick={() => setSettings(true)}><Settings2 size={16} aria-hidden="true" /></Button>
      </div>

      {filters ? (
        <div className="fb-mbx__filters">
          <Checkbox label="Unread only" checked={typed.unread} onChange={(e) => setTyped({ ...typed, unread: e.target.checked })} />
          <Checkbox label="Has attachments" checked={typed.attachments} onChange={(e) => setTyped({ ...typed, attachments: e.target.checked })} />
          <Input label="From date" type="date" value={typed.since} onChange={(e) => setTyped({ ...typed, since: e.target.value })} />
          <Input label="To date" type="date" value={typed.before} onChange={(e) => setTyped({ ...typed, before: e.target.value })} />
          <Button variant="primary" onClick={() => setSearch(typed)}>Search</Button>
          <Button onClick={() => { setTyped(NO_SEARCH); setSearch(NO_SEARCH); }}>Clear</Button>
        </div>
      ) : null}

      {account.lastError ? <Banner tone="warning" icon={<TriangleAlert size={16} />} title="The last connection did not work.">{account.lastError}</Banner> : null}

      <div className="fb-mbx__grid">
        <aside className="fb-mbx__folders" aria-label="Folders">
          <Button variant="primary" onClick={() => setCompose(newDraft())}><PenSquare size={16} aria-hidden="true" /> New message</Button>
          {folders.isLoading ? <LoadingState label="Loading folders" /> : folders.error ? <p className="fb-comm__note">{mailMessageOf(folders.error)}</p> : (
            <ul>
              {(folders.data?.folders ?? []).map((f) => (
                <li key={f.path}>
                  <button type="button" className="fb-mbx__folder" aria-current={f.path === folder ? "true" : undefined} onClick={() => { setFolder(f.path); setTyped(NO_SEARCH); setSearch(NO_SEARCH); }}>
                    {f.special === "inbox" ? <Inbox size={15} aria-hidden="true" /> : f.special === "trash" ? <Trash2 size={15} aria-hidden="true" /> : f.special === "sent" ? <Send size={15} aria-hidden="true" /> : f.special === "archive" ? <Archive size={15} aria-hidden="true" /> : <Mail size={15} aria-hidden="true" />}
                    <span>{f.name}</span>
                    {f.unread ? <Badge tone="info">{f.unread}</Badge> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button variant="ghost" onClick={() => setConfirm("disconnect")}>Disconnect mailbox</Button>
        </aside>

        <section className="fb-mbx__list" aria-label="Messages">
          {isSearching(search) ? <p className="fb-comm__note">Search results in {current?.name ?? folder}{list.data?.capped ? " (the newest 500)" : ""}.</p> : null}
          {list.isLoading ? <LoadingState label="Loading mail" /> : list.error ? (
            <EmptyState icon={<TriangleAlert size={22} />} title="Your mail could not be loaded" body={mailMessageOf(list.error)} action={<Button onClick={refresh}>Try again</Button>} />
          ) : messages.length === 0 ? (
            <EmptyState icon={<Inbox size={22} />} title={isSearching(search) ? "No messages match" : "Nothing here"} body={isSearching(search) ? "Try other words or clear the filters." : "This folder has no email."} />
          ) : (
            <>
              <ul>
                {messages.map((m) => (
                  <li key={m.uid}>
                    <button type="button" className="fb-mail__row" data-unread={m.seen ? undefined : ""} aria-current={openUid === m.uid ? "true" : undefined} onClick={() => open(m)}>
                      <span className="fb-mail__top"><strong>{folder === "INBOX" || !current?.special || current.special === "inbox" ? nameOf(m.from) : `To ${m.to[0] ? nameOf(m.to[0]) : "(no recipient)"}`}</strong><time>{when(m.date)}</time></span>
                      <span className="fb-mail__subject">{m.subject || "(no subject)"}</span>
                      <span className="fb-mail__badges">
                        {!m.seen ? <Badge tone="info">Unread</Badge> : null}
                        {m.flagged ? <Badge tone="warning">Flagged</Badge> : null}
                        {m.answered ? <Badge>Replied</Badge> : null}
                        {m.hasAttachments ? <Badge><Paperclip size={11} aria-hidden="true" /> File</Badge> : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="fb-mbx__pager">
                <Button size="sm" disabledReason={page <= 1 ? "This is the first page." : undefined} onClick={() => setPage((p) => p - 1)}>Newer</Button>
                <span>Page {page} · {list.data?.total ?? 0} emails</span>
                <Button size="sm" disabledReason={!list.data?.hasMore ? "This is the last page." : undefined} onClick={() => setPage((p) => p + 1)}>Older</Button>
              </div>
            </>
          )}
        </section>

        <section className="fb-mbx__reader" aria-label="Reading pane">
          {openUid === null ? (
            <EmptyState icon={<Mail size={22} />} title="Choose an email to read it" />
          ) : message.isLoading ? (
            <LoadingState label="Opening the email" />
          ) : message.error || !message.data ? (
            <EmptyState icon={<TriangleAlert size={22} />} title="This email could not be opened" body={mailMessageOf(message.error)} />
          ) : (
            <Reader
              api={api}
              m={message.data.message}
              own={account.email}
              onReply={(all) => setCompose(replyDraft(message.data!.message, account.email, all))}
              onForward={() => setCompose(forwardDraft(message.data!.message))}
              onToggleRead={() => mark([openUid], { seen: !message.data!.message.seen })}
              onFlag={() => mark([openUid], { flagged: !message.data!.message.flagged })}
              onDelete={() => (inTrash ? setConfirm({ uids: [openUid], permanent: true }) : api.remove.mutate({ folder, uids: [openUid] }, { onSuccess: () => { toast.show({ message: "Moved to Trash.", tone: "info" }); setOpenUid(null); }, onError: fail }))}
            />
          )}
        </section>
      </div>
      {unread.data?.connected ? <span className="fb-sr-only">{unread.data.unread} unread in your inbox</span> : null}

      <ComposeDialog api={api} draft={compose} onClose={() => setCompose(null)} onSent={(text) => { setCompose(null); toast.show({ message: text, tone: "success" }); }} />

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm === "disconnect" ? "Disconnect your mailbox?" : "Delete permanently?"}
        body={confirm === "disconnect" ? "Your saved password is deleted from Figbloom. Your email stays on your mail server." : "These emails are in Trash. Deleting them here removes them for good."}
        confirmLabel={confirm === "disconnect" ? "Disconnect" : "Delete permanently"}
        tone="danger"
        onConfirm={() => {
          const c = confirm;
          setConfirm(null);
          if (c === "disconnect") api.disconnect.mutate(undefined, { onError: fail });
          else if (c) api.remove.mutate({ folder, uids: c.uids, permanent: true }, { onSuccess: () => { toast.show({ message: "Deleted.", tone: "info" }); setOpenUid(null); }, onError: fail });
        }}
      />
    </div>
  );
}

/* Reader ---------------------------------------------------------------------------------------------------------------------------- */

function MailBody({ html, text }: { html: string | null; text: string }) {
  const [showImages, setShowImages] = useState(false);
  useEffect(() => setShowImages(false), [html]);
  const srcDoc = useMemo(() => (html ? mailSrcDoc(html, showImages) : ""), [html, showImages]);
  const remote = useMemo(() => Boolean(html && hasRemoteContent(html)), [html]);
  if (html) {
    return (
      <div className="fb-mbx__body">
        {remote && !showImages ? (
          <div className="fb-mbx__images">
            <span><ImageOff size={14} aria-hidden="true" /> Images from the internet are hidden, so the sender can&rsquo;t tell you opened this email.</span>
            <Button size="sm" onClick={() => setShowImages(true)}>Show images</Button>
          </div>
        ) : null}
        <iframe title="Email content" sandbox={MAIL_SANDBOX} referrerPolicy="no-referrer" srcDoc={srcDoc} className="fb-mbx__frame" />
      </div>
    );
  }
  return (
    <pre className="fb-mail__body">
      {linkifyText(text || "").map((piece, i) => ("href" in piece ? <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer">{piece.href}</a> : <span key={i}>{piece.text}</span>))}
    </pre>
  );
}

function Reader({ api, m, own, onReply, onForward, onToggleRead, onFlag, onDelete }: { api: Api; m: MailMessage; own: string; onReply: (all: boolean) => void; onForward: () => void; onToggleRead: () => void; onFlag: () => void; onDelete: () => void }) {
  const who = (list: { name: string; address: string }[]) => list.map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(", ");
  void own;
  return (
    <>
      <header className="fb-mail__head">
        <h2>{m.subject || "(no subject)"}</h2>
        <p>From <strong>{who(m.from) || "(unknown)"}</strong> · {when(m.date)}</p>
        {m.to.length ? <p>To {who(m.to)}</p> : null}
        {m.cc.length ? <p>Cc {who(m.cc)}</p> : null}
      </header>
      <div className="fb-mail__actions">
        <Button variant="primary" onClick={() => onReply(false)}><Reply size={16} aria-hidden="true" /> Reply</Button>
        <Button onClick={() => onReply(true)}><ReplyAll size={16} aria-hidden="true" /> Reply all</Button>
        <Button onClick={onForward}><Forward size={16} aria-hidden="true" /> Forward</Button>
        <Button variant="ghost" onClick={onToggleRead}><MailOpen size={16} aria-hidden="true" /> {m.seen ? "Mark unread" : "Mark read"}</Button>
        <Button variant="ghost" onClick={onFlag}>{m.flagged ? <Star size={16} aria-hidden="true" /> : <Flag size={16} aria-hidden="true" />} {m.flagged ? "Unflag" : "Flag"}</Button>
        <Button variant="danger" onClick={onDelete}><Trash2 size={16} aria-hidden="true" /> Delete</Button>
      </div>
      <LogOnRecord api={api} m={m} />
      {m.attachments.length ? (
        <ul className="fb-mbx__files" aria-label="Attachments">
          {m.attachments.map((a) => (
            <li key={a.part}><a href={api.attachmentUrl(m.folder, m.uid, a.part)} download><Paperclip size={13} aria-hidden="true" /> {a.filename} <small>({fileSize(a.size)})</small></a></li>
          ))}
        </ul>
      ) : null}
      <MailBody html={m.html} text={m.text} />
    </>
  );
}

/** Log this email on a lead, deal, company or contact: the person's choice, once per email. */
function LogOnRecord({ api, m }: { api: Api; m: MailMessage }) {
  const toast = useToast();
  const [record, setRecord] = useState<RecordRef | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setRecord(null);
    setOpen(false);
  }, [m.uid, m.folder]);
  if (!open) {
    return (
      <div className="fb-mail__link">
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><Link2 size={14} aria-hidden="true" /> Log on a record</Button>
      </div>
    );
  }
  return (
    <div className="fb-mail__link">
      <div className="fb-mail__picker">
        <RecordPicker label="Log this email on" value={record} onChange={setRecord} kinds={["deal", "company", "lead", "contact"]} />
        <Button
          variant="primary"
          disabledReason={!record ? "Choose a record first." : api.logOnRecord.isPending ? "Logging." : undefined}
          onClick={() =>
            record &&
            api.logOnRecord.mutate(
              { folder: m.folder, uid: m.uid, ...mailLinkFields(record) },
              {
                onSuccess: (r) => {
                  toast.show({ message: r.alreadyLogged ? "This email was already logged." : `Logged on ${record.label} and in Conversations.`, tone: "success" });
                  setOpen(false);
                },
                onError: (e) => toast.show({ message: mailMessageOf(e), tone: "danger" }),
              },
            )
          }
        >
          Log
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}

/* Compose --------------------------------------------------------------------------------------------------------------------------- */

function ComposeDialog({ api, draft, onClose, onSent }: { api: Api; draft: ComposeDraft | null; onClose: () => void; onSent: (message: string) => void }) {
  const [form, setForm] = useState<ComposeDraft>(newDraft());
  const [showCc, setShowCc] = useState(false);
  const [bcc, setBcc] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [kept, setKept] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<ComposeDraft | null>(null);
  const input = useRef<HTMLInputElement>(null);
  if (draft !== seen) {
    setSeen(draft);
    if (draft) {
      setForm(draft);
      setShowCc(Boolean(draft.cc));
      setBcc("");
      setFiles([]);
      setKept(draft.forwardAttachments.map((a) => a.part));
      setError(null);
    }
  }
  const total = files.reduce((n, f) => n + f.size, 0);

  async function send() {
    setError(null);
    const to = parseRecipients(form.to);
    const cc = parseRecipients(form.cc);
    const b = parseRecipients(bcc);
    const invalid = [...to.invalid, ...cc.invalid, ...b.invalid];
    if (invalid.length) return setError(`Not a valid email address: ${invalid.slice(0, 3).join(", ")}`);
    if (!to.people.length && !cc.people.length && !b.people.length) return setError("Add at least one recipient.");
    if (total > MAX_UPLOAD) return setError(`Files are too large: add up to ${fileSize(MAX_UPLOAD)} at once.`);
    if (!form.subject.trim() && !window.confirm("Send without a subject?")) return;
    try {
      const attachments = await Promise.all(files.map(async (f) => ({ filename: f.name, contentType: f.type || "application/octet-stream", data: await fileToBase64(f) })));
      api.send.mutate(
        { to: to.people, cc: cc.people, bcc: b.people, subject: form.subject, text: form.text, attachments, ...(form.reply ? { reply: form.reply } : {}), ...(form.forward ? { forward: { ...form.forward, parts: kept } } : {}) },
        { onSuccess: (r) => onSent(r.message), onError: (e) => setError(mailMessageOf(e)) },
      );
    } catch {
      setError("A file could not be read. Attach it again.");
    }
  }

  return (
    <Dialog
      open={draft !== null}
      onClose={onClose}
      title={form.mode === "reply" ? "Reply" : form.mode === "replyAll" ? "Reply all" : form.mode === "forward" ? "Forward" : "New message"}
      actions={
        <>
          <Button onClick={onClose}>Discard</Button>
          <Button variant="primary" onClick={() => void send()} disabledReason={api.send.isPending ? "Sending." : undefined}><Send size={16} aria-hidden="true" /> Send</Button>
        </>
      }
    >
      <div className="fb-mail__compose">
        {error ? <Banner tone="danger" title="Not sent">{error}</Banner> : null}
        <Input label="To" required value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} help="Separate several addresses with commas." />
        {showCc ? (
          <>
            <Input label="Cc" value={form.cc} onChange={(e) => setForm({ ...form, cc: e.target.value })} />
            <Input label="Bcc" value={bcc} onChange={(e) => setBcc(e.target.value)} />
          </>
        ) : (
          <Button variant="link" onClick={() => setShowCc(true)}>Add Cc / Bcc</Button>
        )}
        <Input label="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
        <Textarea label="Message" rows={9} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
        {form.forwardAttachments.length ? (
          <ul className="fb-mbx__files" aria-label="Attachments being forwarded">
            {form.forwardAttachments.map((a) => (
              <li key={a.part}>
                <Checkbox label={`${a.filename} (${fileSize(a.size)})`} checked={kept.includes(a.part)} onChange={(e) => setKept((k) => (e.target.checked ? [...k, a.part] : k.filter((p) => p !== a.part)))} />
              </li>
            ))}
          </ul>
        ) : null}
        <div className="fb-mbx__row">
          <input ref={input} type="file" multiple hidden onChange={(e) => { setFiles((f) => [...f, ...Array.from(e.target.files ?? [])]); e.target.value = ""; }} />
          <Button variant="ghost" onClick={() => input.current?.click()}><Paperclip size={16} aria-hidden="true" /> Attach files</Button>
          <span className="fb-comm__note">{files.length ? `${files.length} file${files.length === 1 ? "" : "s"}, ${fileSize(total)} of ${fileSize(MAX_UPLOAD)}` : `Up to ${fileSize(MAX_UPLOAD)}`}</span>
        </div>
        {files.length ? (
          <ul className="fb-mbx__files">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`}>{f.name} <small>({fileSize(f.size)})</small> <Button size="sm" variant="ghost" onClick={() => setFiles((all) => all.filter((_, j) => j !== i))}>Remove</Button></li>
            ))}
          </ul>
        ) : null}
      </div>
    </Dialog>
  );
}
