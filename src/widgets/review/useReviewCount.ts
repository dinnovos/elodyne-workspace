// How many items wait in a project's inbox, for the title bar's counter. One small request, read
// again when the inbox or the memory changes (after a pause, so a burst is one read).

import { useEffect, useRef, useState } from "react";
import { fetchReviewCount } from "./api";

const LIVE_RESOURCES = new Set(["reviews", "memory", "*"]);
const DEBOUNCE_MS = 800;

export function useReviewCount(projectId: string | null): number {
  const [open, setOpen] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const read = () => {
      if (!projectId) { setOpen(0); return; }
      const mine = ++sequence.current;
      fetchReviewCount(projectId)
        .then(r => { if (alive && mine === sequence.current) setOpen(r.open); })
        // The server may not be there yet; the next change reads again.
        .catch(() => {});
    };
    setOpen(0);
    read();
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource ?? "*";
      if (!LIVE_RESOURCES.has(resource)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(read, DEBOUNCE_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [projectId]);

  return open;
}
