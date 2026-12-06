// What came out of one conversation: its decisions, tasks, errors, ideas, questions and lessons,
// grouped by kind. Read when the row is opened and again when the memory changes. All text.

import { useEffect, useState } from "react";
import { fetchConnections, type Entity } from "../history/api";
import { kindColor, kindLabel } from "../history/format";

const REFRESH_MS = 800;

/** The things that point to the conversation with `came_from`, in the order the server gives them. */
function cameFrom(entities: { relation: string; direction: string; other: Entity | null }[]): Entity[] {
  return entities
    .filter(c => c.relation === "came_from" && c.direction === "incoming" && c.other)
    .map(c => c.other as Entity);
}

export function ConversationTree({ entityId }: { entityId: string }) {
  const [items, setItems] = useState<Entity[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    let timer: number | undefined;
    setItems(null);
    setError(null);
    const load = () => {
      const mine = ++sequence;
      fetchConnections(entityId)
        .then(d => { if (alive && mine === sequence) { setItems(cameFrom(d.connections)); setError(null); } })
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
  }, [entityId]);

  if (error && !items) return <p className="cv-error">No pude leer lo que salió de esta conversación: {error}</p>;
  if (!items) return <p className="cv-muted">Cargando…</p>;
  if (items.length === 0) {
    return <p className="cv-muted">Todavía no se ha guardado nada que venga de esta conversación.</p>;
  }

  const groups = new Map<string, Entity[]>();
  for (const entity of items) groups.set(entity.kind, [...(groups.get(entity.kind) ?? []), entity]);

  return (
    <div className="cv-tree">
      {[...groups.entries()].map(([kind, entities]) => (
        <div key={kind} className="cv-tree-group">
          <div className="cv-tree-kind" style={{ color: kindColor(kind) }}>{kindLabel(kind)} ({entities.length})</div>
          <ul className="cv-tree-items">
            {entities.map(entity => <li key={entity.id}>{entity.title}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}
