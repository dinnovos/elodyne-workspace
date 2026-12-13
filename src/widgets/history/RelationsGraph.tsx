// Relations mode as a 3D constellation: the entity you came to in the middle, what is around it
// as solids joined by lines, and the camera flying to whatever you pick. The scene itself is
// graph/scene.ts; this is the screen around it: the kinds you can switch off, the panel of the
// selected entity with what it connects to, and the keyboard.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchGraph, type Connection, type Entity, type Graph } from "./api";
import { kindColor, kindLabel } from "./format";
import { Detail } from "./Detail";
import { GraphSearch } from "./GraphSearch";
import { GraphTimeAxis } from "./GraphTimeAxis";
import { useAnnouncement } from "./useAnnouncement";
import { useGraphTour } from "./useGraphTour";
import { conversationOf } from "./graph/conversation";
import { relationLabel } from "./relationLabels";
import { useResume } from "../conversations/useResume";
import { useTheme } from "../../hooks/useTheme";
import { newNodes, tourOrder } from "./graph/explore";
import { layoutGraph, type Point3 } from "./graph/layout";
import {
  NO_FILTERS, connectionsOf, cycle, hopsFrom, indexGraph, kindCounts, needsAttention, sameGraph, toggleKind, visibleIds, visibleNeighbors,
  type GraphFilters,
} from "./graph/model";
import { readPaletteOf } from "./graph/palette";
import { GraphScene } from "./graph/scene";
import { GraphScene2D } from "./graph/scene2d";
import type { GraphMode } from "./graph/mode";
import type { GraphView } from "./graph/view";
import { timeSpan } from "./graph/time";

/** Waits for a pause in the changes before reading again. */
const REFRESH_MS = 800;
/** Hops around the centre that are read. */
const GRAPH_DEPTH = 2;
/** What "Solo 2 saltos" keeps: this many hops from the selected node. */
const NEAR_HOPS = 2;
const TITLE_CHARS = 34;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia?.(REDUCED_MOTION).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION);
    if (!query) return;
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** The neighbourhood of an entity, kept current: read again when the memory changes, once the changes pause. */
function useGraph(centerId: string): { graph: Graph | null; error: string | null } {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let sequence = 0;
    const load = () => {
      const mine = ++sequence;
      fetchGraph(centerId, GRAPH_DEPTH)
        .then(g => {
          if (!alive || mine !== sequence) return;
          // Reading the same thing again keeps the scene as it is.
          setGraph(previous => (previous && sameGraph(previous, g) ? previous : g));
          setError(null);
        })
        .catch(e => { if (alive && mine === sequence) setError(e instanceof Error ? e.message : String(e)); });
    };
    setError(null);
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
  }, [centerId]);
  return { graph, error };
}

interface Props {
  centerId: string;
  /** Makes an entity the centre: reads its own neighbourhood. */
  onOpen: (id: string) => void;
  /** Goes back to where the graph came from; without it (the first screen of a view) there is no such button. */
  onBack?: () => void;
  /** Lights the entity's thread in a timeline; without it there is no such button. */
  onShowInTimeline?: (entity: Entity) => void;
  onShowPerson?: (personId: string) => void;
  onSearch?: () => void;
  /** Opens the entity's modal. */
  onOpenEntity: (entity: Entity) => void;
  /** How it is drawn: flat or in 3D. */
  mode: GraphMode;
  /** Whether this screen can draw in 3D at all. */
  canUse3d: boolean;
  onModeChange: (mode: GraphMode) => void;
  /** The 3D graphics could not be started or were taken away: the caller draws it flat instead. */
  onUnavailable: () => void;
}

