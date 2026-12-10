"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input, KpiTile, NoAccess, Select, Textarea, useMember, useToast } from "@/ui";
import { useApiMutation } from "../../data/hooks";
import { describeError } from "../../errors";
import type { SocialLiveAccount, SocialOverviewData } from "@/services/socialConnectionService";
import type { SocialPost, SocialProviderKey } from "@/integrations/social/types";

/**
 * The Social workspace: overview, unified inbox, publishing, campaigns and analytics, for the accounts the organisation has connected
 * (Instagram, Facebook, TikTok). Until at least one account is connected every page shows only the Connect prompt. Nothing on these pages is
 * sample data: each figure is what the network reports for a connected account, and a figure the network does not give is left out.
 * The data is read on the server (`getSocialOverview`) and passed in; connect, disconnect and post go through the real API.
 */

const AB: Record<SocialProviderKey, string> = { INSTAGRAM: "IG", FACEBOOK: "FB", TIKTOK: "TT" };
const NAME: Record<SocialProviderKey, string> = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", TIKTOK: "TikTok" };
const n = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : v.toLocaleString("en-KE"));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" }) : "");

function Chip({ p }: { p: SocialProviderKey }) {
  return <span className="fb-social__chip" title={NAME[p]}>{AB[p]}</span>;
}

/** Connect, reconnect and disconnect, on the real API. A connect sends the browser to the network's own sign-in page. */
function useSocialActions() {
  const { orgSlug } = useMember();
  const toast = useToast();
  const router = useRouter();
  const start = useApiMutation("postSocialConnectionsStart");
  const remove = useApiMutation("deleteSocialConnectionsByConnectionId");
  const [busy, setBusy] = useState<string | null>(null);
  return {
    busy,
    connect(provider: SocialProviderKey) {
      setBusy(provider);
      start.mutate({ params: { orgSlug }, body: { provider } } as never, {
        onSuccess: (r) => {
          const url = (r as { authorizationUrl?: string }).authorizationUrl;
          if (url) window.location.assign(url);
          else setBusy(null);
        },
        onError: (e) => {
          setBusy(null);
          toast.show({ message: describeError(e).body, tone: "danger" });
        },
      });
    },
    disconnect(id: string, provider: SocialProviderKey) {
      setBusy(id);
      remove.mutate({ params: { orgSlug, connectionId: id } } as never, {
        onSuccess: () => {
          setBusy(null);
          toast.show({ message: `${NAME[provider]} disconnected.` });
          router.refresh();
        },
        onError: (e) => {
          setBusy(null);
          toast.show({ message: describeError(e).body, tone: "danger" });
        },
      });
    },
  };
}

/** The outcome the callback puts in the address after the network sends the person back. */
function useOutcomeToast() {
  const toast = useToast();
  const router = useRouter();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const outcome = q.get("connection");
    if (!outcome) return;
    if (outcome === "connected") toast.show({ message: "Account connected.", tone: "success" });
    else if (outcome === "denied") toast.show({ message: "The network did not allow the connection. Nothing was connected.", tone: "danger" });
    else toast.show({ message: q.get("reason") || "The connection could not be finished.", tone: "danger" });
    router.replace(window.location.pathname);
  }, []);
}

