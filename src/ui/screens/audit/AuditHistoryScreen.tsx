"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, DateField, Drawer, EmptyState, Input, NoAccess, Select, useApiQuery, useMember } from "@/ui";
import { getCsvText } from "../../data/client";
import { useFormatters, useReference } from "../leads/data";
import { Gate, Panel, asArray, useReport, useWhen } from "../settings/kit";
import { AUDIT_KINDS, actionLabel, changeText, changesOf, entityLabel, kindOf, metadataEntries, rowMatches, words, type AuditEventItem, type AuditKind, type Change, type Resolve } from "./model";

/** The kinds a person has hidden are remembered on this browser, per person and organisation (a view choice, not a setting; the server still lets them read all). */
function readHidden(key: string): AuditKind[] {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const known = new Set<string>(AUDIT_KINDS.map((k) => k.key));
    return Array.isArray(parsed) ? (parsed.filter((k) => typeof k === "string" && known.has(k)) as AuditKind[]) : [];
  } catch {
    return [];
  }
}
function writeHidden(key: string, hidden: AuditKind[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(hidden));
  } catch {
    /* blocked storage: the choice just is not remembered */
  }
}

function KindFilter({ hidden, onChange }: { hidden: AuditKind[]; onChange: (next: AuditKind[]) => void }) {
  const [open, setOpen] = useState(false);
  const toggle = (k: AuditKind) => onChange(hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k]);
  return (
    <div className="fb-aud__kinds">
      <Button aria-expanded={open} aria-controls="fb-aud-kinds" onClick={() => setOpen(!open)}>
        Filter what I can see{hidden.length ? ` · ${hidden.length} hidden` : ""}
      </Button>
      {open ? (
        <div id="fb-aud-kinds" className="fb-aud__kindpanel" role="group" aria-label="Filter what I can see">
          <p className="fb-set-muted">Tick what you want to see. Unticked kinds are hidden from your view only.</p>
          {AUDIT_KINDS.map((k) => (
            <label key={k.key} className="fb-aud__kind">
              <input type="checkbox" checked={!hidden.includes(k.key)} onChange={() => toggle(k.key)} />
              <span>
                {k.label}
                {k.hint ? <span className="fb-set-muted"> · {k.hint}</span> : null}
              </span>
            </label>
          ))}
          <div className="fb-aud__kindbtns">
            <Button size="sm" variant="ghost" onClick={() => onChange([])}>Show all</Button>
            <Button size="sm" variant="ghost" onClick={() => onChange(["signins"])}>Hide sign-ins</Button>
            <Button size="sm" onClick={() => setOpen(false)}>Done</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface Facets {
  entityTypes: { value: string; count: number }[];
  actions: { value: string; count: number }[];
  actors: { membershipId: string; name: string; roleKey: string; events: number }[];
  systemEvents: number;
}

const PAGE = 25;
const PAGE_WHEN_HIDING = 100;
const roleName = (key: string | null) => (key ? words(key.toLowerCase()) : "");

/**
 * Audit history: every change anyone made in the organisation, newest first, for Management (`audit.view`). It reads the same audit API as Settings,
 * so what a role may not see (payment records, deal values) is already left out or blank when it arrives. Read-only; exporting it is audited.
 * Opened from a lead or deal's "See full history" it shows that one record (`?entityType=Lead&entityId=...`).
 */
export function AuditHistoryScreen() {
  const { can, roleName: myRole } = useMember();
  if (!can("audit.view")) {
    return (
      <div className="fb-aud" data-screen-label="Audit history">
        <h1 className="fb-aud__title">Audit history</h1>
        <NoAccess area="Audit history" denial={{ yourRole: myRole, ownerRoles: ["Management"], whoToAsk: ["Your Management lead"] }} />
      </div>
    );
  }
  return <AuditHistory />;
}

function AuditHistory() {
  const { orgSlug, membershipId } = useMember();
  const storeKey = `fb:audit:hidden:${orgSlug}:${membershipId}`;
  // Read after mount, not while rendering, so the server's page and the browser's first render match.
  const [hidden, setHiddenState] = useState<AuditKind[]>([]);
  useEffect(() => setHiddenState(readHidden(storeKey)), [storeKey]);
  const setHidden = (next: AuditKind[]) => {
    setHiddenState(next);
    writeHidden(storeKey, next);
  };
  const router = useRouter();
  const params = useSearchParams();
  const report = useReport();
  const when = useWhen();
  const fmt = useFormatters();
  const ref = useReference();

  const [f, setF] = useState({ actor: "", entityType: params.get("entityType") ?? "", action: "", from: "", to: "" });
  const [entityId, setEntityId] = useState(params.get("entityId") ?? "");
  const [text, setText] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<AuditEventItem | null>(null);
  const [exporting, setExporting] = useState(false);

  const facetsQ = useApiQuery("getAuditLogFilters", { params: { orgSlug } });
  const facets = facetsQ.data as unknown as Facets | undefined;
  const query = {
    ...(f.actor ? { actorMembershipId: f.actor } : {}),
    ...(f.entityType ? { entityType: f.entityType } : {}),
    ...(entityId ? { entityId } : {}),
    ...(f.action ? { action: f.action } : {}),
    ...(f.from ? { dateFrom: f.from } : {}),
    ...(f.to ? { dateTo: f.to } : {}),
  };
  // The server can narrow to one record type but cannot leave kinds out, so hidden kinds are dropped on this side; asking for a bigger page
  // while something is hidden keeps a page from being mostly empty.
  const pageSize = hidden.length ? PAGE_WHEN_HIDING : PAGE;
  const q = useApiQuery("listAuditLog", { params: { orgSlug }, query: { ...query, page: String(page), pageSize: String(pageSize) } } as never, { placeholderData: (prev: unknown) => prev } as never);
  const data = q.data as unknown as { items: AuditEventItem[]; total: number; pageCount: number } | undefined;
  const items = asArray<AuditEventItem>(data?.items);
  const filtered = Object.keys(query).length > 0;

  const resolve: Resolve = useMemo(
    () => ({
      status: (id) => ref.status(id)?.name,
      source: (id) => ref.source(id)?.name,
      service: (id) => ref.service(id)?.name,
      member: (id) => ref.memberName(id) ?? undefined,
      dateTime: (iso) => `${fmt.date(iso)}, ${fmt.time(iso)}`,
    }),
    [ref, fmt],
  );
  const rows = useMemo(() => items.map((i) => ({ item: i, changes: changesOf(i, resolve) })), [items, resolve]);
  const visible = rows.filter((r) => !hidden.includes(kindOf(r.item)));
  const shown = visible.filter((r) => rowMatches(r.item, text, r.changes));
  const hiddenOnPage = rows.length - visible.length;
  const hiddenNames = AUDIT_KINDS.filter((k) => hidden.includes(k.key)).map((k) => k.label);

  const set = (patch: Partial<typeof f>) => {
    setF({ ...f, ...patch });
    setPage(1);
  };
  const clear = () => {
    setF({ actor: "", entityType: "", action: "", from: "", to: "" });
    setEntityId("");
    setText("");
    setPage(1);
    if (params.get("entityId") || params.get("entityType")) router.replace(`/o/${orgSlug}/audit`);
  };

  async function exportCsv() {
    setExporting(true);
    try {
      const csv = await getCsvText(`/api/orgs/${orgSlug}/audit/events/export`, query);
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-history-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      report.ok("Audit history exported. The export is itself recorded.");
    } catch (e) {
      report.fail(e, "The export did not run");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="fb-aud" data-screen-label="Audit history">
      <h1 className="fb-aud__title">Audit history</h1>
      <p className="fb-aud__sub">Every change made in the organisation: who did it, when, and to which record. Read-only.</p>
      <Panel
        flush
        actions={
          <span style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <KindFilter hidden={hidden} onChange={(next) => { setHidden(next); setPage(1); }} />
            <Button loading={exporting} onClick={() => void exportCsv()}>Export CSV</Button>
          </span>
        }
      >
        {hidden.length ? (
          <div className="fb-aud__scope" role="status">
            Hiding: {hiddenNames.join(", ")}.{hiddenOnPage ? ` ${hiddenOnPage} ${hiddenOnPage === 1 ? "entry is" : "entries are"} hidden on this page.` : ""}{" "}
            <button type="button" className="fb-btn fb-btn--link" onClick={() => setHidden([])}>Show all</button>
          </div>
        ) : null}
        {entityId ? (
          <div className="fb-aud__scope" role="status">
            Showing the history of one {f.entityType ? entityLabel(f.entityType).toLowerCase() : "record"}.{" "}
            <button type="button" className="fb-btn fb-btn--link" onClick={clear}>Show everything</button>
          </div>
        ) : null}
        <div className="fb-set-filters" role="search" aria-label="Filter the audit history">
          <Input label="Search this page" value={text} onChange={(e) => setText(e.target.value)} placeholder="Person, record or change" />
          <Select label="Person" value={f.actor} onChange={(e) => set({ actor: e.target.value })} placeholder="Anyone" options={(facets?.actors ?? []).map((a) => ({ value: a.membershipId, label: a.name }))} />
          <Select label="Record type" value={f.entityType} onChange={(e) => set({ entityType: e.target.value })} placeholder="Any record" options={(facets?.entityTypes ?? []).map((t) => ({ value: t.value, label: entityLabel(t.value) }))} />
          <Select label="Action" value={f.action} onChange={(e) => set({ action: e.target.value })} placeholder="Any action" options={(facets?.actions ?? []).map((a) => ({ value: a.value, label: words(a.value) }))} />
          <DateField label="From" value={f.from} onChange={(e) => set({ from: e.target.value })} />
          <DateField label="To" value={f.to} onChange={(e) => set({ to: e.target.value })} />
          {filtered || text ? <Button variant="ghost" onClick={clear}>Clear filters</Button> : null}
        </div>
        <Gate q={q} area="The audit history">
          {shown.length === 0 ? (
            <EmptyState
              title={filtered || text || hiddenOnPage ? "No changes match" : "No changes yet"}
              body={
                hiddenOnPage && rows.length === hiddenOnPage
                  ? "Everything on this page is hidden by “Filter what I can see”. Show all, or go to the next page."
                  : filtered || text
                    ? "Widen the dates, clear a filter or change the search."
                    : "Changes made in the organisation will be listed here."
              }
            />
          ) : (
            <div className="fb-set-tablewrap">
              <table className="fb-set-table fb-aud__table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">What they did</th>
                    <th scope="col">Record</th>
                    <th scope="col">What changed</th>
                    <th scope="col"><span className="fb-sr-only">Details</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ item: i, changes }) => (
                    <tr key={i.id}>
                      <td className="fb-aud__when">{when(i.at)}</td>
                      <td>
                        <div className="fb-aud__who">{i.actor.name}</div>
                        {i.actor.roleKey ? <div className="fb-set-muted">{roleName(i.actor.roleKey)}</div> : null}
                      </td>
                      <td className="fb-aud__what">{actionLabel(i)}</td>
                      <td>
                        <Badge>{entityLabel(i.entity.type)}</Badge>{" "}
                        {i.entity.link ? <Link href={i.entity.link.path}>{i.entity.label ?? entityLabel(i.entity.type)}</Link> : (i.entity.label ?? "—")}
                        {i.entity.archived ? <span className="fb-set-muted"> (archived)</span> : null}
                        {!i.entity.exists && i.entity.id ? <span className="fb-set-muted"> (removed)</span> : null}
                      </td>
                      <td className="fb-aud__changes">
                        <Changes changes={changes} />
                      </td>
                      <td>
                        <button type="button" className="fb-btn fb-btn--link" onClick={() => setOpen(i)} aria-label={`Open details of ${actionLabel(i)}`}>Details</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="fb-set-pager">
            <span>{data ? `${data.total} ${data.total === 1 ? "change" : "changes"}` : ""}</span>
            <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <Button size="sm" disabledReason={page <= 1 ? "This is the first page." : undefined} onClick={() => setPage(page - 1)}>Previous</Button>
              <span>Page {page} of {Math.max(1, data?.pageCount ?? 1)}</span>
              <Button size="sm" disabledReason={page >= (data?.pageCount ?? 1) ? "This is the last page." : undefined} onClick={() => setPage(page + 1)}>Next</Button>
            </span>
          </div>
        </Gate>
      </Panel>
      <Details open={open} onClose={() => setOpen(null)} when={when} resolve={resolve} />
    </div>
  );
}

function Changes({ changes }: { changes: Change[] }) {
  if (changes.length === 0) return <span className="fb-set-muted">—</span>;
  const first = changes.slice(0, 3);
  return (
    <ul className="fb-aud__list">
      {first.map((c) => (
        <li key={c.field}>{changeText(c)}</li>
      ))}
      {changes.length > 3 ? <li className="fb-set-muted">+{changes.length - 3} more in Details</li> : null}
    </ul>
  );
}

function Details({ open, onClose, when, resolve }: { open: AuditEventItem | null; onClose: () => void; when: (v: unknown) => string; resolve: Resolve }) {
  const changes = open ? changesOf(open, resolve) : [];
  const meta = open ? metadataEntries(open.metadata) : [];
  return (
    <Drawer open={open !== null} onClose={onClose} title={open ? actionLabel(open) : "Change"}>
      {open ? (
        <dl className="fb-aud__dl">
          <dt className="fb-set-muted">When</dt>
          <dd>{when(open.at)} <span className="fb-set-muted">({open.at})</span></dd>
          <dt className="fb-set-muted">Who</dt>
          <dd>{open.actor.name}{open.actor.roleKey ? ` (${roleName(open.actor.roleKey)})` : ""}{open.actor.email ? <span className="fb-set-muted"> · {open.actor.email}</span> : null}</dd>
          <dt className="fb-set-muted">Record</dt>
          <dd>
            {entityLabel(open.entity.type)}: {open.entity.link ? <Link href={open.entity.link.path}>{open.entity.label ?? "Open"}</Link> : (open.entity.label ?? "—")}
            {open.entity.archived ? " (archived)" : ""}{!open.entity.exists && open.entity.id ? " (removed)" : ""}
          </dd>
          <dt className="fb-set-muted">Action</dt>
          <dd><code>{open.action}</code></dd>
          <dt className="fb-set-muted">What changed</dt>
          <dd>{changes.length ? <ul className="fb-aud__list">{changes.map((c) => <li key={c.field}>{changeText(c)}</li>)}</ul> : "—"}</dd>
          {meta.map((m) => (
            <div key={m.key} style={{ display: "contents" }}>
              <dt className="fb-set-muted">{m.key}</dt>
              <dd>{m.value}</dd>
            </div>
          ))}
          {(["previousValue", "newValue"] as const).map((k) =>
            open[k] ? (
              <div key={k} style={{ display: "contents" }}>
                <dt className="fb-set-muted">{k === "previousValue" ? "Before (raw)" : "After (raw)"}</dt>
                <dd><pre className="fb-aud__pre">{JSON.stringify(open[k], null, 2)}</pre></dd>
              </div>
            ) : null,
          )}
          <dt className="fb-set-muted">Event id</dt>
          <dd><code>{open.id}</code></dd>
        </dl>
      ) : null}
    </Drawer>
  );
}
