// What came out of one conversation (what points to it with `came_from`), read when the
// conversation changes and again, shortly after, whenever the memory does.

import { useEffect, useState } from "react";
import { fetchConnections, type Entity } from "../history/api";

const REFRESH_MS = 800;

/** The things that point to the conversation with `came_from`, in the order the server gives them. */
function cameFrom(entities: { relation: string; direction: string; other: Entity | null }[]): Entity[] {
  return entities
    .filter(c => c.relation === "came_from" && c.direction === "incoming" && c.other)
    .map(c => c.other as Entity);
}

/** `withArchived`: also what was archived, for a view that lets the person bring it back. */
export function useConversationItems(entityId: string, withArchived = false): { items: Entity[] | null; truncated: boolean; error: string | null } {
  const [items, setItems] = useState<Entity[] | null>(null);
  /** The server only sends the most recent connections; older ones are left out. */
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    let timer: number | undefined;
    setItems(null);
    setTruncated(false);
    setError(null);
    const load = () => {
      const mine = ++sequence;
      fetchConnections(entityId, withArchived)
        .then(d => { if (alive && mine === sequence) { setItems(cameFrom(d.connections)); setTruncated(d.truncated); setError(null); } })
        .catch(e => { if (alive && mine === sequence) setError(e instanceof Error ? e.message : String(e)); });
    };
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
  }, [entityId, withArchived]);

  return { items, truncated, error };
}
