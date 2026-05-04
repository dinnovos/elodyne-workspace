import { useState, useEffect } from "react";
import type { KnowledgeTreeNode } from "../types";
import { getTree } from "../api";
import "./TreeView.css";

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

function nodeIcon(type: string): string {
  return NODE_ICONS[type] ?? "●";
}

// ---------------------------------------------------------------------------
// TreeRow — single node in the tree
// ---------------------------------------------------------------------------

interface TreeRowProps {
  node:      KnowledgeTreeNode;
  depth:     number;
  onSelect:  (id: string) => void;
  onCreate?: (parentId: string) => void;
}

function TreeRow({ node, depth, onSelect, onCreate }: TreeRowProps) {
  const [expanded, setExpanded] = useState(depth < 2);
  const hasChildren = node.children.length > 0 || node.children_count > 0;
  const hasLoaded   = node.children.length > 0;

  return (
    <div className="ktree-row-group">
      <div
        className="ktree-row"
        style={{ paddingLeft: `${8 + depth * 16}px` }}
      >
        {/* Expand toggle */}
        <button
          className="ktree-toggle"
          onClick={() => setExpanded(e => !e)}
          aria-label={expanded ? "Colapsar" : "Expandir"}
          style={{ visibility: hasChildren ? "visible" : "hidden" }}
        >
          {expanded ? "▾" : "▸"}
        </button>

        {/* Node button */}
        <button
          className={`ktree-node ktree-node--${node.node_type}`}
          onClick={() => onSelect(node.id)}
          title={`${node.title} (${node.node_type})`}
        >
          <span className="ktree-icon">{nodeIcon(node.node_type)}</span>
          <span className="ktree-title">{node.title}</span>
          {node.children_count > 0 && !hasLoaded && (
            <span className="ktree-count">{node.children_count}</span>
          )}
        </button>

        {/* Create child */}
        {onCreate && (
          <button
            className="ktree-add"
            onClick={() => onCreate(node.id)}
            title="Crear nodo hijo"
            aria-label="Crear nodo hijo"
          >
            +
          </button>
        )}
      </div>

      {expanded && hasLoaded && (
        <div className="ktree-children">
          {node.children.map(child => (
            <TreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              onSelect={onSelect}
              onCreate={onCreate}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// TreeView
// ---------------------------------------------------------------------------

interface Props {
  onSelectNode: (id: string) => void;
  onCreateNode?: (parentId: string) => void;
}

export function TreeView({ onSelectNode, onCreateNode }: Props) {
  const [tree,    setTree]    = useState<KnowledgeTreeNode | null>(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getTree(3);
      setTree(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al cargar el árbol");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  if (loading) {
    return (
      <div className="ktree-state">
        <span className="ktree-spinner" />
        <span>Cargando estructura…</span>
      </div>
    );
  }

  if (error || !tree) {
    return (
      <div className="ktree-state ktree-state--error">
        <span>⚠ {error ?? "Sin datos"}</span>
        <button className="ktree-retry" onClick={() => void load()}>Reintentar</button>
      </div>
    );
  }

  return (
    <div className="ktree-root">
      <div className="ktree-header">
        <span className="ktree-header-label">Estructura</span>
        <button className="ktree-refresh" onClick={() => void load()} title="Actualizar árbol">↺</button>
      </div>
      <div className="ktree-list">
        <TreeRow
          node={tree}
          depth={0}
          onSelect={onSelectNode}
          onCreate={onCreateNode}
        />
      </div>
    </div>
  );
}
