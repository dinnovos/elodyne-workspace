// What came out of the conversation, as compact rows. What is still open is grouped by kind (decisions
// first); what was attended to goes, struck through, to a group of its own at the end; what was
// archived only shows when asked. Each row closes in one click (or a key: D, A, Supr) with a way back,
// opens the item in a modal, and can be taken up by Claude: typed at the terminal's prompt with a button,
// R, or by dragging the row onto the terminal. The data, the actions and the modal belong to the panel
// (ConversationPanel): what is read here is also what the tabs count, the reader marks and the graph shows.

import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Archive, ArchiveRestore, Check, ChevronDown, MessageSquareQuote, MessageSquareShare, Network, RotateCcw, Trash2 } from "lucide-react";
import type { Entity } from "../history/api";
import { dayLabel, kindColor, kindLabel, localDay, localTime } from "../history/format";
import { savedRank } from "../kinds";
import { KindIcon } from "./kindIcons";
import { CLOSED_STATUSES } from "./savedSummary";
import type { ItemActions } from "./useItemActions";
import type { Retake } from "./retake";
import { jumpTargetOf, type JumpTarget } from "./originJump";

const DONE_GROUP = "done";
const ARCHIVED_GROUP = "archived";
const CLOSED = CLOSED_STATUSES;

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

