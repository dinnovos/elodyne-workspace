import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { NodeObject, LinkObject } from "react-force-graph-2d";
import { useProjectKnowledge } from "./useProjectKnowledge";
import { createNode, updateNode } from "../knowledge/api";
import type { KnowledgeNode, NodeType, GraphData } from "../knowledge/types";
import { NODE_TYPE_COLORS, NODE_TYPE_LABELS } from "../knowledge/types";
import { NodeTypeIcon } from "../knowledge/NodeTypeIcon";
import { drawNodeTile } from "../knowledge/canvasIcons";
import { subscribeTheme, getTheme, THEMES } from "../../hooks/themeStore";
import "./ProjectGraphTab.css";

// ---------------------------------------------------------------------------
// Theme-aware canvas colors
// ---------------------------------------------------------------------------

interface CanvasColors {
  bg:        string;
  isDark:    boolean;
  textHigh:  string;
  textLow:   string;
  linkColor: string;
  pillBg:    string;
}

function readCanvasColors(): CanvasColors {
  const theme  = getTheme();
  const meta   = THEMES.find(t => t.id === theme);
  const isDark = meta?.dark ?? true;
  const bgVoid = getComputedStyle(document.documentElement)
    .getPropertyValue("--bg-void").trim();
  return {
    bg:        bgVoid || (isDark ? "#131313" : "#edede9"),
    isDark,
    textHigh:  isDark ? "rgba(235,235,245,0.96)" : "rgba(22,20,40,0.92)",
    textLow:   isDark ? "rgba(210,210,230,0.78)" : "rgba(70,65,90,0.82)",
    linkColor: isDark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.13)",
    pillBg:    isDark ? "rgba(8,8,16,0.84)"      : "rgba(255,255,255,0.92)",
  };
}

function useCanvasColors(): CanvasColors {
  const [colors, setColors] = useState<CanvasColors>(readCanvasColors);
  useEffect(() => {
    return subscribeTheme(() => {
      // Theme class is applied before listeners fire; schedule after paint.
      requestAnimationFrame(() => setColors(readCanvasColors()));
    });
  }, []);
  return colors;
}

// ---------------------------------------------------------------------------
// Force-graph shapes
// ---------------------------------------------------------------------------

interface FGNode extends NodeObject {
  id: string;
  label: string;
  nodeType: NodeType;
  color: string;
  radius: number;
  isSeed: boolean; // directly tagged with project_id
}
interface FGLink extends LinkObject {
  id: string;
  relation: string;
}

function buildFGData(data: GraphData, seedIds: Set<string>) {
  const conns: Record<string, number> = {};
  for (const e of data.edges) {
    conns[e.from_id] = (conns[e.from_id] ?? 0) + 1;
    conns[e.to_id]   = (conns[e.to_id]   ?? 0) + 1;
  }
  return {
    nodes: data.nodes.map(n => ({
      id:       n.id,
      label:    n.title,
      nodeType: n.node_type as NodeType,
      color:    NODE_TYPE_COLORS[n.node_type as NodeType] ?? "#888",
      radius:   seedIds.has(n.id) ? 7 + Math.min(conns[n.id] ?? 0, 8) * 1.0
                                  : 4 + Math.min(conns[n.id] ?? 0, 8) * 0.8,
      isSeed:   seedIds.has(n.id),
    })) as FGNode[],
    links: data.edges.map(e => ({
      id:       e.id,
      source:   e.from_id,
      target:   e.to_id,
      relation: e.relation_type,
    })) as FGLink[],
  };
}

// ---------------------------------------------------------------------------
// Node type badge
// ---------------------------------------------------------------------------

