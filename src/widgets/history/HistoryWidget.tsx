// History widget: what happened in the project, in the order it happened (Timeline), and how
// one thing connects to the rest (Relations). It follows the desktop's project and updates
// by itself when Claude saves something or new commits are read.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopProjectId } from "../../canvas/layout/store";
import { fetchPeople, fetchThread, type AttentionKind, type Entity, type Person, type TimelineFilters } from "./api";
import { useHistory } from "./useHistory";
import { useLastVisit } from "./useLastVisit";
import { AttentionBand } from "./AttentionBand";
import { Timeline, type Selection } from "./Timeline";
import { RelationsView } from "./RelationsView";
import { EntitySearch } from "./EntitySearch";
import { FilterMenu } from "./FilterMenu";
import { EntityOpener } from "./EntityOpener";
import { ItemToast } from "../terminal/ItemToast";
import { useItemActions } from "../terminal/useItemActions";
import "../semantic-colors.css";
import "./HistoryWidget.css";

const SEARCH_DEBOUNCE_MS = 300;
/** What Claude links while a thread is lit shows up after this long without more changes. */
const THREAD_REFRESH_MS = 800;
const NO_FILTERS: TimelineFilters = { kinds: null, person: null, q: "" };

export function HistoryWidget(_props: WidgetProps) {
  const projectId = useDesktopProjectId();
  const [mode, setMode] = useState<"timeline" | "relations">("timeline");
  const [filters, setFilters] = useState<TimelineFilters>(NO_FILTERS);
  const [search, setSearch] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [thread, setThread] = useState<Set<string> | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const [center, setCenter] = useState<string | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  /** The item whose modal is open. */
  const [opened, setOpened] = useState<Entity | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const visit = useLastVisit(projectId);
  // What is new is counted from the last visit, so the filter carries it.
  const requested = useMemo(
    () => (filters.attention === "new" ? { ...filters, since: visit.since } : filters),
    [filters, visit.since],
  );
  const data = useHistory(projectId, requested, visit.since);
  const entities = useMemo(() => data.items.flatMap(i => (i.type === "entity" ? [i.entity] : [])), [data.items]);
  const actions = useItemActions(entities);

  // Typing settles before searching.
  useEffect(() => {
    const t = window.setTimeout(() => setFilters(f => (f.q === search ? f : { ...f, q: search })), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPeople([]);
    if (!projectId) return;
    let alive = true;
    const load = () => fetchPeople(projectId).then(p => { if (alive) setPeople(p); }).catch(() => {});
    void load();
    const onChange = (e: Event) => {
      const r = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (r === "people" || r === "*") void load();
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => { alive = false; window.removeEventListener("elodyne:data-changed", onChange); };
  }, [projectId]);

  // A new project starts clean.
  useEffect(() => {
    setSelection(null);
    setReveal(null);
    setCenter(null);
    setTrail([]);
    setSearching(false);
    setOpened(null);
    setMode("timeline");
  }, [projectId]);

  // The thread of the selection. It is read once when something is selected and again, after a
  // pause, when the memory changes, so new links light up; a failed re-read keeps what was lit.
  useEffect(() => {
    if (!selection) { setThread(null); return; }
    let alive = true;
    let timer: number | undefined;
    let sequence = 0;
    const load = () => {
      const mine = ++sequence;
      fetchThread(selection.key)
        .then(r => { if (alive && mine === sequence) setThread(new Set([selection.id, ...r.refs])); })
        .catch(() => { if (alive && mine === sequence) setThread(prev => prev ?? new Set([selection.id])); });
    };
    setThread(null);
    load();
    const onChange = (e: Event) => {
      const r = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (r !== "memory" && r !== "*") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, THREAD_REFRESH_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [selection]);

  const pickAttention = (kind: AttentionKind | null) => setFilters(f => ({ ...f, attention: kind }));
  const markSeen = () => {
    // The things that were new no longer are: the filter that listed them has nothing left to say.
    if (filters.attention === "new") pickAttention(null);
    visit.markSeen();
  };

  const openRelations = useCallback((id: string) => {
    setTrail([]);
    setCenter(id);
    setMode("relations");
  }, []);

  // Leaving the relations by the tabs ends a search that was open: coming back shows what was open.
  useEffect(() => {
    if (mode === "timeline") setSearching(false);
  }, [mode]);

  const showRelationsTab = () => {
    if (mode === "relations") return;
    if (selection && "ref" in selection.key) openRelations(selection.id);
    else setMode("relations");
  };

  const recenter = (id: string) => {
    if (id === center) return;
    if (center) setTrail(t => [...t, center]);
    setCenter(id);
  };

  const back = () => {
    if (trail.length === 0) { setMode("timeline"); return; }
    setCenter(trail[trail.length - 1]);
    setTrail(t => t.slice(0, -1));
  };

  const showInTimeline = (entity: Entity) => {
    setFilters(NO_FILTERS);
    setSearch("");
    setSelection({ id: entity.id, key: { ref: entity.id }, title: entity.title });
    setReveal(entity.id);
    setMode("timeline");
  };

  /** Opens what was chosen in the search; where the user was stays one step back. */
  const pickFromSearch = (id: string) => {
    if (center && center !== id) setTrail(t => [...t, center]);
    setCenter(id);
    setSearching(false);
  };

  /** Everything of one person: the timeline, filtered to them. */
  const showPerson = (personId: string) => {
    setFilters({ kinds: null, person: personId, q: "" });
    setSearch("");
    setSelection(null);
    setMode("timeline");
  };

  if (!projectId) {
    return (
      <div className="hw-root">
        <div className="hw-empty">La historia es de un proyecto: abre este widget en el escritorio de un proyecto.</div>
      </div>
    );
  }

  return (
    <div className="hw-root" ref={rootRef} tabIndex={-1}>
      <div className="hw-toolbar">
        <div className="hw-tabs" role="group" aria-label="Vista de la historia">
          <button type="button" aria-pressed={mode === "timeline"} className={mode === "timeline" ? "on" : ""} onClick={() => setMode("timeline")}>
            Línea de tiempo
          </button>
          <button type="button" aria-pressed={mode === "relations"} className={mode === "relations" ? "on" : ""} onClick={showRelationsTab}>
            Relaciones
          </button>
        </div>
        {mode === "timeline" && (
          <div className="hw-searchrow">
            <label className="hw-search">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
              </svg>
              <span className="hw-sr">Buscar en la historia</span>
              <input
                type="search"
                value={search}
                placeholder="Buscar decisiones, reuniones, commits…"
                onChange={e => setSearch(e.target.value)}
              />
            </label>
            <FilterMenu filters={filters} setFilters={setFilters} people={people} />
          </div>
        )}
      </div>

      {mode === "timeline" && (
        <AttentionBand
          counts={data.summary?.attention ?? null}
          active={filters.attention ?? null}
          onPick={pickAttention}
          onMarkSeen={markSeen}
          onUndo={visit.undo}
        />
      )}

      {mode === "timeline" ? (
        <Timeline
          data={data}
          filters={filters}
          since={visit.since}
          selection={selection}
          openedId={opened?.id ?? null}
          thread={thread}
          reveal={reveal}
          onRevealed={() => setReveal(null)}
          onSelect={setSelection}
          onOpen={setOpened}
          onOpenRelations={openRelations}
          isHidden={actions.isHidden}
          statusOf={actions.statusOf}
        />
      ) : center && !searching ? (
        <RelationsView
          centerId={center} onOpen={recenter} onBack={back} onShowInTimeline={showInTimeline}
          onShowPerson={showPerson} onSearch={() => setSearching(true)} onOpenEntity={setOpened}
        />
      ) : (
        <EntitySearch projectId={projectId} onPick={pickFromSearch} onClose={center ? () => setSearching(false) : undefined} />
      )}
      {actions.toast && <ItemToast toast={actions.toast} dismiss={actions.dismiss} className="hw-toast" />}
      {opened && (
        <EntityOpener
          entity={opened}
          projectId={projectId}
          actions={actions}
          onThread={e => setSelection({ id: e.id, key: { ref: e.id }, title: e.title })}
          onOpenRelations={openRelations}
          onClose={() => {
            setOpened(null);
            // The row the modal was opened from may be gone (deleted, or the view changed): keep the focus in the widget.
            window.requestAnimationFrame(() => { if (document.activeElement === document.body) rootRef.current?.focus(); });
          }}
        />
      )}
    </div>
  );
}
