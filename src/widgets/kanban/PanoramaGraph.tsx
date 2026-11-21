// Node view of the Panorama: how goals, modules, decisions and people connect, narrowed by
// goal, module or person so it stays readable. Read-only; a click opens the item where it is
// edited. Built from data Elodyne already has, not from the whole knowledge graph, which
// would drag in tasks and other projects.
// Design: docs/design/phase-2-living-project-map.md §4.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { NodeObject, LinkObject } from "react-force-graph-2d";
import { apiGet } from "../../lib/api/client";
import type { KanbanProject } from "../../lib/types/project";
import { personHue, personInitials } from "../../lib/types/structure";
import { listNodes } from "../knowledge/api";
import { NODE_TYPE_COLORS } from "../knowledge/types";
import type { NodeType } from "../knowledge/types";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { PersonPicker } from "../_shared/structure/StructureBits";
import { openInKnowledge } from "../_shared/structure/openInKnowledge";
import { STRUCTURAL_NODE_TYPES } from "./StructureSections";
import {
  buildMap, filterMap,
  type MapGoal, type MapKind, type MapNode, type MapNote,
} from "./panoramaGraphModel";
import type { PanoramaTarget } from "./PanoramaTab";

const MAX_NODES = 500;
/** Names longer than this are cut on the canvas (the full text is in the tooltip-less label). */
const MAX_LABEL = 28;

const GOAL_COLORS: Record<string, string> = {
  todo: "#8b93a1", in_progress: "#4da3ff", done: "#4ec9b0", blocked: "#f07178", dropped: "#5c6370",
};
const MODULE_COLOR = "#b48ef0";

const KIND_LABELS: Record<MapKind, string> = {
  goal: "Objetivo", module: "Módulo", note: "Decisión / nota", person: "Persona",
};

interface FGNode extends NodeObject {
  id:    string;
  map:   MapNode;
  color: string;
}
interface FGLink extends LinkObject {
  id: string;
}

interface GraphColors {
  bg:   string;
  high: string;
  low:  string;
  link: string;
}

/**
 * Canvas colors read from the page's own CSS variables, so the labels follow whatever theme
 * is actually applied (a theme list can disagree with the page and leave dark text on dark).
 */
function useGraphColors(): GraphColors {
  const read = (): GraphColors => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    return {
      bg:   v("--bg-void", "#131313"),
      high: v("--text-primary", "#e8e8f0"),
      low:  v("--text-muted", "#9aa0ad"),
      link: "rgba(128,128,140,0.38)",
    };
  };
  const [colors, setColors] = useState<GraphColors>(read);
  useEffect(() => {
    const refresh = () => requestAnimationFrame(() => setColors(read()));
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    return () => observer.disconnect();
  }, []);
  return colors;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function nodeColor(n: MapNode): string {
  if (n.kind === "goal") return GOAL_COLORS[n.status ?? "todo"] ?? GOAL_COLORS.todo;
  if (n.kind === "module") return MODULE_COLOR;
  if (n.kind === "person") return `hsl(${personHue(n.id)} 60% 62%)`;
  return NODE_TYPE_COLORS[n.nodeType as NodeType] ?? "#e0a96d";
}

function short(text: string): string {
  return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;
}

