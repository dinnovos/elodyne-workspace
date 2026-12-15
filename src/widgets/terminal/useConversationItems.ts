// What points to one conversation with a relation (`came_from`: what came out of it; `used_in`: the
// documents used in it), read when the conversation changes and again, shortly after, whenever the memory does.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchConnections, type Entity } from "../history/api";

const REFRESH_MS = 800;

export const CAME_FROM = "came_from";

/** The things that point to the conversation with `relation`, in the order the server gives them. */
function pointingWith(relation: string, entities: { relation: string; direction: string; other: Entity | null }[]): Entity[] {
  return entities
    .filter(c => c.relation === relation && c.direction === "incoming" && c.other)
    .map(c => c.other as Entity);
}

/** `withArchived`: also what was archived, for a view that lets the person bring it back. A null `entityId` reads nothing. */
export function useConversationItems(entityId: string | null, withArchived = false, relation = CAME_FROM): { items: Entity[] | null; truncated: boolean; error: string | null; reload: () => void } {
  const [items, setItems] = useState<Entity[] | null>(null);
  /** The server only sends the most recent connections; older ones are left out. */
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadNow = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    let timer: number | undefined;
    setItems(null);
    setTruncated(false);
    setError(null);
    if (entityId === null) return;
    const load = () => {
      const mine = ++sequence;
      fetchConnections(entityId, withArchived, relation)
        .then(d => { if (alive && mine === sequence) { setItems(pointingWith(relation, d.connections)); setTruncated(d.truncated); setError(null); } })
        .catch(e => { if (alive && mine === sequence) setError(e instanceof Error ? e.message : String(e)); });
    };
    loadNow.current = load;
    load();
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (resource !== "memory" && resource !== "*") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, REFRESH_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [entityId, withArchived, relation]);

  /** Reads the list again now, for a change this widget made itself. */
  const reload = useCallback(() => loadNow.current(), []);
  return { items, truncated, error, reload };
}
