"use client";

import { useMemo } from "react";
import { useApiQuery } from "./hooks";
import { useMemberOrNull } from "./member";

/**
 * Other people's photos (P2-05), for screens that only hold a membership id and a name (deal owner, task assignee, handoff team).
 *
 * Built on the reference-data read, which lists every member with `avatarUrl` (a short-lived signed link, or null when the person
 * has no photo). Same query key and options as the screens' own reference-data reads, so it costs no extra request. `refreshPhotoReads`
 * (myAvatar.ts) already invalidates it after a photo is set or removed. With no member context nothing is fetched.
 */
export interface MemberPhotos {
  /** The photo link for a membership id, or null (no photo, unknown person, or not loaded yet). */
  forId: (membershipId: string | null | undefined) => string | null;
  /** The photo link for a display name; null when the name is missing or shared by two members. */
  forName: (name: string | null | undefined) => string | null;
  /** By id when given, otherwise by name. */
  photoFor: (membershipId: string | null | undefined, name?: string | null) => string | null;
}

interface MemberRow {
  membershipId: string;
  userName: string;
  avatarUrl?: unknown;
}

export function buildMemberPhotos(members: readonly MemberRow[] | undefined): MemberPhotos {
  const byId = new Map<string, string>();
  const byName = new Map<string, string | null>();
  for (const m of members ?? []) {
    const url = typeof m.avatarUrl === "string" && m.avatarUrl ? m.avatarUrl : null;
    if (url) byId.set(m.membershipId, url);
    const key = m.userName.trim().toLowerCase();
    byName.set(key, byName.has(key) ? null : url);
  }
  const forId = (id: string | null | undefined) => (id ? (byId.get(id) ?? null) : null);
  const forName = (name: string | null | undefined) => (name ? (byName.get(name.trim().toLowerCase()) ?? null) : null);
  return { forId, forName, photoFor: (id, name) => (id ? forId(id) : forName(name)) };
}

export function useMemberPhotos(): MemberPhotos {
  const member = useMemberOrNull();
  const q = useApiQuery(
    "getReferenceData",
    { params: { orgSlug: member?.orgSlug ?? "" } },
    { enabled: Boolean(member), staleTime: 5 * 60_000 },
  );
  const members = (q.data as unknown as { members?: MemberRow[] } | undefined)?.members;
  return useMemo(() => buildMemberPhotos(members), [members]);
}