export function PanoramaGraph({ project, structure, onOpenTab }: {
  project:   KanbanProject;
  structure: ProjectStructure;
  onOpenTab: (tab: PanoramaTarget) => void;
}) {
  const colors = useGraphColors();
  const containerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const graphRef = useRef<any>(null);
  const [dims, setDims] = useState({ w: 600, h: 400 });

  const [goals, setGoals] = useState<MapGoal[]>([]);
  const [notes, setNotes] = useState<MapNote[]>([]);
  const [contributes, setContributes] = useState<{ from_id: string; to_id: string; relation_type: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState<string | null>(null);
  const [personId, setPersonId] = useState("");
  const [moduleId, setModuleId] = useState("");
  const [goalId, setGoalId]     = useState("");

  const load = useCallback(async () => {
    try {
      const [g, n, graph] = await Promise.all([
        apiGet<MapGoal[]>(`/api/v1/projects/${encodeURIComponent(project.id)}/goals`),
        listNodes({ project_id: project.id, limit: MAX_NODES }),
        // Only its links are used: which notes and tasks contribute to which goal.
        apiGet<{ edges: { from_id: string; to_id: string; relation_type: string }[] }>(
          `/api/v1/knowledge/graph?project_id=${encodeURIComponent(project.id)}`),
      ]);
      setGoals(g);
      setNotes(n.filter(x => !STRUCTURAL_NODE_TYPES.has(x.node_type)));
      setContributes(graph.edges.filter(e => e.relation_type === "contributes_to"));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (["goals", "knowledge", "people", "modules", "*"].includes(resource)) void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const r = entry.contentRect;
      setDims({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    setDims({ w: Math.floor(el.clientWidth) || 600, h: Math.floor(el.clientHeight) || 400 });
    return () => ro.disconnect();
  }, []);

  const fullMap = useMemo(() => buildMap({
    goals, notes,
    modules: structure.modules,
    moduleLinks: structure.relations,
    maintainers: structure.maintainers,
    contributes,
    people: structure.people,
  }), [goals, notes, structure.modules, structure.relations, structure.maintainers, structure.people, contributes]);

  const goalParent = useMemo(() => new Map(goals.map(g => [g.id, g.parent_id])), [goals]);
  // ForceGraph restarts its simulation whenever this reference changes: keep it stable.
  const fgData = useMemo(() => {
    const map = filterMap(fullMap, { personId, moduleId, goalId }, goalParent);
    return {
      nodes: map.nodes.map<FGNode>(n => ({ id: n.id, map: n, color: nodeColor(n) })),
      links: map.edges.map<FGLink>(e => ({ id: e.id, source: e.source, target: e.target })),
    };
  }, [fullMap, personId, moduleId, goalId, goalParent]);

  // More room between nodes so the labels of a busy centre don't pile up.
  useEffect(() => {
    const g = graphRef.current;
    g?.d3Force?.("charge")?.strength(-220);
    g?.d3Force?.("link")?.distance(70);
    g?.d3ReheatSimulation?.();
  }, [fgData]);

  const colorsRef = useRef(colors);
  colorsRef.current = colors;

  const paintNode = useCallback((node: NodeObject, ctx: CanvasRenderingContext2D, scale: number) => {
    const n = node as FGNode;
    const { kind, isPhase, label } = n.map;
    const x = n.x ?? 0;
    const y = n.y ?? 0;
    const c = colorsRef.current;
    ctx.fillStyle = n.color;
    let radius = 5;
    if (kind === "module") {
      radius = 6;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    } else {
      radius = kind === "goal" ? (isPhase ? 9 : 6.5) : kind === "person" ? 7.5 : 4.5;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    // People carry their initials, so they never read as goals.
    if (kind === "person") {
      // In graph units, like the circle: the initials scale with it.
      ctx.font = "600 7px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#101018";
      ctx.fillText(personInitials(label), x, y + 0.5);
    }
    // Notes are many and small: label them only once zoomed in.
    if (kind === "note" && scale < 1.1) return;
    ctx.font = `${(kind === "goal" && isPhase ? 11 : 10) / scale}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = kind === "note" ? c.low : c.high;
    ctx.fillText(short(label), x, y + radius + 2 / scale);
  }, []);

  const handleClick = useCallback((node: NodeObject) => {
    const { kind, id } = (node as FGNode).map;
    if (kind === "note") openInKnowledge(id);
    else if (kind === "goal" || kind === "module") onOpenTab("estructura");
  }, [onOpenTab]);

  const kindsPresent = useMemo(() => [...new Set(fgData.nodes.map(n => n.map.kind))], [fgData]);
  const isEmpty = !loading && fullMap.nodes.length === 0;

  return (
    <div className="pg-root">
      <div className="pt-toolbar">
        <PersonPicker className="ps-select pt-select" people={structure.people} value={personId} onChange={setPersonId} emptyLabel="Todas las personas" />
        {structure.modules.length > 0 && (
          <select className="ps-select pt-select" aria-label="Módulo" value={moduleId} onChange={e => setModuleId(e.target.value)}>
            <option value="">Todos los módulos</option>
            {structure.modules.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        )}
        {goals.length > 0 && (
          <select className="ps-select pt-select" aria-label="Objetivo" value={goalId} onChange={e => setGoalId(e.target.value)}>
            <option value="">Todos los objetivos</option>
            {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select>
        )}
        <span className="pg-stats">{fgData.nodes.length} nodos · {fgData.links.length} enlaces</span>
      </div>

      <div className="pg-legend">
        {kindsPresent.map(k => (
          <span key={k} className="pg-legend-item">
            <span className={`pg-dot pg-dot--${k}`} />{KIND_LABELS[k]}
          </span>
        ))}
        <span className="pn-muted">Clic en un objetivo o módulo abre Estructura; en una decisión, Knowledge.</span>
      </div>

      {error && <div className="ps-error" role="alert">{error}</div>}

      <div className="pg-area" ref={containerRef}>
        {loading && <div className="pg-overlay">Cargando…</div>}
        {isEmpty && (
          <div className="pg-overlay">
            Aún no hay objetivos, módulos ni decisiones que conectar. Pídele a Claude que arme los
            objetivos del proyecto y registre las decisiones.
          </div>
        )}
        {!loading && fullMap.nodes.length > 0 && fgData.nodes.length === 0 && (
          <div className="pg-overlay">Nada coincide con estos filtros.</div>
        )}
        {!loading && fgData.nodes.length > 0 && (
          <ForceGraph2D
            ref={graphRef}
            width={dims.w}
            height={dims.h}
            graphData={fgData}
            backgroundColor={colors.bg}
            nodeLabel=""
            linkColor={() => colors.link}
            linkWidth={1.2}
            nodeCanvasObject={paintNode}
            nodeCanvasObjectMode={() => "replace"}
            onNodeClick={handleClick}
            onEngineStop={() => graphRef.current?.zoomToFit?.(300, 40)}
            enablePanInteraction={false}
            enableZoomInteraction
            cooldownTicks={160}
            autoPauseRedraw
            d3AlphaDecay={0.03}
            d3VelocityDecay={0.4}
            minZoom={0.3}
            maxZoom={5}
          />
        )}
      </div>
    </div>
  );
}