function TypeBadge({ type }: { type: string }) {
  const color = NODE_TYPE_COLORS[type as NodeType] ?? "#888";
  return (
    <span
      className="pgt-badge"
      style={{ background: color + "20", color, borderColor: color + "50" }}
    >
      <NodeTypeIcon type={type as NodeType} size={10} color={color} />
      {NODE_TYPE_LABELS[type as NodeType] ?? type}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Detail panel
// ---------------------------------------------------------------------------

function NodeDetail({
  node,
  projectId,
  onClose,
  onSave,
  onLinkToggled,
}: {
  node: KnowledgeNode;
  projectId: string;
  onClose: () => void;
  onSave: (id: string, title: string, content: string) => Promise<void>;
  onLinkToggled: () => void;
}) {
  const [title,   setTitle]   = useState(node.title);
  const [content, setContent] = useState(node.content);
  const [dirty,   setDirty]   = useState(false);
  const [saving,  setSaving]  = useState(false);
  const [linking, setLinking] = useState(false);

  const isLinked = node.project_id === projectId;

  useEffect(() => {
    setTitle(node.title);
    setContent(node.content);
    setDirty(false);
  }, [node.id, node.title, node.content]);

  async function handleSave() {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await onSave(node.id, title, content);
      setDirty(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleLinkToggle() {
    if (linking) return;
    setLinking(true);
    try {
      await updateNode(node.id, { project_id: isLinked ? undefined : projectId });
      onLinkToggled();
    } finally {
      setLinking(false);
    }
  }

  const color = NODE_TYPE_COLORS[node.node_type as NodeType] ?? "#888";

  return (
    <div className="pgt-detail" style={{ "--node-color": color } as React.CSSProperties}>
      <div className="pgt-detail-glow" />

      <div className="pgt-detail-header">
        <TypeBadge type={node.node_type} />
        <div className="pgt-detail-header-actions">
          <button
            className={`pgt-link-btn${isLinked ? " pgt-link-btn--linked" : ""}`}
            onClick={() => void handleLinkToggle()}
            disabled={linking}
            title={isLinked ? "Quitar del proyecto" : "Vincular al proyecto"}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
            </svg>
            {linking ? "…" : isLinked ? "Vinculado" : "Vincular"}
          </button>
          <button className="pgt-detail-close" onClick={onClose} title="Cerrar">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>
        </div>
      </div>

      <input
        className="pgt-detail-title"
        value={title}
        onChange={e => { setTitle(e.target.value); setDirty(true); }}
        onBlur={() => { if (dirty) void handleSave(); }}
        placeholder="Sin título"
      />

      {node.tags.length > 0 && (
        <div className="pgt-detail-tags">
          {node.tags.map(t => <span key={t} className="pgt-tag">#{t}</span>)}
        </div>
      )}

      <textarea
        className="pgt-detail-content"
        value={content}
        onChange={e => { setContent(e.target.value); setDirty(true); }}
        onBlur={() => { if (dirty) void handleSave(); }}
        placeholder="Escribe aquí el contenido del nodo…"
      />

      <div className="pgt-detail-footer">
        <span className="pgt-detail-meta">
          {node.created_by_name ?? node.created_by} · {new Date(node.created_at).toLocaleDateString("es")}
        </span>
        {dirty && (
          <button className="pgt-detail-save" onClick={() => void handleSave()} disabled={saving}>
            {saving ? "Guardando…" : "Guardar"}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Quick-create
// ---------------------------------------------------------------------------

function QuickCreate({
  projectId,
  onCreated,
}: {
  projectId: string;
  onCreated: (node: KnowledgeNode) => void;
}) {
  const [open,   setOpen]   = useState(false);
  const [title,  setTitle]  = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  async function handleCreate() {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const node = await createNode({ title: title.trim(), node_type: "atomic", project_id: projectId });
      onCreated(node);
      setTitle("");
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button className="pgt-create-btn" onClick={() => setOpen(true)}>
        <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
          <path d="M5.5 1v9M1 5.5h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
        </svg>
        Nuevo nodo
      </button>
    );
  }

  return (
    <div className="pgt-create-form">
      <input
        ref={inputRef}
        className="pgt-create-input"
        placeholder="Título del nodo…"
        value={title}
        onChange={e => setTitle(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter") void handleCreate();
          if (e.key === "Escape") setOpen(false);
        }}
      />
      <button className="pgt-create-confirm" onClick={() => void handleCreate()} disabled={!title.trim() || saving}>
        {saving ? "…" : "Crear"}
      </button>
      <button className="pgt-create-cancel" onClick={() => setOpen(false)}>✕</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Legend
// ---------------------------------------------------------------------------

function Legend({ types }: { types: NodeType[] }) {
  if (types.length === 0) return null;
  return (
    <div className="pgt-legend">
      {types.map(t => (
        <span key={t} className="pgt-legend-item" style={{ color: NODE_TYPE_COLORS[t] }}>
          <NodeTypeIcon type={t} size={11} color={NODE_TYPE_COLORS[t]} />
          {NODE_TYPE_LABELS[t]}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProjectGraphTab
// ---------------------------------------------------------------------------

interface Props {
  projectId: string;
}

export function ProjectGraphTab({ projectId }: Props) {
  const { projectNode, graph, loading, addNode, refreshGraph } = useProjectKnowledge(projectId);
  const colors = useCanvasColors();

  const containerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const graphRef     = useRef<any>(null);
  const [dims, setDims] = useState({ w: 600, h: 400 });
  const [selectedNode, setSelectedNode] = useState<KnowledgeNode | null>(null);
  const [search, setSearch] = useState("");

  // The central project node is the seed; everything else is context.
  const seedIds = useMemo(
    () => projectNode ? new Set([projectNode.id]) : new Set<string>(),
    [projectNode],
  );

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

  // Memoize graph data — ForceGraph2D restarts simulation whenever this reference changes
  const fgData = useMemo(
    () => graph ? buildFGData(graph, seedIds) : { nodes: [], links: [] },
    [graph, seedIds],
  );
  const presentTypes = useMemo(
    () => [...new Set(fgData.nodes.map(n => n.nodeType))],
    [fgData],
  );

  const handleNodeClick = useCallback((node: NodeObject) => {
    const n = node as FGNode;
    const found = graph?.nodes.find(x => x.id === n.id);
    if (found) {
      setSelectedNode(found);
    } else {
      setSelectedNode({
        id: n.id, title: n.label, node_type: n.nodeType, content: "",
        status: "active", tags: [], aliases: [], properties: {},
        project_id: projectId, created_by: "user", created_at: "", updated_at: "",
      } as KnowledgeNode);
    }
  }, [graph, projectId]);

  const handleSaveNode = useCallback(async (id: string, title: string, content: string) => {
    await updateNode(id, { title, content });
  }, []);

  function handleNodeCreated(_node: KnowledgeNode) {
    refreshGraph();
  }

  const matchingIds = useMemo(
    () => search.trim()
      ? new Set(fgData.nodes.filter(n => n.label.toLowerCase().includes(search.toLowerCase())).map(n => n.id))
      : null,
    [search, fgData.nodes],
  );

  // Use refs so nodeCanvasObject never needs to be recreated (avoids graph re-init on every click)
  const selectedNodeRef = useRef(selectedNode);
  const matchingIdsRef  = useRef(matchingIds);
  const colorsRef       = useRef(colors);
  selectedNodeRef.current = selectedNode;
  matchingIdsRef.current  = matchingIds;
  colorsRef.current       = colors;

  // Redraw canvas when selection/search/theme changes, without restarting the simulation
  useEffect(() => {
    graphRef.current?.refresh?.();
  }, [selectedNode, matchingIds, colors]);

  // Auto zoom-to-fit when the node count changes (new node created or graph reloaded)
  const prevNodeCountRef = useRef(fgData.nodes.length);
  useEffect(() => {
    if (fgData.nodes.length === 0) return;
    const changed = fgData.nodes.length !== prevNodeCountRef.current;
    prevNodeCountRef.current = fgData.nodes.length;
    if (changed) {
      setTimeout(() => graphRef.current?.zoomToFit?.(400, 40), 350);
    }
  }, [fgData.nodes.length]);

  const nodeCanvasObject = useCallback((node: NodeObject, ctx: CanvasRenderingContext2D, scale: number) => {
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) return;
    const n = node as FGNode;
    const r = n.radius;
    const dimmed     = !!(matchingIdsRef.current && !matchingIdsRef.current.has(n.id));
    const isSelected = selectedNodeRef.current?.id === n.id;

    // Seed-node ambient glow
    if (n.isSeed && !dimmed) {
      const grad = ctx.createRadialGradient(node.x!, node.y!, r * 0.5, node.x!, node.y!, r * 2.5);
      grad.addColorStop(0, n.color + "28");
      grad.addColorStop(1, n.color + "00");
      ctx.beginPath();
      ctx.arc(node.x!, node.y!, r * 2.5, 0, 2 * Math.PI);
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Circle with colored background + Lucide icon
    drawNodeTile(ctx, n.nodeType, node.x!, node.y!, r, () => { /* repaint on load */ }, isSelected, dimmed);

    // Label below node with pill background
    if (scale >= 0.6 && !dimmed) {
      const fontSize = Math.min(12, Math.max(9, 11 / scale));
      const weight   = n.isSeed ? "600" : "500";
      ctx.font        = `${weight} ${fontSize}px "Inter", system-ui, sans-serif`;
      ctx.textAlign   = "center";
      ctx.textBaseline = "middle";

      const label = n.label.length > 22 ? n.label.slice(0, 22) + "…" : n.label;
      const tw    = ctx.measureText(label).width;
      const padX  = 6 / scale;
      const padY  = 3 / scale;
      const pillW = tw + padX * 2;
      const pillH = fontSize + padY * 2;
      const pillR = pillH / 2;
      const lx    = node.x!;
      const ly    = node.y! + r + 5 / scale + pillH / 2;
      const px    = lx - pillW / 2;
      const py    = ly - pillH / 2;

      // Pill background
      ctx.fillStyle = colorsRef.current.pillBg;
      ctx.beginPath();
      ctx.moveTo(px + pillR, py);
      ctx.arcTo(px + pillW, py,         px + pillW, py + pillH, pillR);
      ctx.arcTo(px + pillW, py + pillH, px,         py + pillH, pillR);
      ctx.arcTo(px,         py + pillH, px,         py,         pillR);
      ctx.arcTo(px,         py,         px + pillW, py,         pillR);
      ctx.closePath();
      ctx.fill();

      // Text
      ctx.fillStyle = n.isSeed ? colorsRef.current.textHigh : colorsRef.current.textLow;
      ctx.fillText(label, lx, ly);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const nodeVal = useCallback((node: NodeObject) => (node as FGNode).radius, []);

  const isEmpty  = !loading && (!projectNode || fgData.nodes.length === 0);
  const noKgNode = !loading && !projectNode;

  return (
    <div className="pgt-root">
      {/* Toolbar */}
      <div className="pgt-toolbar">
        <div className="pgt-search-wrap">
          <svg className="pgt-search-icon" width="12" height="12" viewBox="0 0 12 12" fill="none">
            <circle cx="5" cy="5" r="3.5" stroke="currentColor" strokeWidth="1.2"/>
            <path d="M8 8l2.5 2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
          </svg>
          <input
            className="pgt-search"
            placeholder="Filtrar nodos…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && (
            <button className="pgt-search-clear" onClick={() => setSearch("")}>✕</button>
          )}
        </div>

        <Legend types={presentTypes} />

        <span className="pgt-stats">
          {fgData.nodes.length} nodos · {fgData.links.length} enlaces
        </span>

        <QuickCreate projectId={projectId} onCreated={handleNodeCreated} />
      </div>

      {/* Body: graph + detail panel */}
      <div className="pgt-body">
        <div className="pgt-graph-area" ref={containerRef}>
          {loading && (
            <div className="pgt-overlay">
              <div className="pgt-spinner" />
              <span>Cargando grafo…</span>
            </div>
          )}
          {isEmpty && (
            <div className="pgt-overlay pgt-overlay--empty">
              <div className="pgt-empty-icon">
                <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
                  <circle cx="18" cy="18" r="17" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.3"/>
                  <circle cx="18" cy="18" r="4" fill="currentColor" fillOpacity="0.3"/>
                  <circle cx="9" cy="12" r="2.5" fill="currentColor" fillOpacity="0.2"/>
                  <circle cx="27" cy="12" r="2.5" fill="currentColor" fillOpacity="0.2"/>
                  <circle cx="9" cy="24" r="2.5" fill="currentColor" fillOpacity="0.2"/>
                  <circle cx="27" cy="24" r="2.5" fill="currentColor" fillOpacity="0.2"/>
                  <path d="M18 18L9 12M18 18L27 12M18 18L9 24M18 18L27 24" stroke="currentColor" strokeWidth="1" strokeOpacity="0.2"/>
                </svg>
              </div>
              {noKgNode
                ? <><p className="pgt-empty-title">Sin nodo de conocimiento</p>
                    <p className="pgt-empty-hint">Este proyecto aún no tiene un nodo en el grafo</p></>
                : <><p className="pgt-empty-title">Sin conexiones aún</p>
                    <p className="pgt-empty-hint">Agrega nodos con "+ Nuevo nodo"</p></>
              }
            </div>
          )}
          {!loading && graph && fgData.nodes.length > 0 && (
            <ForceGraph2D
              ref={graphRef}
              width={dims.w}
              height={dims.h}
              graphData={fgData}
              backgroundColor={colors.bg}
              nodeVal={nodeVal}
              nodeLabel=""
              linkColor={() => colors.linkColor}
              linkWidth={1.2}
              nodeCanvasObject={nodeCanvasObject}
              nodeCanvasObjectMode={() => "replace"}
              onNodeClick={handleNodeClick}
              enablePanInteraction={false}
              enableZoomInteraction={true}
              cooldownTicks={180}
              autoPauseRedraw
              d3AlphaDecay={0.025}
              d3VelocityDecay={0.4}
              minZoom={0.3}
              maxZoom={5}
            />
          )}
        </div>

        {selectedNode && (
          <NodeDetail
            node={selectedNode}
            projectId={projectId}
            onClose={() => setSelectedNode(null)}
            onSave={handleSaveNode}
            onLinkToggled={() => { setSelectedNode(null); refreshGraph(); }}
          />
        )}
      </div>
    </div>
  );
}
