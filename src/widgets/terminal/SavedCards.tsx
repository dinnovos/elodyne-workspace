// What came out of the conversation, as compact rows grouped by kind (decisions first). A group folds
// away; a row opens the item in a modal.

import { useState, type CSSProperties } from "react";
import { ChevronDown } from "lucide-react";
import type { Entity } from "../history/api";
import { dayLabel, kindColor, kindLabel, localDay, localTime } from "../history/format";
import { useConversationItems } from "../conversations/useConversationItems";
import { EntityModal } from "./EntityModal";
import { KindIcon } from "./kindIcons";

/** What matters most to find again goes first; any other kind follows in the order it came. */
const KIND_ORDER = ["decision", "task", "question", "error", "requirement", "idea", "lesson", "source"];

function rank(kind: string): number {
  const at = KIND_ORDER.indexOf(kind);
  return at === -1 ? KIND_ORDER.length : at;
}

/** "16:47" for today, "4 dic" for another day, nothing when it has no date. */
export function shortWhen(entity: Entity, today: string = localDay(new Date().toISOString())): string {
  if (!entity.occurred_at) return "";
  const day = localDay(entity.occurred_at, entity.occurred_day_only);
  if (day === today && !entity.occurred_day_only) return localTime(entity.occurred_at);
  return dayLabel(day).split(" ").slice(1).join(" ");
}

function instant(entity: Entity): number {
  const t = Date.parse(entity.occurred_at ?? entity.created_at);
  return Number.isNaN(t) ? 0 : t;
}

export function SavedCards({ entityId }: { entityId: string }) {
  const { items, error } = useConversationItems(entityId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());

  if (error && !items) return <p className="cv-error">No pude leer lo que salió de esta conversación: {error}</p>;
  if (!items) return <p className="cv-muted">Cargando…</p>;
  if (items.length === 0) {
    return (
      <div className="sc-empty">
        <p>Todavía no se ha guardado nada que venga de esta conversación.</p>
        <p className="cv-muted">Selecciona un texto en la terminal o en la pestaña Conversación para guardarlo.</p>
      </div>
    );
  }

  const groups = new Map<string, Entity[]>();
  for (const entity of items) groups.set(entity.kind, [...(groups.get(entity.kind) ?? []), entity]);
  const ordered = [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b));
  const open = items.find(entity => entity.id === openId) ?? null;

  const toggle = (kind: string) => setFolded(prev => {
    const next = new Set(prev);
    if (next.has(kind)) next.delete(kind); else next.add(kind);
    return next;
  });

  return (
    <div className="sc-root">
      {ordered.map(([kind, entities]) => {
        const expanded = !folded.has(kind);
        const listId = `sc-${entityId}-${kind}`;
        return (
          <section key={kind} className="sc-group" style={{ "--sc-color": kindColor(kind) } as CSSProperties} aria-label={kindLabel(kind)}>
            <button type="button" className="sc-head" aria-expanded={expanded} aria-controls={listId} onClick={() => toggle(kind)}>
              <span className="sc-badge" aria-hidden="true"><KindIcon kind={kind} /></span>
              <span className="sc-kind">{kindLabel(kind)}</span>
              <span className="sc-count">{entities.length}</span>
              <ChevronDown size={14} className="sc-chevron" aria-hidden="true" />
            </button>
            {expanded && (
              <ul className="sc-list" id={listId}>
                {[...entities].sort((a, b) => instant(b) - instant(a)).map(entity => {
                  const when = shortWhen(entity);
                  const retired = entity.status === "superseded" || entity.status === "archived";
                  return (
                    <li key={entity.id}>
                      <button type="button" className={`sc-card${retired ? " sc-retired" : ""}`} title={entity.title} onClick={() => setOpenId(entity.id)}>
                        <span className="sc-title">{entity.title}</span>
                        {when && <time className="sc-when" dateTime={entity.occurred_at ?? undefined}>{when}</time>}
                        {entity.summary && <span className="sc-summary">{entity.summary}</span>}
                        {(entity.confirmation === "suggested" || retired) && (
                          <span className="sc-tags">
                            {entity.confirmation === "suggested" && <span className="sc-tag sc-doubt">sin confirmar</span>}
                            {retired && <span className="sc-tag">{entity.status === "superseded" ? "reemplazada" : "archivada"}</span>}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
      {open && <EntityModal entity={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}
