"use client";

import { useEffect, useState } from "react";

const CHECK_EVERY_MS = 60_000;

/**
 * Whether the mailbox is currently refused by Gmail for its sending limit. Checked when `active`
 * turns on, then every minute, and again whenever `recheckKey` changes (a send that just failed
 * is the moment the answer is most likely to be different).
 *
 * A check that fails counts as not blocked: the server refuses the send itself if it has to.
 */
export function useSendBlocked(active: boolean, recheckKey?: string | null): boolean {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!active) {
      setBlocked(false);
      return;
    }
    let cancelled = false;
    const check = async () => {
      let next = false;
      try {
        const res = await fetch("/api/gmail/send", { cache: "no-store" });
        if (res.ok) next = ((await res.json()) as { blocked?: boolean }).blocked === true;
      } catch {
        /* offline or a platform error page */
      }
      if (!cancelled) setBlocked(next);
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [active, recheckKey]);

  return blocked;
}