function ItemRow({ entity, status, actions, retake, onRetake, onSeeOrigin, onSeeGraph, onConfirm, onOpen }: {
  entity: Entity; status: string; actions: ItemActions; retake?: Retake; onRetake: () => void;
  /** Present when the item knows where in the conversation it was said. */
  onSeeOrigin?: () => void;
  /** Shows the item in the graph tab. */
  onSeeGraph?: () => void;
  /** Present for an item saved with a doubt: accepts it as it is. */
  onConfirm?: () => void;
  onOpen: () => void;
}) {
  const when = shortWhen(entity);
  const closed = CLOSED.has(status);
  const archived = status === "archived";
  const toggleDone = () => actions.setStatus(entity, status === "done" ? "active" : "done");
  const toggleArchive = () => actions.setStatus(entity, archived ? "active" : "archived");

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const key = e.key.toLowerCase();
    if (key === "d") { e.preventDefault(); toggleDone(); }
    else if (key === "a") { e.preventDefault(); toggleArchive(); }
    else if (e.key === "Delete") { e.preventDefault(); actions.remove(entity); }
    else if (key === "r" && retake) { e.preventDefault(); onRetake(); }
    else if (key === "v" && onSeeOrigin) { e.preventDefault(); onSeeOrigin(); }
    else if (key === "g" && onSeeGraph) { e.preventDefault(); onSeeGraph(); }
  };

  return (
    <li className={`sc-row${closed ? " sc-closed" : ""}${archived ? " sc-archived" : ""}`}>
      <button type="button" className="sc-card" title={entity.title} onClick={onOpen} onKeyDown={onKeyDown}
        aria-keyshortcuts={`${retake ? "R " : ""}${onSeeOrigin ? "V " : ""}${onSeeGraph ? "G " : ""}D A Delete`}
        onPointerDown={retake ? e => retake.beginDrag(entity, e, onRetake) : undefined}>
        <span className="sc-title">{entity.title}</span>
        {when && <time className="sc-when" dateTime={entity.occurred_at ?? undefined}>{when}</time>}
        {entity.summary && <span className="sc-summary">{entity.summary}</span>}
        {(entity.confirmation === "suggested" || status === "superseded") && (
          <span className="sc-tags">
            {entity.confirmation === "suggested" && <span className="sc-tag sc-doubt">sin confirmar</span>}
            {status === "superseded" && <span className="sc-tag">reemplazada</span>}
          </span>
        )}
      </button>
      <span className="sc-actions">
        {onConfirm && (
          <button type="button" className="sc-act sc-act-main" onClick={onConfirm}
            aria-label={`Confirmar «${entity.title}»`} title="Confirmar: aceptarlo como está">
            <Check size={14} aria-hidden="true" /><span className="sc-act-text">Confirmar</span>
          </button>
        )}
        {onSeeGraph && (
          <button type="button" className="sc-act" onClick={onSeeGraph}
            aria-label={`Ver «${entity.title}» en el grafo`} title="Ver en el grafo (G)">
            <Network size={14} aria-hidden="true" />
          </button>
        )}
        {onSeeOrigin && (
          <button type="button" className="sc-act" onClick={onSeeOrigin}
            aria-label={`Ver dónde se dijo «${entity.title}»`} title="Ver dónde se dijo (V)">
            <MessageSquareQuote size={14} aria-hidden="true" />
          </button>
        )}
        {retake && (
          <button type="button" className="sc-act sc-act-main" onClick={onRetake}
            aria-label={`Retomar «${entity.title}» en Claude`} title="Retomar en Claude (R, o arrástralo a la terminal)">
            <MessageSquareShare size={14} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="sc-act" onClick={toggleDone}
          aria-label={status === "done" ? `Reabrir «${entity.title}»` : `Marcar «${entity.title}» como atendido`}
          title={status === "done" ? "Reabrir (D)" : "Marcar como atendido (D)"}>
          {status === "done" ? <RotateCcw size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
        </button>
        <button type="button" className="sc-act" onClick={toggleArchive}
          aria-label={archived ? `Desarchivar «${entity.title}»` : `Archivar «${entity.title}»`}
          title={archived ? "Desarchivar (A)" : "Archivar (A)"}>
          {archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
        </button>
        <button type="button" className="sc-act sc-act-danger" onClick={() => actions.remove(entity)}
          aria-label={`Eliminar «${entity.title}»`} title="Eliminar (Supr)">
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </span>
    </li>
  );
}

function Group({ id, label, icon, color, entities, folded, onToggle, children }: {
  id: string; label: string; icon: ReactNode; color: string; entities: number;
  folded: boolean; onToggle: () => void; children: ReactNode;
}) {
  return (
    <section className="sc-group" style={{ "--sc-color": color } as CSSProperties} aria-label={label}>
      <button type="button" className="sc-head" aria-expanded={!folded} aria-controls={id} onClick={onToggle}>
        <span className="sc-badge" aria-hidden="true">{icon}</span>
        <span className="sc-kind">{label}</span>
        <span className="sc-count">{entities}</span>
        <ChevronDown size={14} className="sc-chevron" aria-hidden="true" />
      </button>
      {!folded && <ul className="sc-list" id={id}>{children}</ul>}
    </section>
  );
}

export function SavedCards({ entityId, saved, actions, onOpen, takeUp, retake, onSeeOrigin, onSeeGraph, onConfirm }: {
  entityId: string;
  /** What the conversation produced, as the panel read it. */
  saved: { items: Entity[] | null; truncated: boolean; error: string | null };
  actions: ItemActions;
  onOpen: (entity: Entity) => void;
  /** Types the item at the terminal's prompt (and says so). */
  takeUp: (entity: Entity) => boolean;
  retake?: Retake;
  /** Takes the person to the message of the conversation where an item was said. */
  onSeeOrigin?: (target: JumpTarget) => void;
  onSeeGraph?: (entity: Entity) => void;
  onConfirm?: (entity: Entity) => void;
}) {
  const { items, truncated, error } = saved;
  /** The done group starts folded; the others open. */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [showArchived, setShowArchived] = useState(false);

  if (error && !items) return <p className="cv-error">No pude leer lo que salió de esta conversación: {error}</p>;
  if (!items) return <p className="cv-muted">Cargando…</p>;

  const visible = items.filter(entity => !actions.isHidden(entity.id));
  const open = new Map<string, Entity[]>();
  const closed: Entity[] = [];
  const archived: Entity[] = [];
  for (const entity of [...visible].sort((a, b) => instant(b) - instant(a))) {
    const status = actions.statusOf(entity);
    if (status === "archived") archived.push(entity);
    else if (CLOSED.has(status)) closed.push(entity);
    else open.set(entity.kind, [...(open.get(entity.kind) ?? []), entity]);
  }
  const ordered = [...open.entries()].sort(([a], [b]) => savedRank(a) - savedRank(b));

  const isFolded = (group: string) => (group === DONE_GROUP) !== toggled.has(group);
  const toggle = (group: string) => setToggled(prev => {
    const next = new Set(prev);
    if (next.has(group)) next.delete(group); else next.add(group);
    return next;
  });
  /** The way back to the message an item came from, when the item knows it. */
  const originOf = (entity: Entity): (() => void) | undefined => {
    if (!onSeeOrigin) return undefined;
    const target = jumpTargetOf(entity);
    return target ? () => onSeeOrigin(target) : undefined;
  };
  const rows = (entities: Entity[]) => entities.map(entity => (
    <ItemRow key={entity.id} entity={entity} status={actions.statusOf(entity)} actions={actions} retake={retake}
      onRetake={() => { takeUp(entity); }} onSeeOrigin={originOf(entity)} onOpen={() => onOpen(entity)}
      onSeeGraph={onSeeGraph ? () => onSeeGraph(entity) : undefined}
      onConfirm={onConfirm && entity.confirmation === "suggested" ? () => onConfirm(entity) : undefined} />
  ));
  const listId = (group: string) => `sc-${entityId}-${group}`;

  return (
    <div className="sc-root">
      {visible.length === 0 && (
        <div className="sc-empty">
          <p>Todavía no se ha guardado nada que venga de esta conversación.</p>
          <p className="cv-muted">Selecciona un texto en la terminal o en la pestaña Conversación para guardarlo.</p>
        </div>
      )}
      {visible.length > 0 && ordered.length === 0 && (
        <p className="sc-clear"><Check size={14} aria-hidden="true" /> No queda nada abierto en esta conversación.</p>
      )}
      {ordered.map(([kind, entities]) => (
        <Group key={kind} id={listId(kind)} label={kindLabel(kind)} icon={<KindIcon kind={kind} />} color={kindColor(kind)}
          entities={entities.length} folded={isFolded(kind)} onToggle={() => toggle(kind)}>
          {rows(entities)}
        </Group>
      ))}
      {closed.length > 0 && (
        <Group id={listId(DONE_GROUP)} label="Atendido" icon={<Check size={13} />} color="var(--hw-other)"
          entities={closed.length} folded={isFolded(DONE_GROUP)} onToggle={() => toggle(DONE_GROUP)}>
          {rows(closed)}
        </Group>
      )}
      {archived.length > 0 && (showArchived ? (
        <Group id={listId(ARCHIVED_GROUP)} label="Archivado" icon={<Archive size={13} />} color="var(--hw-other)"
          entities={archived.length} folded={false} onToggle={() => setShowArchived(false)}>
          {rows(archived)}
        </Group>
      ) : (
        <button type="button" className="sc-more" onClick={() => setShowArchived(true)}>Mostrar archivados ({archived.length})</button>
      ))}
      {truncated && (
        <p className="cv-muted sc-truncated">Hay más elementos de los que caben aquí: se muestran los más recientes.</p>
      )}
    </div>
  );
}
