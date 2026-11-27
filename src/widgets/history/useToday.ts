// The viewer's calendar day, kept current: a window left open overnight must say "Hoy" about the
// new day, not the one it was opened on.

import { useEffect, useState } from "react";
import { localDay } from "./format";

const now = () => localDay(new Date().toISOString());

export function useToday(): string {
  const [today, setToday] = useState(now);

  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => setToday(now());
    const scheduleNextMidnight = () => {
      const current = new Date();
      // One second past local midnight, computed on the calendar so a 23- or 25-hour day is fine.
      const next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1, 0, 0, 1);
      timer = window.setTimeout(() => {
        refresh();
        scheduleNextMidnight();
      }, next.getTime() - current.getTime());
    };
    // A computer that slept through midnight wakes with its timer unspent: look again when shown.
    const onVisible = () => {
      if (!document.hidden) {
        refresh();
        window.clearTimeout(timer);
        scheduleNextMidnight();
      }
    };
    scheduleNextMidnight();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return today;
}
