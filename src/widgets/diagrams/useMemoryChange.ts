// Runs `reload` shortly after the memory changes (what Claude saves or changes arrives as a change), once the
// changes of a burst have stopped. The caller reads again; this only says when.

import { useEffect } from "react";

export const MEMORY_REFRESH_MS = 800;

export function useMemoryChange(reload: () => void, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (resource !== "memory" && resource !== "*") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, MEMORY_REFRESH_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [reload, active]);
}
