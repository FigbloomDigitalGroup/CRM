"use client";

import { FileText, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { deleteTranscriptAction, getTranscriptAction, listTranscriptsAction, summariseTranscriptAction, type TranscriptItem, type TranscriptRow } from "@/app/o/[orgSlug]/video/actions";
import { Badge, Banner, Button } from "../../components/basics";
import { ConfirmDialog } from "../../components/overlays";
import { EmptyState, LoadingState } from "../../components/states";
import { useToast } from "../../components/toast";
import { useMember } from "../../data/member";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Transcripts of the person's Meet now calls (Management also sees everyone's), with a summary written by the assistant model on request. */
export function Transcripts({ refreshKey }: { refreshKey?: number }) {
  const { orgSlug } = useMember();
  const toast = useToast();
  const [rows, setRows] = useState<TranscriptRow[] | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<TranscriptItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const r = await listTranscriptsAction(orgSlug);
    if (r.ok) {
      setRows(r.items);
      setAll(r.canSeeAll);
      setError(null);
    } else setError(r.message);
  }, [orgSlug]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  async function show(id: string) {
    const r = await getTranscriptAction(orgSlug, id);
    if (r.ok) setOpen(r.item);
    else toast.show({ message: r.message, tone: "danger" });
  }
  async function summarise(id: string) {
    setBusy(true);
    const r = await summariseTranscriptAction(orgSlug, id);
    setBusy(false);
    if (r.ok) {
      setOpen(r.item);
      void reload();
    } else toast.show({ message: r.message, tone: "danger" });
  }

  if (error) return <Banner tone="danger" title="Transcripts could not be loaded.">{error}</Banner>;
  if (!rows) return <LoadingState label="Loading transcripts" />;

  return (
    <div className="fb-vid__transcripts">
      {rows.length === 0 ? (
        <EmptyState icon={<FileText size={22} />} title="No transcripts yet" body="In a Meet now call, choose Transcribe my voice. Your words are saved here when you leave." />
      ) : (
        <ul className="fb-vid__list">
          {rows.map((r) => (
            <li key={r.id} className="fb-vid__row">
              <span className="fb-vid__icon" aria-hidden="true"><FileText size={18} /></span>
              <div className="fb-vid__main">
                <strong>{r.code}</strong>
                <span>{when(r.createdAt)}{all && !r.mine ? ` · ${r.participantName || "Colleague"}` : ""}</span>
                <span>{r.preview}</span>
              </div>
              <div className="fb-vid__actions">
                {r.hasSummary ? <Badge tone="success">Summary</Badge> : null}
                <Button onClick={() => void show(r.id)}>Open</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {open ? (
        <section className="fb-vid__transcript" aria-label="Transcript">
          <header>
            <h3>{open.code} · {when(open.createdAt)}</h3>
            <div className="fb-vid__actions">
              {open.mine ? (
                <Button variant="primary" onClick={() => void summarise(open.id)} disabledReason={busy ? "Writing the summary." : undefined}>
                  <Sparkles size={16} aria-hidden="true" /> {open.summary ? "Write the summary again" : "Write a summary"}
                </Button>
              ) : null}
              <Button variant="danger" onClick={() => setConfirm(open.id)}><Trash2 size={16} aria-hidden="true" /> Delete</Button>
              <Button variant="ghost" onClick={() => setOpen(null)}>Close</Button>
            </div>
          </header>
          {open.summary ? (
            <div className="fb-vid__summary">
              <h4>Summary</h4>
              <pre className="fb-mail__body">{open.summary}</pre>
              <p className="fb-comm__note">Written by an AI model from this transcript. Check it before you rely on it.</p>
            </div>
          ) : null}
          <h4>What was said</h4>
          <pre className="fb-mail__body">{open.transcript || "(empty)"}</pre>
        </section>
      ) : null}

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title="Delete this transcript?"
        body="The transcript and its summary are deleted. This cannot be undone."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={async () => {
          const id = confirm;
          setConfirm(null);
          if (!id) return;
          const r = await deleteTranscriptAction(orgSlug, id);
          if (r.ok) {
            setOpen(null);
            void reload();
          } else toast.show({ message: r.message, tone: "danger" });
        }}
      />
    </div>
  );
}
