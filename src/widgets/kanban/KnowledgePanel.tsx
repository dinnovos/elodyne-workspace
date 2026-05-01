import { useState, useRef, useEffect, useCallback } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { NodeObject, LinkObject } from "react-force-graph-2d";
import type { KnowledgeNode, GraphData, NodeType } from "../knowledge/types";
import { NODE_TYPE_COLORS, NODE_TYPE_LABELS } from "../knowledge/types";
import { listNodes } from "../knowledge/api";
import { useProjectKnowledge } from "./useProjectKnowledge";
import "./KnowledgePanel.css";

// ---------------------------------------------------------------------------
// Mini-graph (Phase 3)
// ---------------------------------------------------------------------------

interface FGNode extends NodeObject {
  id: string;
  label: string;
  nodeType: NodeType;
  color: string;
  radius: number;
}
interface FGLink extends LinkObject { id: string; relation: string }

function buildFGData(data: GraphData) {
  const connectionCount: Record<string, number> = {};
  for (const e of data.edges) {
    connectionCount[e.from_id] = (connectionCount[e.from_id] ?? 0) + 1;
    connectionCount[e.to_id]   = (connectionCount[e.to_id]   ?? 0) + 1;
  }
  const nodes: FGNode[] = data.nodes.map(n => ({
    id:        n.id,
    label:     n.title,
    nodeType:  n.node_type as NodeType,
    color:     NODE_TYPE_COLORS[n.node_type as NodeType] ?? "#888",
    radius:    4 + Math.min(connectionCount[n.id] ?? 0, 6),
  }));
  const links: FGLink[] = data.edges.map(e => ({
    id:       e.id,
    source:   e.from_id,
    target:   e.to_id,
    relation: e.relation_type,
  }));
  return { nodes, links };
}

