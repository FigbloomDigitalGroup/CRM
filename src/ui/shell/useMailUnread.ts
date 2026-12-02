"use client";

import { useEffect, useState } from "react";
import { callUncontracted } from "../data/client";

const EVERY = 2 * 60_000;
const IDLE_EVERY = 10 * 60_000;

/**
 * The unread count of the person's own mailbox (Mail > My mailbox), for the sidebar badge. It asks the server (a cheap IMAP STATUS) every two
 * minutes while the tab is visible; when no mailbox is connected, or the person has no access, it only checks again every ten minutes. Any failure
 * just leaves the badge as it was: a badge is never worth an error on the page. `enabled` is false when the person has no Mail item.
 */
export function useMailUnread(orgSlug: string, enabled: boolean): number | null {
  const [unread, setUnread] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let next = EVERY;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        try {
          const r = await callUncontracted<{ connected: boolean; unread: number }>("GET", `/api/orgs/${encodeURIComponent(orgSlug)}/mailbox/unread`);
          if (!stopped) setUnread(r.connected ? r.unread : null);
          if (!r.connected) next = IDLE_EVERY;
        } catch {
          next = IDLE_EVERY;
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), next);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [orgSlug, enabled]);
  return unread;
}
