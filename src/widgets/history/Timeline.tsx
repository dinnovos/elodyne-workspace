// Timeline mode: the undated band, the activity strip and the day-by-day feed, newest first.
// Selecting an item lights up its thread (what is connected to it) and dims the rest.

import { useMemo, useRef, useState, type UIEvent } from "react";
import { setOccurredAt, type Entity, type Person, type Summary, type TimelineFilters, type TimelineItem } from "./api";
import type { HistoryData } from "./useHistory";
import {
  KIND_COLOR, itemDay, kindColor, kindLabel, localTime, refNamesCommit,
  relativeDayLabel, shortSha, statusColor, statusLabel,
} from "./format";
import { itemId } from "./api";

const TYPE_CHIPS: { key: string | null; label: string; kinds: string[] | null }[] = [
  { key: null, label: "Todo", kinds: null },
  { key: "decision", label: "Decisiones", kinds: ["decision"] },
  { key: "source", label: "Reuniones y fuentes", kinds: ["source"] },
  { key: "idea", label: "Ideas", kinds: ["idea"] },
  { key: "task", label: "Tareas", kinds: ["task", "requirement"] },
  { key: "error", label: "Errores", kinds: ["error", "question"] },
  { key: "commits", label: "Commits", kinds: ["commits"] },
];

/** What links say about an item: who, which components, and where it came from. */
const HINTS: Record<string, string> = { came_from: "Salió de", replaces: "Reemplaza a", answers: "Responde a", born_from: "Nació de" };

export interface Selection {
  id: string;
  /** For the thread request. */
  key: { ref: string } | { shas: string[] };
  title: string;
}

interface Props {
  data: HistoryData;
  people: Person[];
  filters: TimelineFilters;
  setFilters: (f: TimelineFilters) => void;
  selection: Selection | null;
  thread: Set<string> | null;
  onSelect: (s: Selection | null) => void;
  onOpenRelations: (entityId: string) => void;
}

export function inThread(item: TimelineItem, thread: Set<string> | null): boolean {
  if (!thread) return true;
  if (item.type === "entity") return thread.has(item.entity.id);
  if (thread.has(item.id)) return true;
  return item.commits.some(c => [...thread].some(r => refNamesCommit(r, c.sha)));
}

export function selectionOf(item: TimelineItem): Selection {
  return item.type === "entity"
    ? { id: item.entity.id, key: { ref: item.entity.id }, title: item.entity.title }
    : { id: item.id, key: { shas: item.commits.map(c => c.sha) }, title: `${item.commits.length} commits de ${item.author}` };
}

export function Timeline({ data, people, filters, setFilters, selection, thread, onSelect, onOpenRelations }: Props) {
  const feedRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const activeChip = TYPE_CHIPS.find(c => JSON.stringify(c.kinds) === JSON.stringify(filters.kinds))?.key ?? null;

  const days = useMemo(() => {
    const out: { day: string; items: TimelineItem[] }[] = [];
    for (const item of data.items) {
      const day = itemDay(item);
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(item);
      else out.push({ day, items: [item] });
    }
    return out;
  }, [data.items]);

  const freshAbove = scrolled ? [...data.fresh].length : 0;

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrolled(el.scrollTop > 40);
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 300) data.loadMore();
  };

  return (
    <div className="hw-timeline">
      <div className="hw-filters">
        {TYPE_CHIPS.map(c => (
          <button
            key={c.label}
            type="button"
            className={`hw-chip${activeChip === c.key ? " on" : ""}`}
            onClick={() => setFilters({ ...filters, kinds: c.kinds })}
          >
            <span className="hw-dot" style={{ background: c.key ? KIND_COLOR[c.key] : "var(--text-primary)" }} />
            {c.label}
          </button>
        ))}
        {people.length > 0 && <span className="hw-sep" />}
        {people.length > 0 && (
          <button
            type="button"
            className={`hw-chip${filters.person === null ? " on" : ""}`}
            onClick={() => setFilters({ ...filters, person: null })}
          >
            Todas las personas
          </button>
        )}
        {people.map(p => (
          <button
            key={p.id}
            type="button"
            className={`hw-chip${filters.person === p.id ? " on" : ""}`}
            onClick={() => setFilters({ ...filters, person: p.id })}
          >
            {p.is_self ? `${p.name} (yo)` : p.name}
          </button>
        ))}
      </div>

      {data.summary && data.summary.undated.length > 0 && <UndatedBand undated={data.summary.undated} />}
      {data.summary && <ActivityStrip summary={data.summary} thread={thread} selectionId={selection?.id ?? null} onSelect={onSelect} />}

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

      <div className="hw-feed" ref={feedRef} onScroll={onScroll}>
        {freshAbove > 0 && (
          <button type="button" className="hw-fresh-pill" onClick={() => feedRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>
            ↑ {freshAbove} {freshAbove === 1 ? "novedad" : "novedades"}
          </button>
        )}
        {days.map(group => (
          <div key={group.day} className="hw-day">
            <div className="hw-day-label">{relativeDayLabel(group.day)}</div>
            <div className="hw-day-items">
              {group.items.map(item => (
                <FeedItem
                  key={itemId(item)}
                  item={item}
                  dim={!inThread(item, thread)}
                  selected={selection?.id === itemId(item)}
                  fresh={data.fresh.has(itemId(item))}
                  onSelect={() => onSelect(selectionOf(item))}
                />
              ))}
            </div>
          </div>
        ))}
        {!data.loading && days.length === 0 && !data.error && (
          <div className="hw-empty">
            {filters.kinds || filters.person || filters.q
              ? "Nada con estos filtros."
              : "Todavía no hay nada con fecha. Cuando Claude guarde decisiones, reuniones o tareas, aparecerán aquí."}
          </div>
        )}
        {(data.loading || data.loadingMore) && <div className="hw-empty">Cargando…</div>}
      </div>
    </div>
  );
}

