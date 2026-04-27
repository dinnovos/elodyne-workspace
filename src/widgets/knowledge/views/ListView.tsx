import { useEffect, useRef, useState } from "react";
import type { KnowledgeNode, NodeType } from "../types";
import { ALL_NODE_TYPES, NODE_TYPE_LABELS, NODE_TYPE_COLORS } from "../types";
import { NodeTypeIcon } from "../components/NodeTypeIcon";
import type { CreateNodeBody } from "../api";
import "./ListView.css";

interface Props {
  nodes: KnowledgeNode[];
  isLoading: boolean;
  searchQuery: string;
  filterType: NodeType | "all";
  requestCreate?: boolean;
  onSelectNode: (id: string) => void;
  onSearchChange: (q: string) => void;
  onFilterChange: (type: NodeType | "all") => void;
  onCreateNode: (data: CreateNodeBody) => Promise<void>;
  onCreateFormOpened?: () => void;
  scrollPos?: number;
  onScrollChange?: (pos: number) => void;
  onTagClick?: (tag: string) => void;
}

export function ListView({
  nodes, isLoading, searchQuery, filterType, requestCreate,
  onSelectNode, onSearchChange, onFilterChange, onCreateNode, onCreateFormOpened,
  scrollPos, onScrollChange, onTagClick,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType]   = useState<NodeType>("atomic");
  const titleRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (creating) titleRef.current?.focus();
  }, [creating]);

  useEffect(() => {
    if (requestCreate && !creating) {
      setCreating(true);
      onCreateFormOpened?.();
    }
  }, [requestCreate, creating, onCreateFormOpened]);

  // Restore scroll position on mount
  useEffect(() => {
    if (!scrollPos || !listRef.current) return;
    listRef.current.scrollTop = scrollPos;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Save scroll position on unmount
  useEffect(() => {
    return () => {
      if (listRef.current && onScrollChange) {
        onScrollChange(listRef.current.scrollTop);
      }
    };
  }, [onScrollChange]);

  const handleCreate = async () => {
    if (!newTitle.trim()) return;
    await onCreateNode({ title: newTitle.trim(), node_type: newType, status: "active" });
    setCreating(false);
    setNewTitle("");
    setNewType("atomic");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") void handleCreate();
    if (e.key === "Escape") { setCreating(false); setNewTitle(""); }
  };

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString("es", { day: "2-digit", month: "short" });

  return (
    <div className="lv-root">
      {/* ── Toolbar ──────────────────────────────────────────────────────── */}
      <div className="lv-toolbar">
        <div className="lv-search-wrap">
          <span className="lv-search-icon">⌕</span>
          <input
            className="lv-search"
            type="text"
            placeholder="Buscar notas..."
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
          />
          {searchQuery && (
            <button className="lv-search-clear" onClick={() => onSearchChange("")}>✕</button>
          )}
        </div>
        <button
          className="lv-create-btn"
          onClick={() => setCreating(true)}
          title="Crear nodo"
        >
          + Nuevo
        </button>
      </div>

      {/* ── Type filter chips ─────────────────────────────────────────────── */}
      <div className="lv-filters">
        <button
          className={`lv-chip ${filterType === "all" ? "lv-chip--active" : ""}`}
          onClick={() => onFilterChange("all")}
        >
          Todos
        </button>
        {ALL_NODE_TYPES.map(type => (
          <button
            key={type}
            className={`lv-chip ${filterType === type ? "lv-chip--active" : ""}`}
            style={filterType === type ? { borderColor: NODE_TYPE_COLORS[type], color: NODE_TYPE_COLORS[type] } : {}}
            onClick={() => onFilterChange(type)}
          >
            {NODE_TYPE_LABELS[type]}
          </button>
        ))}
      </div>

      {/* ── Create form (inline) ─────────────────────────────────────────── */}
      {creating && (
        <div className="lv-create-form">
          <input
            ref={titleRef}
            className="lv-create-input"
            placeholder="Título del nodo..."
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="lv-create-row">
            <select
              className="lv-create-select"
              value={newType}
              onChange={e => setNewType(e.target.value as NodeType)}
            >
              {ALL_NODE_TYPES.map(t => (
                <option key={t} value={t}>{NODE_TYPE_LABELS[t]}</option>
              ))}
            </select>
            <button className="lv-btn lv-btn--primary" onClick={() => void handleCreate()}>
              Crear
            </button>
            <button className="lv-btn" onClick={() => { setCreating(false); setNewTitle(""); }}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* ── Node list ────────────────────────────────────────────────────── */}
      <div className="lv-list" ref={listRef}>
        {isLoading && nodes.length === 0 && (
          <div className="lv-loading">
            <span className="lv-spinner" />
          </div>
        )}

        {!isLoading && nodes.length === 0 && (
          <div className="lv-empty">
            <span className="lv-empty-icon">◎</span>
            <span>{searchQuery ? "Sin resultados" : "No hay notas aún"}</span>
            {!searchQuery && (
              <span className="lv-empty-sub">Crea tu primer nodo con "+ Nuevo"</span>
            )}
          </div>
        )}

        {nodes.map(node => (
          <button
            key={node.id}
            className="lv-card"
            onClick={() => onSelectNode(node.id)}
          >
            <div className="lv-card-header">
              <NodeTypeIcon type={node.node_type} className="lv-card-icon" />
              <span className="lv-card-title">{node.title}</span>
              {node.created_by === "agent" && (
                <span
                  className="lv-agent-badge"
                  title={node.agent_context ?? "Creado por el agente"}
                >✦</span>
              )}
              <span
                className="lv-card-type"
                style={{ color: NODE_TYPE_COLORS[node.node_type] }}
              >
                {node.node_type}
              </span>
            </div>
            {node.content && (
              <p className="lv-card-excerpt">
                {node.content.slice(0, 100).replace(/[#*`_>\-\[\]]/g, "")}{node.content.length > 100 ? "…" : ""}
              </p>
            )}
            <div className="lv-card-footer">
              <div className="lv-card-tags">
                {node.tags.slice(0, 3).map(tag => (
                  <span
                    key={tag}
                    className={`lv-tag${onTagClick ? " lv-tag--clickable" : ""}`}
                    onClick={onTagClick ? (e) => {
                      e.stopPropagation();
                      onTagClick(tag);
                    } : undefined}
                    role={onTagClick ? "button" : undefined}
                    tabIndex={onTagClick ? 0 : undefined}
                    onKeyDown={onTagClick ? (e) => { if (e.key === "Enter") onTagClick(tag); } : undefined}
                  >
                    #{tag}
                  </span>
                ))}
                {node.tags.length > 3 && (
                  <span className="lv-tag lv-tag--more">+{node.tags.length - 3}</span>
                )}
              </div>
              <span className="lv-card-date">{formatDate(node.updated_at)}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
