// Timeline mode: the undated band, the activity strip and the day-by-day feed, newest first.
// Selecting an item lights up its thread (what is connected to it) and dims the rest.

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type UIEvent } from "react";
import {
  itemId, itemInstant, setOccurredAt,
  type Entity, type Summary, type TimelineFilters, type TimelineItem,
} from "./api";
import type { HistoryData } from "./useHistory";
import {
  KIND_COLOR, itemDay, kindColor, kindLabel, localDay, localTime, own,
  relativeDayLabel, shortSha, stateChip,
} from "./format";
import { Glyph, KindIcon } from "./icons";
import { inThread, threadCommitPrefixes } from "./thread";
import { useToday } from "./useToday";

/** What links say about an item: where it came from. */
const HINTS: Record<string, string> = { came_from: "Salió de", replaces: "Reemplaza a", answers: "Responde a", born_from: "Nació de" };

/** How long something new is in view before its dot goes out. */
const NEW_DOT_MS = 2_000;
/** How much of a row must be on screen to count as seen. */
const SEEN_RATIO = 0.6;

/** Pages asked for, at most, to reach an item the user wants to see. */
const MAX_REVEAL_PAGES = 15;

export interface Selection {
  id: string;
  /** For the thread request. */
  key: { ref: string } | { shas: string[] };
  title: string;
}

interface Props {
  data: HistoryData;
  /** What is being filtered: the empty state says whether a filter is the reason for nothing. */
  filters: TimelineFilters;
  /** The last visit: what was saved after it carries a dot, and a line shows where it falls in the list. */
  since?: string | null;
  selection: Selection | null;
  /** The item whose modal is open: its row reads as the one in hand. */
  openedId: string | null;
  thread: Set<string> | null;
  /** An item to scroll to (loading older pages if it is not there yet). */
  reveal: string | null;
  onRevealed: () => void;
  onSelect: (s: Selection | null) => void;
  /** A click on an item that is an entity: its detail opens. */
  onOpen: (entity: Entity) => void;
  onOpenRelations: (entityId: string) => void;
  /** Items deleted here that wait out their "Deshacer" are not shown. */
  isHidden?: (id: string) => boolean;
  /** The status just chosen here, before the list catches up. */
  statusOf?: (entity: Entity) => string;
}

function selectionOf(item: TimelineItem): Selection {
  return item.type === "entity"
    ? { id: item.entity.id, key: { ref: item.entity.id }, title: item.entity.title }
    : { id: item.id, key: { shas: item.commits.map(c => c.sha) }, title: `${item.commits.length} commits de ${item.author}` };
}