function FeedItem({ item, dim, selected, fresh, onSelect }: {
  item: TimelineItem; dim: boolean; selected: boolean; fresh: boolean; onSelect: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cls = `hw-item${dim ? " dim" : ""}${selected ? " selected" : ""}${fresh ? " fresh" : ""}`;

  if (item.type === "commits") {
    return (
      <div className={cls}>
        <button type="button" className="hw-row" onClick={onSelect}>
          <span className="hw-time">{localTime(item.occurred_at)}</span>
          <span className="hw-kind" style={{ color: KIND_COLOR.commits }}><span className="hw-square" style={{ background: KIND_COLOR.commits }} />Commits</span>
          <span className="hw-body">
            <span className="hw-title">{item.commits.length} {item.commits.length === 1 ? "commit" : "commits"}{item.components.length > 0 ? ` en ${item.components.join(", ")}` : ""}</span>
            <span className="hw-meta">{item.author}</span>
          </span>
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
  const hint = item.links.find(l => l.direction === "outgoing" && HINTS[l.relation] && l.title);
  // A decision another one replaced reads as replaced even if nobody changed its status.
  const replaced = item.links.some(l => l.relation === "replaces" && l.direction === "incoming");
  const status = replaced && e.kind === "decision" ? "reemplazada" : statusLabel(e);
  const meta = [...new Set(people), ...new Set(components)].join(" · ");
  return (
    <div className={cls}>
      <button type="button" className="hw-row" onClick={onSelect}>
        <span className="hw-time">{localTime(e.occurred_at ?? "", e.occurred_day_only)}</span>
        <span className="hw-kind" style={{ color: kindColor(e.kind) }}><span className="hw-square" style={{ background: kindColor(e.kind) }} />{kindLabel(e.kind, e.subtype)}</span>
        <span className="hw-body">
          <span className="hw-title-line">
            <span className="hw-title">{e.title}</span>
            {status && <span className="hw-status" style={{ color: statusColor(status), borderColor: statusColor(status) }}>{status}</span>}
            {e.confirmation === "suggested" && <span className="hw-status" style={{ color: "#dcdcaa", borderColor: "#dcdcaa" }}>por revisar</span>}
          </span>
          {meta && <span className="hw-meta">{meta}</span>}
          {hint && <span className="hw-hint">{HINTS[hint.relation]}: {hint.title}</span>}
        </span>
      </button>
    </div>
  );
}

function UndatedBand({ undated }: { undated: Entity[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="hw-undated">
      <button type="button" className="hw-undated-head" onClick={() => setOpen(o => !o)}>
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
              onClick={() => onSelect({ id: m.id, key: { ref: m.id }, title: m.title })}
            />
          );
        })}
      </div>
      <div className="hw-bars">
        {weeks.map(w => (
          <div
            key={w.start}
            className="hw-bar"
            title={`Semana del ${w.start}: ${w.commits} commits`}
            style={{ height: `${4 + (w.commits / max) * 44}px` }}
          />
        ))}
      </div>
      <div className="hw-months">
        {months.map(m => <span key={`${m.label}-${m.left}`} style={{ left: `${m.left}%` }}>{m.label}</span>)}
      </div>
    </div>
  );
}