function shorten(text: string): string {
  return text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 1)}…` : text;
}

export function RelationsGraph({ centerId, onOpen, onBack, onShowInTimeline, onShowPerson, onSearch, onOpenEntity, mode, canUse3d, onModeChange, onUnavailable }: Props) {
  const { graph, error } = useGraph(centerId);
  const { theme } = useTheme();
  const reducedMotion = useReducedMotion();
  const resume = useResume();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const sceneRef = useRef<GraphView | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(centerId);
  const [trail, setTrail] = useState<string[]>([]);
  const [filters, setFilters] = useState<GraphFilters>(NO_FILTERS);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([centerId]));
  const [axisOpen, setAxisOpen] = useState(false);
  /** What is told to screen readers apart from the selection: what arrived, how a tour ended. */
  const [announcement, announce] = useAnnouncement();

  // What is drawn is the graph of the centre asked for: while a new one is read, the last scene stays as it was and nothing can be picked in it.
  const index = useMemo(() => (graph && graph.center === centerId ? indexGraph(graph) : null), [graph, centerId]);
  // The forces run once per graph, before anything is drawn; a graph read again starts from where its nodes were.
  // Flat and 3D keep their own places: one is not the other with a dimension dropped.
  const lastPositions = useRef<{ center: string; mode: GraphMode; positions: Map<string, Point3> } | null>(null);
  const positions = useMemo(() => {
    if (!graph) return null;
    const last = lastPositions.current;
    const before = last?.center === graph.center && last.mode === mode ? last.positions : undefined;
    const placed = layoutGraph(graph, before, mode === "2d" ? 2 : 3);
    lastPositions.current = { center: graph.center, mode, positions: placed };
    return placed;
  }, [graph, mode]);
  const visible = useMemo(() => (index ? visibleIds(index, filters, selectedId) : null), [index, filters, selectedId]);
  const selected = selectedId && index ? index.byId.get(selectedId) ?? null : null;

  // The latest of what the scene's callbacks need, without making a new scene for each change.
  const latest = useRef({ selectedId, visible, index, onOpenEntity, onUnavailable, reducedMotion });
  useLayoutEffect(() => { latest.current = { selectedId, visible, index, onOpenEntity, onUnavailable, reducedMotion }; });

  const choose = useCallback((id: string | null) => {
    const { selectedId: current, visible: shown, index: idx } = latest.current;
    if (id === null) { setSelectedId(null); return; }
    if (!idx?.byId.has(id)) return;
    // Picking something the filters hide shows it: the person is going there.
    if (shown && !shown.has(id)) setFilters(NO_FILTERS);
    if (current && current !== id) setTrail(t => [...t, current]);
    setVisited(v => (v.has(id) ? v : new Set(v).add(id)));
    setSelectedId(id);
  }, []);

  // A tour moves the selection without filling the way back: it is not a path the person walked.
  const visit = useCallback((id: string) => {
    if (!latest.current.index?.byId.has(id)) return;
    setVisited(v => (v.has(id) ? v : new Set(v).add(id)));
    setSelectedId(id);
  }, []);
  const tour = useGraphTour({ onVisit: visit, onEnd: () => { announce("Recorrido terminado."); viewRef.current?.focus({ preventScroll: true }); }, reducedMotion });

  const goBack = useCallback(() => {
    if (trail.length > 0) {
      setSelectedId(trail[trail.length - 1]);
      setTrail(t => t.slice(0, -1));
    } else if (latest.current.selectedId !== null) {
      setSelectedId(null);
      sceneRef.current?.fit();
    }
  }, [trail]);

  // The camera flies when the person picks something, not when the data is read again.
  const flownTo = useRef<string | null>(null);

  const stopTour = tour.stop;

  // A new centre starts over, and the camera flies to it once its graph is there.
  useEffect(() => {
    setSelectedId(centerId);
    setTrail([]);
    setVisited(new Set([centerId]));
    setAxisOpen(false);
    flownTo.current = null;
    stopTour();
  }, [centerId, stopTour]);

  // The person picked something else while a tour ran, or what it was visiting is gone: the tour is over.
  useEffect(() => {
    if (!tour.tour || selectedId === tour.current) return;
    const gone = tour.current !== null && index !== null && !index.byId.has(tour.current);
    stopTour();
    if (gone) announce("Recorrido detenido: el elemento ya no está.");
  }, [tour.tour, tour.current, selectedId, index, stopTour, announce]);

  // Its stops were chosen with the filters as they were: when they change, the tour no longer fits.
  useEffect(() => { stopTour(); }, [filters, stopTour]);

  // What was selected or on the way back may be gone after the graph is read again.
  useEffect(() => {
    if (!index) return;
    setTrail(t => {
      const kept = t.filter(id => index.byId.has(id));
      return kept.length === t.length ? t : kept;
    });
    setSelectedId(id => (id === null || index.byId.has(id) ? id : index.byId.has(centerId) ? centerId : null));
  }, [index, centerId]);

  // The scene lives as long as this screen.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let scene: GraphView;
    const callbacks = {
      onSelect: (id: string | null) => choose(id),
      onOpen: (id: string) => { const e = latest.current.index?.byId.get(id); if (e) latest.current.onOpenEntity(e); },
      onContextLost: () => latest.current.onUnavailable(),
    };
    const options = {
      edgeText: (edge: { relation: string; from: string }, selectedNode: string) =>
        relationLabel(edge.relation, edge.from === selectedNode ? "outgoing" : "incoming"),
      reducedMotion: latest.current.reducedMotion,
    };
    try {
      scene = mode === "2d" ? new GraphScene2D(host, callbacks, options) : new GraphScene(host, callbacks, options);
    } catch (e) {
      console.error("The relations graph could not start its graphics", e);
      latest.current.onUnavailable();
      return;
    }
    sceneRef.current = scene;
    // A scene that is new has not flown to anything yet.
    flownTo.current = null;
    return () => { scene.dispose(); sceneRef.current = null; };
  }, [choose, mode]);

  useEffect(() => { sceneRef.current?.setOptions({ reducedMotion }); }, [reducedMotion, mode]);

  // The 3D scene reads the colours of the theme it is in; a new theme is read again. The flat one follows the theme through CSS.
  useEffect(() => {
    if (hostRef.current) sceneRef.current?.setPalette?.(readPaletteOf(hostRef.current));
  }, [theme, mode]);

  // What arrives while the graph is open is shown with a ripple, and told.
  const lastIndex = useRef<typeof index>(null);
  useEffect(() => {
    if (!index || !positions) return;
    const fresh = newNodes(lastIndex.current, index);
    lastIndex.current = index;
    sceneRef.current?.setGraph(index, positions);
    if (fresh.length === 0) return;
    sceneRef.current?.pulse(fresh);
    const first = index.byId.get(fresh[0]);
    announce(fresh.length === 1 && first ? `Nuevo en el grafo: ${first.title}.` : `${fresh.length} elementos nuevos en el grafo.`);
  }, [index, positions, announce]);

  useEffect(() => {
    if (visible) sceneRef.current?.setVisible(visible);
  }, [index, visible, mode]);

  useEffect(() => {
    if (!index) return;
    if (selectedId !== null && !index.byId.has(selectedId)) return;
    const fly = flownTo.current !== selectedId;
    flownTo.current = selectedId;
    sceneRef.current?.setSelection(selectedId, fly);
  }, [index, selectedId, mode]);

  // Picking from the panel can remove the very button that had the focus (the list of what is
  // connected changes with the selection): the focus stays in the graph, so the keys keep working.
  const firstSelection = useRef(true);
  useEffect(() => {
    if (firstSelection.current) { firstSelection.current = false; return; }
    if (document.activeElement === document.body) viewRef.current?.focus({ preventScroll: true });
  }, [selectedId]);

  const connections = useMemo(() => (index && selectedId ? connectionsOf(index, selectedId) : []), [index, selectedId]);
  const asConnections: Connection[] = useMemo(() => connections.map(c => ({
    relation: c.edge.relation, direction: c.direction, confirmation: c.edge.confirmation, ref: c.other.id, other: c.other, commit: null,
  })), [connections]);
  const conversation = selected ? conversationOf(selected, asConnections) : null;
  const counts = useMemo(() => (index ? kindCounts(index) : []), [index]);
  const attentionCount = useMemo(() => (index ? index.graph.nodes.filter(needsAttention).length : 0), [index]);
  const exploredCount = index ? [...visited].filter(id => index.byId.has(id)).length : 0;
  const atEdge = useMemo(
    () => (index && selectedId ? hopsFrom(index, centerId).get(selectedId) === GRAPH_DEPTH : false),
    [index, selectedId, centerId],
  );
  const span = useMemo(() => (index ? timeSpan(index) : null), [index]);
  const axisShown = axisOpen && span !== null;
  // The dates may stop being a choice (what had them is gone): the range goes with them.
  useEffect(() => {
    if (index && !span) setFilters(f => (f.range ? { ...f, range: null } : f));
  }, [index, span]);
  // A range means something only on the scale it was chosen on: when the earliest or the latest date changes, it starts over.
  const spanMin = span?.min;
  const spanMax = span?.max;
  useEffect(() => {
    setFilters(f => (f.range ? { ...f, range: null } : f));
  }, [spanMin, spanMax]);
  const filtering = filters.hiddenKinds.size > 0 || filters.onlyAttention || filters.range !== null;
  const focusView = () => viewRef.current?.focus({ preventScroll: true });
  const pickFromSearch = (id: string) => {
    // Picking what is already selected still flies to it: that is what was asked for.
    if (id === selectedId) sceneRef.current?.setSelection(id, true);
    else choose(id);
  };
  const toggleAxis = () => {
    if (axisOpen) setFilters(f => (f.range ? { ...f, range: null } : f));
    setAxisOpen(open => !open);
  };
  const startTour = () => {
    if (!index || !visible) return;
    tour.start(tourOrder(index, centerId, visible));
    // The button that was pressed goes away: the keys (←/→, Esc) must keep working.
    focusView();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea")) return;
    const onButton = target.closest("button, a") !== null;
    if (event.key === "Escape") { event.preventDefault(); if (tour.tour) tour.stop(); else goBack(); return; }
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); searchRef.current?.focus(); return; }
    if (tour.tour && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      tour.step(event.key === "ArrowRight" ? 1 : -1);
      return;
    }
    if (event.key.toLowerCase() === "f" && !event.ctrlKey && !event.metaKey) { sceneRef.current?.fit(); return; }
    if (event.key === "Enter" && selected && !onButton) { event.preventDefault(); onOpenEntity(selected); return; }
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && index && visible && selectedId) {
      event.preventDefault();
      const ring = visibleNeighbors(index, selectedId, visible);
      const next = cycle(ring, trail[trail.length - 1] ?? null, event.key === "ArrowRight" ? 1 : -1);
      if (next) choose(next);
    }
  };

  const onLegend = (kind: string, solo: boolean) => {
    const kinds = counts.map(c => c.kind);
    setFilters(f => ({ ...f, hiddenKinds: toggleKind(f.hiddenKinds, kind, kinds, solo) }));
  };

  const loading = index === null;
  const centerEntity = index?.byId.get(centerId) ?? null;
  const helpId = useId();

  return (
    <div className="hw-graph" role="region" aria-label="Grafo de relaciones" onKeyDown={onKeyDown}>
      <div className="hw-crumbs">
        {onBack && <button type="button" className="hw-ghost hw-bordered" onClick={onBack}>← Atrás</button>}
        <span className="hw-crumb current">{centerEntity?.title ?? "…"}</span>
        {onSearch && <button type="button" className="hw-ghost hw-bordered" onClick={onSearch}>Buscar otra cosa</button>}
        {onShowInTimeline && centerEntity?.occurred_at && (
          <button type="button" className="hw-link-button" onClick={() => onShowInTimeline(centerEntity)}>Ver su hilo en la línea de tiempo</button>
        )}
      </div>

      {error && <div className="hw-note hw-error">No pude leer sus relaciones: {error}</div>}
      {graph?.truncated && <div className="hw-note">Tiene muchas conexiones: se muestran las primeras {graph.nodes.length}.</div>}

      <div className="hw-graph-stage">
        <div className="hw-graph-view" ref={viewRef} tabIndex={0} role="group" aria-label={`Escena ${mode === "3d" ? "3D" : "2D"} de relaciones`} aria-describedby={helpId}>
          <div className="hw-graph-canvas" ref={hostRef} aria-hidden="true" />
          <p id={helpId} className="hw-sr">
            Flechas izquierda y derecha pasan entre lo conectado, Enter abre el elemento, Escape vuelve, F muestra todo el grafo, barra inclinada busca en el grafo.
          </p>
          <div className="hw-sr" role="status" aria-live="polite">
            {selected ? `${kindLabel(selected.kind, selected.subtype)}: ${selected.title}. ${connections.length === 1 ? "1 conexión" : `${connections.length} conexiones`}.` : ""}
          </div>

          <div className="hw-sr" role="status" aria-live="polite">{announcement}</div>

          {loading && !error && <div className="hw-graph-loading">Cargando…</div>}

          {index && (
            <>
              <div className="hw-g-legend" role="group" aria-label="Tipos">
                {counts.map(({ kind, count }) => (
                  <button
                    key={kind}
                    type="button"
                    className={`hw-g-flt${filters.hiddenKinds.has(kind) ? "" : " on"}`}
                    style={{ "--k": kindColor(kind) } as React.CSSProperties}
                    aria-pressed={!filters.hiddenKinds.has(kind)}
                    title="Clic: mostrar u ocultar · Mayús+clic: solo este"
                    onClick={e => onLegend(kind, e.shiftKey)}
                  >
                    <i aria-hidden="true" /><span>{kindLabel(kind)}</span><em>{count}</em>
                  </button>
                ))}
                {attentionCount > 0 && (
                  <button
                    type="button"
                    className={`hw-g-flt attention${filters.onlyAttention ? " on" : ""}`}
                    aria-pressed={filters.onlyAttention}
                    onClick={() => setFilters(f => ({ ...f, onlyAttention: !f.onlyAttention }))}
                  >
                    <i aria-hidden="true" /><span>Solo por revisar</span><em>{attentionCount}</em>
                  </button>
                )}
                {filtering && (
                  <button type="button" className="hw-g-flt reset" onClick={() => setFilters(f => ({ ...NO_FILTERS, maxHops: f.maxHops }))}>
                    Mostrar todo
                  </button>
                )}
              </div>

              <div className="hw-g-dock">
                {axisShown && span && (
                  <GraphTimeAxis index={index} span={span} range={filters.range} onChange={range => setFilters(f => ({ ...f, range }))} />
                )}
                <div className="hw-g-bar">
                  <span className="hw-g-count">
                    Explorado <b>{exploredCount}</b> de <b>{index.graph.nodes.length}</b>
                    {attentionCount > 0 && <> · por revisar <b className="attention">{attentionCount}</b></>}
                  </span>
                  <GraphSearch index={index} inputRef={searchRef} onPick={pickFromSearch} onLeave={focusView} />
                  <div className="hw-g-mode" role="group" aria-label="Vista">
                    <button type="button" aria-pressed={mode === "2d"} className={mode === "2d" ? "on" : ""} onClick={() => onModeChange("2d")}>2D</button>
                    <button
                      type="button"
                      aria-pressed={mode === "3d"}
                      className={mode === "3d" ? "on" : ""}
                      disabled={!canUse3d}
                      title={canUse3d ? undefined : "Este equipo no puede dibujar en 3D"}
                      onClick={() => onModeChange("3d")}
                    >
                      3D
                    </button>
                  </div>
                  <button type="button" onClick={() => sceneRef.current?.fit()}>Ver todo (F)</button>
                  <button
                    type="button"
                    aria-pressed={filters.maxHops !== null}
                    className={filters.maxHops !== null ? "on" : ""}
                    onClick={() => setFilters(f => ({ ...f, maxHops: f.maxHops === null ? NEAR_HOPS : null }))}
                  >
                    Solo {NEAR_HOPS} saltos
                  </button>
                  {span && (
                    <button type="button" aria-pressed={axisOpen} className={axisOpen ? "on" : ""} onClick={toggleAxis}>Fechas</button>
                  )}
                  {tour.tour ? (
                    <div className="hw-g-tour" role="group" aria-label="Recorrido">
                      <span className="hw-g-count">Recorrido <b>{tour.tour.at + 1}</b> de <b>{tour.tour.order.length}</b></span>
                      <button type="button" onClick={() => tour.step(-1)} disabled={tour.tour.at === 0}>Anterior</button>
                      <button type="button" aria-pressed={tour.tour.playing} onClick={tour.togglePlay}>{tour.tour.playing ? "Pausar" : "Seguir"}</button>
                      <button type="button" onClick={() => tour.step(1)}>{tour.tour.at === tour.tour.order.length - 1 ? "Terminar" : "Siguiente"}</button>
                      <button type="button" onClick={() => { tour.stop(); focusView(); }}>Detener (Esc)</button>
                    </div>
                  ) : (
                    <button type="button" onClick={startTour} disabled={(visible?.size ?? 0) < 2}>Recorrer</button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {selected && (
          <aside className="hw-g-panel" aria-label="Elemento seleccionado">
            <div className="hw-g-kind">
              <span style={{ color: kindColor(selected.kind) }}>{kindLabel(selected.kind, selected.subtype)}</span>
              {needsAttention(selected) && <span className="attention"> · {selected.confirmation === "suggested" ? "por revisar" : "abierta"}</span>}
            </div>
            <h3>{selected.title}</h3>
            <p>{selected.summary || "Sin resumen."}</p>
            <div className="hw-g-actions">
              <button type="button" className="primary" onClick={() => onOpenEntity(selected)}>Abrir</button>
              {selected.id !== centerId && <button type="button" onClick={() => onOpen(selected.id)}>Centrar aquí</button>}
              <button type="button" onClick={goBack}>{trail.length > 0 ? "Anterior (Esc)" : "Quitar selección (Esc)"}</button>
              {conversation && (
                <button type="button" onClick={() => resume(conversation.session, false)}>
                  {conversation.itself ? "Retomar esta conversación" : "Abrir la conversación"}
                </button>
              )}
            </div>
            <div className="hw-g-section">Conectado con · {connections.length}</div>
            {connections.length === 0 && <div className="hw-muted hw-italic">Nada más conectado en este recorte.</div>}
            <div className="hw-g-chips">
              {connections.map(c => (
                <button key={c.edge.id} type="button" className="hw-g-chip" style={{ "--k": kindColor(c.other.kind) } as React.CSSProperties} onClick={() => choose(c.other.id)}>
                  <i aria-hidden="true" />
                  <span>{shorten(c.other.title)}</span>
                  <em>· {relationLabel(c.edge.relation, c.direction)}</em>
                </button>
              ))}
            </div>
            {atEdge && <div className="hw-note">Puede haber más conexiones más allá: «Centrar aquí» las muestra.</div>}
            <Detail id={selected.id} onShowPerson={onShowPerson} />
          </aside>
        )}
      </div>
    </div>
  );
}
