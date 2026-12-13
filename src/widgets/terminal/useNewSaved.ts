// What shows up in a conversation's saved items after the first reading: what Claude (or the person, from
// the reader) has just saved. The first reading is what was already there and is not news; an id seen once
// is never news again, so what comes back after being deleted and undone does not either.

import { useCallback, useEffect, useRef, useState } from "react";
import type { Entity } from "../history/api";

/** How long a notice stays before it goes by itself. */
export const NEW_SAVED_MS = 8000;

export function useNewSaved(items: Entity[] | null, key: string | null): { fresh: Entity[]; dismiss: () => void } {
  const seen = useRef<{ key: string | null; ids: Set<string> | null }>({ key, ids: null });
  const [fresh, setFresh] = useState<Entity[]>([]);

  useEffect(() => {
    if (seen.current.key !== key) seen.current = { key, ids: null };
    setFresh([]);
  }, [key]);

  useEffect(() => {
    if (!items) return;
    const known = seen.current.ids;
    seen.current.ids = new Set([...(known ?? []), ...items.map(e => e.id)]);
    if (!known) return;
    const added = items.filter(e => !known.has(e.id));
    if (added.length > 0) setFresh(previous => [...previous, ...added]);
  }, [items]);

  useEffect(() => {
    if (fresh.length === 0) return;
    const timer = window.setTimeout(() => setFresh([]), NEW_SAVED_MS);
    return () => window.clearTimeout(timer);
  }, [fresh]);

  const dismiss = useCallback(() => setFresh([]), []);
  return { fresh, dismiss };
}