/** What every page shows until something is connected: only this. */
function ConnectPrompt({ data }: { data: SocialOverviewData }) {
  const act = useSocialActions();
  return (
    <div className="fb-social__stack">
      <Card title="Connect your social accounts">
        <p className="fb-social__muted">Nothing is shown here until an account is connected. Once it is, this page shows what the network reports for that account.</p>
        {!data.canManage && <p className="fb-social__muted">Ask someone in Marketing or Management to connect the accounts.</p>}
      </Card>
      <div className="fb-social__cards">
        {data.accounts.map((a) => (
          <Card key={a.provider} title={<span><Chip p={a.provider} /> {a.name}</span>}>
            <p className="fb-social__muted">{explain(a.provider)}</p>
            {!a.configured && <p className="fb-social__muted">Not set up yet: an administrator has to add the {a.name} app keys to this deployment.</p>}
            {data.canManage && (
              <div className="fb-social__actions">
                <Button onClick={() => act.connect(a.provider)} disabled={!a.configured || act.busy !== null}>{act.busy === a.provider ? "Opening…" : `Connect ${a.name}`}</Button>
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}

function explain(p: SocialProviderKey): string {
  if (p === "INSTAGRAM") return "Connect an Instagram professional account that is linked to a Facebook Page you manage.";
  if (p === "FACEBOOK") return "Connect a Facebook Page you manage.";
  return "Connect your TikTok account to read its profile and videos.";
}

/** One Social page: the explained no-access, the heading, then either the Connect prompt or the page itself. */
function Frame({ title, subtitle, data, children }: { title: string; subtitle: string; data: SocialOverviewData | null; children: (data: SocialOverviewData) => ReactNode }) {
  const { can } = useMember();
  useOutcomeToast();
  if (!can("social.view") || !data) return <NoAccess area={title} />;
  return (
    <div className="fb-social">
      <header className="fb-social__head">
        <div>
          <h1 className="fb-social__title">{title}</h1>
          <p className="fb-social__sub">{subtitle}</p>
        </div>
      </header>
      {data.connectedCount === 0 ? <ConnectPrompt data={data} /> : children(data)}
    </div>
  );
}

const connected = (d: SocialOverviewData) => d.accounts.filter((a) => a.connection !== null);
const allPosts = (d: SocialOverviewData): (SocialPost & { provider: SocialProviderKey })[] =>
  d.accounts.flatMap((a) => (a.snapshot?.posts ?? []).map((p) => ({ ...p, provider: a.provider }))).sort((x, y) => (y.postedAt ?? "").localeCompare(x.postedAt ?? ""));

/* Overview ---------------------------------------------------------------------------------------------------------------------------- */

function AccountCard({ a, canManage }: { a: SocialLiveAccount; canManage: boolean }) {
  const act = useSocialActions();
  const c = a.connection;
  if (!c) {
    return (
      <Card title={<span><Chip p={a.provider} /> {a.name}</span>}>
        <p className="fb-social__muted">Not connected.</p>
        {!a.configured && <p className="fb-social__muted">Not set up yet: an administrator has to add the {a.name} app keys.</p>}
        {canManage && (
          <div className="fb-social__actions">
            <Button variant="secondary" onClick={() => act.connect(a.provider)} disabled={!a.configured || act.busy !== null}>{`Connect ${a.name}`}</Button>
          </div>
        )}
      </Card>
    );
  }
  const s = a.snapshot;
  return (
    <Card title={<span><Chip p={a.provider} /> {a.name}</span>}>
      <p className="fb-social__big">{s?.handle ?? s?.name ?? c.label ?? a.name}</p>
      {s && <p>{n(s.followers)} followers{s.postCount !== null ? ` · ${n(s.postCount)} posts` : ""}</p>}
      {a.error ? <p className="fb-social__muted">{a.error}</p> : <p className="fb-social__muted">Connected {when(c.connectedAt)}</p>}
      {canManage && (
        <div className="fb-social__actions">
          {c.state === "NEEDS_RECONNECT" && <Button onClick={() => act.connect(a.provider)} disabled={act.busy !== null}>Reconnect</Button>}
          <Button variant="secondary" onClick={() => act.disconnect(c.id, a.provider)} disabled={act.busy !== null}>Disconnect</Button>
        </div>
      )}
    </Card>
  );
}

function PostList({ posts, limit }: { posts: (SocialPost & { provider: SocialProviderKey })[]; limit?: number }) {
  if (posts.length === 0) return <p className="fb-social__muted">No posts yet.</p>;
  return (
    <ul className="fb-social__list">
      {posts.slice(0, limit ?? posts.length).map((p) => (
        <li key={`${p.provider}-${p.id}`}>
          <span>
            <Chip p={p.provider} /> {p.text ? p.text.slice(0, 140) : "(no text)"}
            <br />
            <small className="fb-social__muted">{when(p.postedAt)} · {n(p.likes)} likes · {n(p.comments)} comments{p.views !== null ? ` · ${n(p.views)} views` : ""}</small>
          </span>
          {p.url && <a href={p.url} target="_blank" rel="noopener noreferrer">Open</a>}
        </li>
      ))}
    </ul>
  );
}

export function SocialOverview({ data }: { data: SocialOverviewData | null }) {
  return (
    <Frame title="Social overview" subtitle="Your connected accounts and their latest posts." data={data}>
      {(d) => (
        <div className="fb-social__stack">
          <div className="fb-social__cards">{d.accounts.map((a) => <AccountCard key={a.provider} a={a} canManage={d.canManage} />)}</div>
          <Card title="Latest posts"><PostList posts={allPosts(d)} limit={8} /></Card>
        </div>
      )}
    </Frame>
  );
}

/* Inbox ------------------------------------------------------------------------------------------------------------------------------- */

export function SocialInbox({ data }: { data: SocialOverviewData | null }) {
  return (
    <Frame title="Unified inbox" subtitle="Comments on your recent posts, from every connected account." data={data}>
      {(d) => {
        const rows = d.accounts
          .flatMap((a) => (a.snapshot?.comments ?? []).map((c) => ({ ...c, provider: a.provider })))
          .sort((x, y) => (y.at ?? "").localeCompare(x.at ?? ""));
        return (
          <div className="fb-social__stack">
            <Card title="Comments">
              {rows.length === 0 ? (
                <p className="fb-social__muted">No comments on your recent posts.</p>
              ) : (
                <ul className="fb-social__list">
                  {rows.map((c) => (
                    <li key={`${c.provider}-${c.id}`}>
                      <span><Chip p={c.provider} /> <strong>{c.who}</strong>: {c.text}<br /><small className="fb-social__muted">{when(c.at)}</small></span>
                      {c.postUrl && <a href={c.postUrl} target="_blank" rel="noopener noreferrer">Reply</a>}
                    </li>
                  ))}
                </ul>
              )}
              <p className="fb-social__muted">Direct messages are not part of this inbox yet. {connected(d).some((a) => a.provider === "TIKTOK") ? "TikTok does not share comments with apps." : ""}</p>
            </Card>
          </div>
        );
      }}
    </Frame>
  );
}

/* Publishing -------------------------------------------------------------------------------------------------------------------------- */

function Composer({ data }: { data: SocialOverviewData }) {
  const { orgSlug } = useMember();
  const toast = useToast();
  const router = useRouter();
  const targets = useMemo(() => data.accounts.filter((a) => a.connection?.state === "CONNECTED" && a.canPublish), [data]);
  const [target, setTarget] = useState(targets[0]?.connection?.id ?? "");
  const [text, setText] = useState("");
  const [image, setImage] = useState("");
  const publish = useApiMutation("postSocialPublish");
  const chosen = targets.find((a) => a.connection?.id === target);
  if (targets.length === 0) return <p className="fb-social__muted">None of the connected accounts can be posted to from here.</p>;
  return (
    <form
      className="fb-social__stack"
      onSubmit={(e) => {
        e.preventDefault();
        publish.mutate({ params: { orgSlug }, body: { connectionId: target, text, imageUrl: image.trim() || null } } as never, {
          onSuccess: () => {
            setText("");
            setImage("");
            toast.show({ message: `Posted to ${chosen?.name ?? "your account"}.`, tone: "success" });
            router.refresh();
          },
          onError: (err) => toast.show({ message: describeError(err).body, tone: "danger" }),
        });
      }}
    >
      <Select
        label="Post to"
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        options={targets.map((a) => ({ value: a.connection!.id, label: `${a.name}${a.snapshot?.handle ? ` (${a.snapshot.handle})` : a.snapshot?.name ? ` (${a.snapshot.name})` : ""}` }))}
      />
      <Textarea label="What do you want to say?" value={text} onChange={(e) => setText(e.target.value)} maxLength={2200} required />
      <Input label={chosen?.provider === "INSTAGRAM" ? "Picture link (required for Instagram)" : "Picture link (optional)"} value={image} onChange={(e) => setImage(e.target.value)} placeholder="https://…" inputMode="url" />
      <div className="fb-social__actions">
        <Button type="submit" disabled={publish.isPending || !text.trim() || (chosen?.provider === "INSTAGRAM" && !image.trim())}>{publish.isPending ? "Posting…" : "Post now"}</Button>
      </div>
    </form>
  );
}

export function SocialPublishing({ data }: { data: SocialOverviewData | null }) {
  const { can } = useMember();
  return (
    <Frame title="Publishing" subtitle="Post to your connected accounts, and see what is already out." data={data}>
      {(d) => (
        <div className="fb-social__stack">
          {can("social.publish") && <Card title="New post"><Composer data={d} /></Card>}
          <Card title="Published posts"><PostList posts={allPosts(d)} /></Card>
        </div>
      )}
    </Frame>
  );
}

/* Campaigns --------------------------------------------------------------------------------------------------------------------------- */

export function SocialCampaigns({ data }: { data: SocialOverviewData | null }) {
  const { orgSlug } = useMember();
  return (
    <Frame title="Campaigns" subtitle="Plan and measure campaigns across your accounts." data={data}>
      {() => (
        <div className="fb-social__stack">
          <Card title="No campaigns yet">
            <p className="fb-social__muted">Campaign tracking is not available yet. How each connected account is doing is on Social analytics.</p>
            <div className="fb-social__actions"><a href={`/o/${orgSlug}/social/analytics`}>Open Social analytics</a></div>
          </Card>
        </div>
      )}
    </Frame>
  );
}

/* Analytics --------------------------------------------------------------------------------------------------------------------------- */

export function SocialAnalytics({ data }: { data: SocialOverviewData | null }) {
  return (
    <Frame title="Social analytics" subtitle="What each connected account reports, from its recent posts." data={data}>
      {(d) => {
        const live = d.accounts.filter((a) => a.snapshot);
        const posts = allPosts(d);
        const likes = posts.reduce((t, p) => t + (p.likes ?? 0), 0);
        const comments = posts.reduce((t, p) => t + (p.comments ?? 0), 0);
        const followers = live.reduce((t, a) => t + (a.snapshot?.followers ?? 0), 0);
        const top = [...posts].sort((x, y) => (y.likes ?? 0) + (y.comments ?? 0) - ((x.likes ?? 0) + (x.comments ?? 0))).slice(0, 5);
        return (
          <div className="fb-social__stack">
            <div className="fb-social__kpis">
              <KpiTile label="Followers" value={n(followers)} />
              <KpiTile label="Recent posts" value={n(posts.length)} />
              <KpiTile label="Likes on them" value={n(likes)} />
              <KpiTile label="Comments on them" value={n(comments)} />
            </div>
            <table className="fb-social__table">
              <thead><tr><th>Account</th><th>Followers</th><th>Recent posts</th><th>Likes</th><th>Comments</th><th>Per post</th></tr></thead>
              <tbody>
                {live.map((a) => {
                  const ps = a.snapshot!.posts;
                  const l = ps.reduce((t, p) => t + (p.likes ?? 0), 0);
                  const c = ps.reduce((t, p) => t + (p.comments ?? 0), 0);
                  return (
                    <tr key={a.provider}>
                      <td><Chip p={a.provider} /> {a.snapshot!.handle ?? a.snapshot!.name}</td>
                      <td>{n(a.snapshot!.followers)}</td>
                      <td>{ps.length}</td>
                      <td>{n(l)}</td>
                      <td>{n(c)}</td>
                      <td>{ps.length ? ((l + c) / ps.length).toFixed(1) : "n/a"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {d.accounts.filter((a) => a.error).map((a) => <p key={a.provider} className="fb-social__muted"><Badge tone="warning">{a.name}</Badge> {a.error}</p>)}
            <Card title="Best posts"><PostList posts={top} /></Card>
          </div>
        );
      }}
    </Frame>
  );
}