export function Timeline({ data, filters, since = null, selection, openedId, thread, reveal, onRevealed, onSelect, onOpen, onOpenRelations, isHidden, statusOf }: Props) {
  const feedRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const revealPages = useRef(0);
  const today = useToday();

  const days = useMemo(() => {
    const out: { day: string; items: TimelineItem[] }[] = [];
    for (const item of data.items) {
      if (item.type === "entity" && isHidden?.(item.entity.id)) continue;
      const day = itemDay(item);
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(item);
      else out.push({ day, items: [item] });
    }
    return out;
  }, [data.items, isHidden]);

  // The list is in the order things happened, so the line falls where what happened before the last visit starts
  // (a fact saved later but dated earlier is below it, and carries a dot for being new). With nothing above it, there is no line.
  const sinceMs = since ? Date.parse(since) : NaN;
  const visitBefore = useMemo(() => {
    if (!Number.isFinite(sinceMs)) return null;
    const shown = days.flatMap(d => d.items);
    const at = shown.findIndex(item => itemInstant(item) < sinceMs);
    return at > 0 ? itemId(shown[at]) : null;
  }, [days, sinceMs]);
  const commitPrefixes = useMemo(() => threadCommitPrefixes(thread), [thread]);
  const selectedId = selection?.id ?? null;
  const pickItem = useCallback(
    (item: TimelineItem) => (item.type === "entity" ? onOpen(item.entity) : onSelect(selectionOf(item))),
    [onSelect, onOpen],
  );

  const freshAbove = scrolled ? data.fresh.size : 0;
  const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrolled(el.scrollTop > 40);
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 300) data.loadMore();
  };

  // A page that does not fill the feed has nothing to scroll: ask for the next one until it does.
  useEffect(() => {
    const el = feedRef.current;
    if (!el || reveal) return;
    if (data.hasMore && !data.loading && !data.loadingMore && !data.moreError && el.scrollHeight <= el.clientHeight + 40) {
      data.loadMore();
    }
    // loadMore changes with the cursor, which is already in the dependencies below.
  }, [data.items, data.hasMore, data.loading, data.loadingMore, data.moreError]);

  // Scroll to an item asked for from outside; older pages are loaded until it is there.
  useEffect(() => {
    if (!reveal) { revealPages.current = 0; return; }
    const node = feedRef.current?.querySelector(`[data-item-id="${CSS.escape(reveal)}"]`);
    if (node) {
      node.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
      onRevealed();
    } else if (data.hasMore && revealPages.current < MAX_REVEAL_PAGES) {
      if (!data.loadingMore && !data.moreError) {
        revealPages.current += 1;
        data.loadMore();
      }
    } else if (!data.loading && !data.loadingMore) {
      onRevealed();
    }
  }, [reveal, data.items, data.hasMore, data.loading, data.loadingMore, data.moreError]);

  return (
    <div className="hw-timeline">
      {data.summary && data.summary.undated.length > 0 && <UndatedBand undated={data.summary.undated} />}
      {data.summary && <ActivityStrip summary={data.summary} thread={thread} selectionId={selectedId} onSelect={onSelect} />}

      {selection && (
        <div className="hw-thread">
          <span>Hilo de <strong>{selection.title}</strong>{thread ? ` · ${Math.max(0, thread.size - 1)} conectados resaltados` : " · buscando…"}</span>
          {"ref" in selection.key && (
            <button type="button" className="hw-primary" onClick={() => onOpenRelations(selection.id)}>Ver relaciones</button>
          )}
          <button type="button" className="hw-ghost" onClick={() => onSelect(null)}>Quitar hilo</button>
        </div>
      )}

      {data.importing && <div className="hw-note">Leyendo el historial de git… los commits aparecerán solos.</div>}
      {data.importError && <div className="hw-note">Git: {data.importError}</div>}
      {data.error && <div className="hw-note hw-error">No pude leer la historia: {data.error}</div>}

      <div className="hw-sr" role="status" aria-live="polite">
        {data.fresh.size > 0 ? `${data.fresh.size} ${data.fresh.size === 1 ? "novedad" : "novedades"} en la historia` : ""}
      </div>

      <div className="hw-feed" ref={feedRef} onScroll={onScroll}>
        {freshAbove > 0 && (
          <button
            type="button"
            className="hw-fresh-pill"
            onClick={() => feedRef.current?.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" })}
          >
            ↑ {freshAbove} {freshAbove === 1 ? "novedad" : "novedades"}
          </button>
        )}
        {days.map((group, i) => (
          <div key={`${group.day}-${i}`} className="hw-day">
            <div className="hw-day-label">{relativeDayLabel(group.day, today)}</div>
            <div className="hw-day-items">
              {group.items.map(item => (
                <Fragment key={itemId(item)}>
                  {itemId(item) === visitBefore && since && <VisitLine since={since} today={today} />}
                  <FeedItem
                    item={item}
                    dim={!inThread(item, thread, commitPrefixes)}
                    selected={selectedId === itemId(item) || openedId === itemId(item)}
                    status={item.type === "entity" ? statusOf?.(item.entity) : undefined}
                    fresh={data.fresh.has(itemId(item))}
                    isNew={item.type === "entity" && Number.isFinite(sinceMs) && Date.parse(item.entity.created_at) > sinceMs}
                    onSelect={pickItem}
                  />
                </Fragment>
              ))}
            </div>
          </div>
        ))}
        {!data.loading && days.length === 0 && !data.error && (
          <div className="hw-empty">
            {filters.kinds || filters.person || filters.q || filters.attention
              ? "Nada con estos filtros."
              : "Todavía no hay nada con fecha. Cuando Claude guarde decisiones, reuniones o tareas, aparecerán aquí."}
          </div>
        )}
        {(data.loading || data.loadingMore) && <div className="hw-empty">Cargando…</div>}
        {data.moreError && (
          <div className="hw-note hw-error">
            No pude cargar más: {data.moreError}{" "}
            <button type="button" className="hw-small" onClick={data.retryMore}>Reintentar</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Where the last visit falls among the things the list shows. */
function VisitLine({ since, today }: { since: string; today: string }) {
  const label = `Antes de tu última visita · ${relativeDayLabel(localDay(since), today)}`;
  return <div className="hw-visit" role="separator" aria-label={label}><span aria-hidden="true">{label}</span></div>;
}

/** A dot for what was saved since the last visit: it goes out once the row has been in view for a moment. */
function useNewDot(isNew: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!isNew || seen || !el || typeof IntersectionObserver === "undefined") return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(entries => {
      window.clearTimeout(timer);
      // Entries can queue up: the last one says where the row is now.
      if (entries[entries.length - 1]?.isIntersecting) timer = window.setTimeout(() => setSeen(true), NEW_DOT_MS);
    }, { threshold: SEEN_RATIO });
    observer.observe(el);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [isNew, seen]);
  return { ref, showDot: isNew && !seen };
}

const FeedItem = memo(function FeedItem({ item, dim, selected, fresh, isNew, status, onSelect }: {
  item: TimelineItem; dim: boolean; selected: boolean; fresh: boolean;
  /** Saved after the last visit. */
  isNew: boolean;
  /** The status chosen here and not yet in the list. */
  status?: string; onSelect: (item: TimelineItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const { ref, showDot } = useNewDot(isNew);
  const cls = `hw-item${dim ? " dim" : ""}${selected ? " selected" : ""}${fresh ? " fresh" : ""}`;

  if (item.type === "commits") {
    return (
      <div className={cls} data-item-id={item.id} style={{ "--k": KIND_COLOR.commits } as CSSProperties}>
        <button type="button" className="hw-row" aria-pressed={selected} onClick={() => onSelect(item)}>
          <span className="hw-bar" aria-hidden="true" />
          <KindIcon kind="commits" />
          <span className="hw-body">
            <span className="hw-title">{item.commits.length} {item.commits.length === 1 ? "commit" : "commits"}{item.components.length > 0 ? ` en ${item.components.join(", ")}` : ""}</span>
            <span className="hw-line"><span className="hw-meta">{item.author}</span></span>
          </span>
          <span className="hw-time">{localTime(item.occurred_at)}</span>
        </button>
        <button type="button" className="hw-expand" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? "Ocultar" : "Ver commits"}</button>
        {open && (
          <div className="hw-commits">
            {item.commits.map(c => (
              <div key={c.sha} className="hw-commit"><span className="hw-sha">{shortSha(c.sha)}</span><span>{c.title}</span></div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const e = item.entity;
  const people = item.links.filter(l => l.kind === "person" && l.title).map(l => l.title as string);
  const components = item.links.filter(l => l.kind === "component" && l.title).map(l => l.title as string);
  const hint = item.links.find(l => l.direction === "outgoing" && own(HINTS, l.relation) && l.title);
  // A decision another one replaced reads as replaced even if nobody changed its status.
  const replaced = item.links.some(l => l.relation === "replaces" && l.direction === "incoming");
  const state = stateChip(status && status !== e.status ? { ...e, status } : e, replaced);
  const meta = [...new Set(people), ...new Set(components)].join(" · ");
  // A fact whose day is all that is known has no hour to show.
  const time = e.occurred_at && !e.occurred_day_only ? localTime(e.occurred_at) : null;
  return (
    <div className={cls} data-item-id={e.id} style={{ "--k": kindColor(e.kind) } as CSSProperties} ref={ref}>
      <button type="button" className="hw-row" aria-pressed={selected} onClick={() => onSelect(item)}>
        <span className="hw-bar" aria-hidden="true" />
        <KindIcon kind={e.kind} />
        <span className="hw-body">
          <span className="hw-title">
            {showDot && <i className="hw-new-dot" aria-hidden="true" />}
            {e.title}
            {showDot && <span className="hw-sr"> (nueva)</span>}
          </span>
          <span className="hw-line">
            <span className="hw-kindname">{kindLabel(e.kind, e.subtype)}</span>
            {meta && <span className="hw-meta">{meta}</span>}
            {e.confirmation === "suggested" && <span className="hw-state hw-state--review"><Glyph name="review" />por revisar</span>}
            {state && (
              <span className={`hw-state hw-state--${state.tone}`}>
                {state.tone === "open" && <Glyph name="open" />}
                {state.tone === "done" && <Glyph name="done" />}
                {state.label}
              </span>
            )}
          </span>
          {hint && <span className="hw-hint">{own(HINTS, hint.relation)}: {hint.title}</span>}
        </span>
        {time && <span className="hw-time">{time}</span>}
      </button>
    </div>
  );
});

function UndatedBand({ undated }: { undated: Entity[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="hw-undated">
      <button type="button" className="hw-undated-head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <strong>{undated.length} sin fecha</strong>
        <span className="hw-muted">— no aparecen en la línea hasta que se sepa cuándo ocurrieron</span>
        <span className="hw-muted hw-push">{open ? "Ocultar" : "Mostrar"}</span>
      </button>
      {open && (
        <div className="hw-undated-list">
          {undated.map(e => <UndatedRow key={e.id} entity={e} />)}
        </div>
      )}
    </div>
  );
}

function UndatedRow({ entity }: { entity: Entity }) {
  const [editing, setEditing] = useState(false);
  const [day, setDay] = useState("");
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const origin = typeof entity.origin?.ref === "string" ? entity.origin.ref : "";

  const save = async () => {
    if (!day) return;
    setBusy(true);
    setError(null);
    try {
      await setOccurredAt(entity.id, day, time || null);
      // The server announces the change; the widget reloads and the row leaves the band.
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="hw-undated-row">
      <span className="hw-kind" style={{ color: kindColor(entity.kind) }}>{kindLabel(entity.kind, entity.subtype)}</span>
      <span className="hw-undated-title">{entity.title}</span>
      {origin && <span className="hw-muted">{origin}</span>}
      {editing ? (
        <span className="hw-date-form">
          <label className="hw-sr" htmlFor={`d-${entity.id}`}>Día</label>
          <input id={`d-${entity.id}`} type="date" value={day} onChange={e => setDay(e.target.value)} />
          <label className="hw-sr" htmlFor={`t-${entity.id}`}>Hora (opcional)</label>
          <input id={`t-${entity.id}`} type="time" value={time} onChange={e => setTime(e.target.value)} />
          <button type="button" className="hw-primary" disabled={!day || busy} onClick={() => void save()}>Guardar</button>
          <button type="button" className="hw-ghost" onClick={() => setEditing(false)}>Cancelar</button>
        </span>
      ) : (
        <button type="button" className="hw-small" onClick={() => setEditing(true)}>Poner fecha</button>
      )}
      {error && <span className="hw-error">{error}</span>}
    </div>
  );
}

function ActivityStrip({ summary, thread, selectionId, onSelect }: {
  summary: Summary; thread: Set<string> | null; selectionId: string | null; onSelect: (s: Selection) => void;
}) {
  const weeks = summary.weeks;
  if (weeks.length === 0) return null;
  const start = Date.parse(`${weeks[0].start}T00:00:00`);
  const end = Date.parse(`${weeks[weeks.length - 1].start}T00:00:00`) + 7 * 86_400_000;
  const max = Math.max(1, ...weeks.map(w => w.commits));
  const pos = (iso: string, dayOnly: boolean) => {
    const t = dayOnly ? Date.parse(`${iso.slice(0, 10)}T12:00:00`) : Date.parse(iso);
    return ((t - start) / (end - start)) * 100;
  };
  const months: { label: string; left: number }[] = [];
  weeks.forEach((w, i) => {
    const d = new Date(`${w.start}T00:00:00`);
    const label = d.toLocaleDateString("es", { month: "short" });
    if (i === 0 || months[months.length - 1].label !== label) months.push({ label, left: (i / weeks.length) * 100 });
  });

  return (
    <div className="hw-strip">
      <div className="hw-strip-head">
        <span>Actividad · últimos 6 meses</span>
        <span>barras: commits por semana · rombos: hitos</span>
      </div>
      <div className="hw-markers">
        {summary.milestones.map(m => {
          const left = pos(m.occurred_at, m.occurred_day_only);
          if (left < 0 || left > 100) return null;
          const dim = thread !== null && !thread.has(m.id);
          return (
            <button
              key={m.id}
              type="button"
              className={`hw-marker${selectionId === m.id ? " selected" : ""}`}
              style={{ left: `${left}%`, background: kindColor(m.kind), opacity: dim ? 0.2 : 1 }}
              title={`${kindLabel(m.kind, m.subtype)}: ${m.title}`}
              aria-label={`${kindLabel(m.kind, m.subtype)}: ${m.title}`}
              aria-pressed={selectionId === m.id}
              onClick={() => onSelect({ id: m.id, key: { ref: m.id }, title: m.title })}
            />
          );
        })}
      </div>
      <div
        className="hw-bars"
        role="img"
        aria-label={`Commits por semana, las últimas ${weeks.length} semanas: ${weeks.map(w => w.commits).join(", ")}`}
      >
        {weeks.map(w => (
          <div
            key={w.start}
            className="hw-bar"
            title={`Semana del ${w.start}: ${w.commits} commits`}
            style={{ height: `${4 + (w.commits / max) * 44}px` }}
          />
        ))}
      </div>
      <div className="hw-months" aria-hidden="true">
        {months.map(m => <span key={`${m.label}-${m.left}`} style={{ left: `${m.left}%` }}>{m.label}</span>)}
      </div>
    </div>
  );
}