function MiniGraph({
  data,
  onSelectNode,
}: {
  data: GraphData;
  onSelectNode: (id: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 260, h: 220 });
  const fgData = buildFGData(data);

  useEffect(() => {
    if (!containerRef.current) return;
    const ro = new ResizeObserver(entries => {
      const r = entries[0].contentRect;
      setDims({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, []);

  if (fgData.nodes.length === 0) {
    return (
      <div className="kp-graph-empty">
        Sin nodos vinculados al proyecto
      </div>
    );
  }

  return (
    <div className="kp-graph-container" ref={containerRef}>
      <ForceGraph2D
        width={dims.w}
        height={dims.h}
        graphData={fgData}
        backgroundColor="transparent"
        nodeColor={n => (n as FGNode).color}
        nodeVal={n => (n as FGNode).radius}
        nodeLabel={n => (n as FGNode).label}
        linkColor={() => "rgba(255,255,255,0.15)"}
        linkWidth={1}
        enableNodeDrag={false}
        enableZoomInteraction={false}
        onNodeClick={n => onSelectNode((n as FGNode).id)}
        nodeCanvasObject={(node, ctx, globalScale) => {
          const n = node as FGNode;
          const label = n.label;
          const r = n.radius ?? 4;
          ctx.beginPath();
          ctx.arc(node.x!, node.y!, r, 0, 2 * Math.PI, false);
          ctx.fillStyle = n.color;
          ctx.fill();
          if (globalScale >= 1.5 && label) {
            const fontSize = 10 / globalScale;
            ctx.font = `${fontSize}px sans-serif`;
            ctx.fillStyle = "rgba(255,255,255,0.7)";
            ctx.textAlign = "center";
            ctx.fillText(label.length > 18 ? label.slice(0, 18) + "…" : label, node.x!, node.y! - r - 2);
          }
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Node type badge
// ---------------------------------------------------------------------------

function TypeBadge({ type }: { type: string }) {
  const color = NODE_TYPE_COLORS[type as NodeType] ?? "#888";
  return (
    <span
      className="kp-node-type"
      style={{ backgroundColor: color + "22", color, borderColor: color + "55" }}
    >
      {NODE_TYPE_LABELS[type as NodeType] ?? type}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Node list item
// ---------------------------------------------------------------------------

function NodeItem({
  node,
  onOpen,
}: {
  node: KnowledgeNode;
  onOpen: (node: KnowledgeNode) => void;
}) {
  return (
    <button className="kp-node-item" onClick={() => onOpen(node)}>
      <span className="kp-node-title">{node.title}</span>
      <TypeBadge type={node.node_type} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Quick-create form
// ---------------------------------------------------------------------------

function QuickCreate({
  projectId,
  onAdd,
}: {
  projectId: string;
  onAdd: (title: string, content: string, pid: string) => Promise<KnowledgeNode>;
}) {
  const [open,    setOpen]    = useState(false);
  const [title,   setTitle]   = useState("");
  const [content, setContent] = useState("");
  const [saving,  setSaving]  = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (open) titleRef.current?.focus(); }, [open]);

  async function handleSave() {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await onAdd(title.trim(), content.trim(), projectId);
      setTitle("");
      setContent("");
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button className="kp-quick-create-trigger" onClick={() => setOpen(true)}>
        + Nueva nota
      </button>
    );
  }

  return (
    <div className="kp-quick-create-form">
      <input
        ref={titleRef}
        className="kp-quick-create-input"
        placeholder="Título…"
        value={title}
        onChange={e => setTitle(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") void handleSave(); if (e.key === "Escape") setOpen(false); }}
      />
      <textarea
        className="kp-quick-create-textarea"
        placeholder="Contenido (opcional)…"
        value={content}
        onChange={e => setContent(e.target.value)}
        rows={3}
      />
      <div className="kp-quick-create-actions">
        <button className="kp-quick-create-cancel" onClick={() => setOpen(false)}>Cancelar</button>
        <button className="kp-quick-create-save" onClick={() => void handleSave()} disabled={!title.trim() || saving}>
          {saving ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Node inline viewer
// ---------------------------------------------------------------------------

function NodeViewer({
  node,
  onClose,
}: {
  node: KnowledgeNode;
  onClose: () => void;
}) {
  return (
    <div className="kp-node-viewer">
      <div className="kp-node-viewer-header">
        <span className="kp-node-viewer-title">{node.title}</span>
        <button className="kp-node-viewer-close" onClick={onClose}>✕</button>
      </div>
      <TypeBadge type={node.node_type} />
      {node.tags.length > 0 && (
        <div className="kp-node-viewer-tags">
          {node.tags.map(t => <span key={t} className="kp-tag">#{t}</span>)}
        </div>
      )}
      <div className="kp-node-viewer-content">
        {node.content || <em className="kp-node-viewer-empty">Sin contenido</em>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// KnowledgePanel — main export
// ---------------------------------------------------------------------------

type PanelTab = "list" | "graph";

interface Props {
  projectId: string;
  projectName: string;
}

export function KnowledgePanel({ projectId, projectName }: Props) {
  const { graph, loading: graphLoading, addNode } = useProjectKnowledge(projectId);

  const [tab,        setTab]        = useState<PanelTab>("list");
  const [activeNode, setActiveNode] = useState<KnowledgeNode | null>(null);
  const [allNodes,   setAllNodes]   = useState<KnowledgeNode[]>([]);
  const [search,     setSearch]     = useState("");
  const [loading,    setLoading]    = useState(false);
  const [error,      setError]      = useState<string | null>(null);

  const fetchNodes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fetched = await listNodes({ project_id: projectId, limit: 200 });
      setAllNodes(fetched);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void fetchNodes(); }, [fetchNodes]);

  const nodes = search.trim()
    ? allNodes.filter(n =>
        n.title.toLowerCase().includes(search.toLowerCase()) ||
        (n.content ?? "").toLowerCase().includes(search.toLowerCase())
      )
    : allNodes;

  function handleSelectNode(id: string) {
    const found = allNodes.find(n => n.id === id);
    if (found) setActiveNode(found);
  }

  return (
    <div className="kp-panel">
      <div className="kp-panel-header">
        <span className="kp-panel-title">Conocimiento</span>
        <span className="kp-panel-project">{projectName}</span>
      </div>

      <div className="kp-panel-tabs">
        <button
          className={`kp-tab${tab === "list" ? " kp-tab--active" : ""}`}
          onClick={() => setTab("list")}
        >
          Lista
        </button>
        <button
          className={`kp-tab${tab === "graph" ? " kp-tab--active" : ""}`}
          onClick={() => setTab("graph")}
        >
          Grafo
        </button>
      </div>

      {tab === "list" && (
        <>
          <div className="kp-search-wrap">
            <input
              className="kp-search"
              placeholder="Buscar en proyecto…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>

          {activeNode ? (
            <NodeViewer node={activeNode} onClose={() => setActiveNode(null)} />
          ) : (
            <div className="kp-node-list">
              {loading && <div className="kp-loading">Cargando…</div>}
              {error   && <div className="kp-error">{error}</div>}
              {!loading && nodes.length === 0 && (
                <div className="kp-empty">
                  {search ? "Sin resultados" : "Sin notas en este proyecto"}
                </div>
              )}
              {nodes.map(n => (
                <NodeItem key={n.id} node={n} onOpen={setActiveNode} />
              ))}
            </div>
          )}

          <div className="kp-panel-footer">
            <QuickCreate projectId={projectId} onAdd={async (title, content, pid) => {
            const node = await addNode(title, content, pid);
            void fetchNodes();
            return node;
          }} />
          </div>
        </>
      )}

      {tab === "graph" && (
        <div className="kp-graph-wrap">
          {graphLoading && <div className="kp-loading">Cargando…</div>}
          {graph && (
            <MiniGraph
              data={graph}
              onSelectNode={id => { setTab("list"); handleSelectNode(id); }}
            />
          )}
          {!graphLoading && graph && graph.nodes.length > 0 && (
            <div className="kp-graph-stats">
              {graph.nodes.length} nodos · {graph.edges.length} conexiones
            </div>
          )}
          {!graphLoading && (!graph || graph.nodes.length === 0) && (
            <div className="kp-graph-empty">Sin nodos en este proyecto</div>
          )}
        </div>
      )}
    </div>
  );
}
