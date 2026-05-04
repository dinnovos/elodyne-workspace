import { useState, useEffect, useCallback, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import type { KnowledgeTreeNode, KnowledgeNode } from "../types";
import { getTree, getSubtree, getNode } from "../api";
import "./ExplorerView.css";

// ---------------------------------------------------------------------------
// Node type icons
// ---------------------------------------------------------------------------

const NODE_ICONS: Record<string, string> = {
  person:   "👤",
  moc:      "📁",
  project:  "🗂️",
  concept:  "💡",
  atomic:   "📄",
  research: "🔬",
  workflow: "⚙️",
  daily:    "📅",
  task:     "✅",
  idea:     "✨",
};

function icon(type: string) { return NODE_ICONS[type] ?? "●"; }

// ---------------------------------------------------------------------------
// ExplorerItem — single row in the tree panel with lazy-load children
// ---------------------------------------------------------------------------

interface ExplorerItemProps {
  node:       KnowledgeTreeNode;
  depth:      number;
  selectedId: string | null;
  onSelect:   (id: string) => void;
}

function ExplorerItem({ node, depth, selectedId, onSelect }: ExplorerItemProps) {
  const startsOpen  = depth < 2;
  const [open,     setOpen]     = useState(startsOpen);
  const [children, setChildren] = useState<KnowledgeTreeNode[]>(node.children);
  const [loading,  setLoading]  = useState(false);
  const loaded = useRef(node.children.length > 0);

  const hasChildren = children.length > 0 || node.children_count > 0;
  const isSelected  = node.id === selectedId;

  const expand = useCallback(async () => {
    if (loaded.current) return;
    loaded.current = true;
    setLoading(true);
    try {
      const subtree = await getSubtree(node.id, 2);
      setChildren(subtree.children);
    } catch {
      loaded.current = false;
    } finally {
      setLoading(false);
    }
  }, [node.id]);

  // Auto-expand on mount when node starts open
  useEffect(() => {
    if (startsOpen && !loaded.current) void expand();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleClick = () => {
    // Always select (show content)
    onSelect(node.id);

    // Toggle expand/collapse if it has or may have children
    if (hasChildren) {
      const nextOpen = !open;
      setOpen(nextOpen);
      if (nextOpen) void expand();
    }
  };

  return (
    <div className="exp-item-group">
      <div
        className={`exp-item${isSelected ? " exp-item--selected" : ""}`}
        style={{ paddingLeft: `${6 + depth * 16}px` }}
        onClick={handleClick}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? open : undefined}
      >
        {/* indentation guides */}
        {Array.from({ length: depth }, (_, i) => (
          <span key={i} className="exp-guide" style={{ left: `${6 + i * 16 + 8}px` }} />
        ))}

        {/* chevron / spinner */}
        <span className={`exp-chevron${hasChildren ? "" : " exp-chevron--hidden"}`}>
          {loading ? <span className="exp-spinner exp-spinner--sm" /> : open ? "▾" : "▸"}
        </span>

        {/* icon */}
        <span className="exp-icon">{icon(node.node_type)}</span>

        {/* title */}
        <span className="exp-title" title={node.title}>{node.title}</span>

        {/* child count badge when collapsed */}
        {hasChildren && !open && node.children_count > 0 && (
          <span className="exp-badge">{node.children_count}</span>
        )}
      </div>

      {open && children.length > 0 && (
        <div className="exp-children" role="group">
          {children.map(child => (
            <ExplorerItem
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ContentPanel — markdown renderer for the selected node
// ---------------------------------------------------------------------------

interface ContentPanelProps {
  nodeId: string | null;
}

function ContentPanel({ nodeId }: ContentPanelProps) {
  const [node,    setNode]    = useState<KnowledgeNode | null>(null);
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!nodeId) { setNode(null); return; }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setLoading(true);
    setError(null);

    getNode(nodeId)
      .then(n => { if (!ctrl.signal.aborted) { setNode(n); setLoading(false); } })
      .catch(e => { if (!ctrl.signal.aborted) { setError(e instanceof Error ? e.message : "Error"); setLoading(false); } });

    return () => ctrl.abort();
  }, [nodeId]);

  if (!nodeId) {
    return (
      <div className="exp-content exp-content--empty">
        <div className="exp-content-hint">
          <span className="exp-content-hint-icon">←</span>
          <span>Selecciona un nodo para ver su contenido</span>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="exp-content exp-content--loading">
        <span className="exp-spinner" />
      </div>
    );
  }

  if (error || !node) {
    return (
      <div className="exp-content exp-content--error">
        ⚠ {error ?? "No encontrado"}
      </div>
    );
  }

  const hasContent = Boolean(node.content?.trim());

  return (
    <div className="exp-content">
      <div className="exp-content-header">
        <span className="exp-content-icon">{icon(node.node_type)}</span>
        <h2 className="exp-content-title">{node.title}</h2>
        <div className="exp-content-meta">
          <span className="exp-content-type">{node.node_type}</span>
          {node.tags.filter(t => !t.startsWith("__")).map(t => (
            <span key={t} className="exp-content-tag">{t}</span>
          ))}
        </div>
      </div>

      <div className="exp-content-body">
        {hasContent ? (
          <div className="exp-markdown">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeRaw]}
            >
              {node.content}
            </ReactMarkdown>
          </div>
        ) : (
          <p className="exp-content-empty">Sin contenido</p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ExplorerView — main component
// ---------------------------------------------------------------------------

interface Props {
  onOpenNode?: (id: string) => void;
}

export function ExplorerView({ onOpenNode }: Props) {
  const [tree,        setTree]        = useState<KnowledgeTreeNode | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError,   setTreeError]   = useState<string | null>(null);
  const [selectedId,  setSelectedId]  = useState<string | null>(null);
  const [panelWidth, setPanelWidth]   = useState(240);
  const dragging = useRef(false);
  const startX   = useRef(0);
  const startW   = useRef(0);

  const loadTree = useCallback(async () => {
    setTreeLoading(true);
    setTreeError(null);
    try {
      const data = await getTree(4);
      setTree(data);
    } catch (e) {
      setTreeError(e instanceof Error ? e.message : "Error");
    } finally {
      setTreeLoading(false);
    }
  }, []);

  useEffect(() => { void loadTree(); }, [loadTree]);

  // ── Resizable divider ────────────────────────────────────────────────────

  const onDividerMouseDown = (e: React.MouseEvent) => {
    dragging.current = true;
    startX.current   = e.clientX;
    startW.current   = panelWidth;
    e.preventDefault();
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragging.current) return;
      const delta = e.clientX - startX.current;
      setPanelWidth(Math.max(160, Math.min(480, startW.current + delta)));
    };
    const onUp = () => { dragging.current = false; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="exp-root">
      {/* ── Tree panel ──────────────────────────────────────────────────── */}
      <div className="exp-tree" style={{ width: panelWidth }}>
        <div className="exp-tree-header">
          <span className="exp-tree-title">Explorador</span>
          <button
            className="exp-tree-refresh"
            onClick={() => void loadTree()}
            title="Actualizar"
          >
            ↺
          </button>
        </div>

        <div className="exp-tree-body" role="tree">
          {treeLoading && (
            <div className="exp-tree-state">
              <span className="exp-spinner" /> Cargando…
            </div>
          )}
          {treeError && (
            <div className="exp-tree-state exp-tree-state--error">
              ⚠ {treeError}
            </div>
          )}
          {tree && (
            <ExplorerItem
              node={tree}
              depth={0}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          )}
        </div>
      </div>

      {/* ── Resizable divider ───────────────────────────────────────────── */}
      <div className="exp-divider" onMouseDown={onDividerMouseDown} />

      {/* ── Content panel ───────────────────────────────────────────────── */}
      <div className="exp-content-panel">
        {selectedId && onOpenNode && (
          <button
            className="exp-open-btn"
            onClick={() => onOpenNode(selectedId)}
            title="Abrir en editor completo"
          >
            ✎ Editar
          </button>
        )}
        <ContentPanel nodeId={selectedId} />
      </div>
    </div>
  );
}
