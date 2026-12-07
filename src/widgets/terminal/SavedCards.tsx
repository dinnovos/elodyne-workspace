// What came out of the conversation, as cards grouped by kind. A card opens the item in a modal.

import { useState, type CSSProperties } from "react";
import type { Entity } from "../history/api";
import { entityDate, kindColor, kindLabel } from "../history/format";
import { useConversationItems } from "../conversations/useConversationItems";
import { EntityModal } from "./EntityModal";
import { KindIcon } from "./kindIcons";

export function SavedCards({ entityId }: { entityId: string }) {
  const { items, error } = useConversationItems(entityId);
  const [openId, setOpenId] = useState<string | null>(null);

  if (error && !items) return <p className="cv-error">No pude leer lo que salió de esta conversación: {error}</p>;
  if (!items) return <p className="cv-muted">Cargando…</p>;
  if (items.length === 0) {
    return <p className="cv-muted">Todavía no se ha guardado nada que venga de esta conversación.</p>;
  }

  const groups = new Map<string, Entity[]>();
  for (const entity of items) groups.set(entity.kind, [...(groups.get(entity.kind) ?? []), entity]);
  const open = items.find(entity => entity.id === openId) ?? null;

  return (
    <div className="sc-root">
      {[...groups.entries()].map(([kind, entities]) => (
        <section key={kind} className="sc-group" aria-label={kindLabel(kind)}>
          <h4 className="sc-kind" style={{ color: kindColor(kind) }}><KindIcon kind={kind} /> {kindLabel(kind)} ({entities.length})</h4>
          {entities.map(entity => (
            <button
              key={entity.id} type="button" className="sc-card"
              style={{ "--sc-color": kindColor(entity.kind) } as CSSProperties}
              onClick={() => setOpenId(entity.id)}
            >
              <span className="sc-title">{entity.title}</span>
              {entity.summary && <span className="sc-summary">{entity.summary}</span>}
              <span className="sc-foot">
                {entityDate(entity)}
                {entity.confirmation === "suggested" && <span className="sc-doubt"> · sin confirmar</span>}
                {entity.status !== "active" && <span> · {entity.status === "superseded" ? "reemplazada" : "archivada"}</span>}
              </span>
            </button>
          ))}
        </section>
      ))}
      {open && <EntityModal entity={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}
