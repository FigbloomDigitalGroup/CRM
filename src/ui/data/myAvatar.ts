"use client";

import type { QueryClient } from "@tanstack/react-query";
import { useApiQuery } from "./hooks";
import { useMemberOrNull } from "./member";

/**
 * The signed-in person's own photo (P2-05): one source for the top bar, the account menu and the profile page.
 *
 * The photo link the server hands out lives 5 minutes (`AVATAR_LINK_SECONDS`), so the profile query is refetched every 4 minutes
 * and on window focus: a page left open never ends up with an expired link. The profile page writes its result into the same
 * query key after an upload or a removal, so every screen that reads this hook changes at once, without a reload.
 *
 * `fallback` is the link the server rendered into the page; it is used until the first answer arrives, and when no member context
 * exists (a test, the gallery), in which case nothing is fetched.
 */
export const AVATAR_REFRESH_MS = 4 * 60_000;

export function useMyAvatarUrl(fallback: string | null): string | null {
  const member = useMemberOrNull();
  const query = useApiQuery(
    "getMyProfile",
    { params: { orgSlug: member?.orgSlug ?? "" } },
    { enabled: Boolean(member), staleTime: 60_000, refetchInterval: AVATAR_REFRESH_MS, refetchOnWindowFocus: true },
  );
  const profile = query.data as unknown as { avatar?: { url: string | null } } | undefined;
  return profile?.avatar ? profile.avatar.url : fallback;
}

/** Reads that carry other people's photos (members list, reference data, team pages). */
const PHOTO_READS = new Set(["getMemberships", "getReferenceData"]);

/** After a photo is set or removed: the profile answer is written by the caller; everything else that shows this person refetches. */
export function refreshPhotoReads(qc: QueryClient) {
  return qc.invalidateQueries({
    predicate: (query) => {
      const id = String(query.queryKey[0] ?? "");
      return PHOTO_READS.has(id) || /team/i.test(id);
    },
  });
}
