// What came out of one conversation: its decisions, tasks, errors, ideas, questions and lessons,
// grouped by kind. Read when the row is opened and again when the memory changes. All text.

import { useConversationItems } from "./useConversationItems";
import type { Entity } from "../history/api";
import { kindColor, kindLabel } from "../history/format";

export function ConversationTree({ entityId }: { entityId: string }) {
  const { items, error } = useConversationItems(entityId);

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
