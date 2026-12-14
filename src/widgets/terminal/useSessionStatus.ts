// What the server says about the shells of an Agente widget: alive or not, and when each last wrote.
// Read again every POLL_MS while the page is visible and as soon as the set of keys changes. An
// answer that arrives after a newer one, or for other keys, is thrown away; a failed reading keeps
// what was known, because the list is an aid and the terminal never depends on it.

import { useEffect, useState } from "react";
import { apiGet } from "../../lib/api/client";
import type { SessionStatus } from "./sessionState";

export const STATUS_POLL_MS = 3_000;

interface StatusAnswer {
  items: SessionStatus[];
}

export function fetchSessionStatus(keys: string[]): Promise<StatusAnswer> {
  return apiGet<StatusAnswer>("/api/v1/terminal/session-status", { keys: keys.join(",") });
}

/** The reading of each key (by key); empty until the first answer. */
export function useSessionStatus(keys: string[], enabled = true): Record<string, SessionStatus> {
  const [readings, setReadings] = useState<Record<string, SessionStatus>>({});
  // A new array each render must not restart the poll: only the keys themselves count.
  const joined = keys.join(",");

  useEffect(() => {
    if (!enabled || joined === "") return;
    const wanted = joined.split(",");
    let alive = true;
    let sequence = 0;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      const mine = ++sequence;
      fetchSessionStatus(wanted)
        .then(answer => {
          if (!alive || mine !== sequence) return;
          const next: Record<string, SessionStatus> = {};
          for (const item of answer.items) next[item.key] = item;
          setReadings(next);
        })
        .catch(() => { /* keeps what it had */ });
    };
    load();
    const timer = window.setInterval(load, STATUS_POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [joined, enabled]);

  return readings;
}
