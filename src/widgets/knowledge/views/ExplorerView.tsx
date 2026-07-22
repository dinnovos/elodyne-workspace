import { useState, useEffect, useCallback, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import type { KnowledgeTreeNode, KnowledgeNode, NodeType } from "../types";
import { getTree, getSubtree, getNode, createNode, updateNode, archiveNode } from "../api";
import { confirm as globalConfirm } from "../../../hooks/useConfirm";
import "./ExplorerView.css";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NODE_ICONS: Record<string, string> = {
  person: "👤", moc: "📁", project: "🗂️", concept: "💡",
  atomic: "📄", research: "🔬", workflow: "⚙️", daily: "📅",
  task: "✅", idea: "✨", decision: "⚖️",
};
function icon(type: string) { return NODE_ICONS[type] ?? "●"; }

const CREATABLE_TYPES: { type: NodeType; label: string }[] = [
  { type: "atomic",   label: "Nota" },
  { type: "moc",      label: "Colección" },
  { type: "concept",  label: "Concepto" },
  { type: "research", label: "Research" },
  { type: "idea",     label: "Idea" },
  { type: "workflow", label: "Workflow" },
  { type: "person",   label: "Persona" },
  { type: "project",  label: "Proyecto" },
  { type: "task",     label: "Tarea" },
  { type: "daily",    label: "Daily" },
  { type: "decision", label: "Decisión" },
];

// Types shown in the edit panel type selector (daily excluded — managed by the daily note flow)
const EDITABLE_TYPES: NodeType[] = [
  "atomic", "moc", "concept", "research", "idea", "workflow", "person", "project", "task", "decision",
];
const READONLY_TYPES = new Set<NodeType>(["daily"]);

// ---------------------------------------------------------------------------
// Inline operation state
// ---------------------------------------------------------------------------

type InlineOp =
  | { kind: "rename"; nodeId: string; value: string }
  | { kind: "create"; parentId: string | null; value: string; nodeType: NodeType };

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------

interface CtxMenu { left: number; top: number; node: KnowledgeTreeNode }

function ContextMenu({ menu, onClose, onRename, onDelete, onAddChild }: {
  menu: CtxMenu;
  onClose: () => void;
  onRename: () => void;
  onDelete: () => void;
  onAddChild: (type: NodeType) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const keyHandler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", keyHandler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("keydown", keyHandler);
    };
  }, [onClose]);

  const style: React.CSSProperties = { top: menu.top, left: menu.left };

  return (
    <div ref={ref} className="exp-ctx-menu" style={style}>
      <div className="exp-ctx-section-label">Nuevo nodo hijo</div>
      <div className="exp-ctx-types">
        {CREATABLE_TYPES.map(t => (
          <button
            key={t.type}
            className="exp-ctx-type-btn"
            onClick={() => { onAddChild(t.type); onClose(); }}
            title={t.label}
          >
            <span className="exp-ctx-type-icon">{icon(t.type)}</span>
            <span className="exp-ctx-type-label">{t.label}</span>
          </button>
        ))}
      </div>
      <div className="exp-ctx-sep" />
      <button className="exp-ctx-item" onClick={() => { onRename(); onClose(); }}>
        <span>✏</span> Renombrar
      </button>
      <div className="exp-ctx-sep" />
      <button className="exp-ctx-item exp-ctx-item--danger" onClick={() => { onDelete(); onClose(); }}>
        <span>🗑</span> Eliminar
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// InlineCreateRow — ghost row for new node creation
// ---------------------------------------------------------------------------

function InlineCreateRow({ depth, value, nodeType, onChange, onTypeChange, onConfirm, onCancel }: {
  depth: number;
  value: string;
  nodeType: NodeType;
  onChange: (v: string) => void;
  onTypeChange: (t: NodeType) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); onConfirm(); }
    if (e.key === "Escape") { e.preventDefault(); onCancel(); }
  };

  return (
    <div className="exp-new-row" style={{ paddingLeft: `${6 + depth * 16}px` }}>
      <span className="exp-chevron exp-chevron--hidden">▸</span>
      <select
        className="exp-type-select"
        value={nodeType}
        onChange={e => onTypeChange(e.target.value as NodeType)}
        onKeyDown={handleKeyDown}
      >
        {CREATABLE_TYPES.map(t => (
          <option key={t.type} value={t.type}>{icon(t.type)} {t.label}</option>
        ))}
      </select>
      <input
        ref={inputRef}
        className="exp-inline-input"
        placeholder="Nombre del nodo…"
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// ExplorerItem — single row in the tree with lazy-load children
// ---------------------------------------------------------------------------

interface ExplorerItemProps {
  node: KnowledgeTreeNode;
  depth: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCtxMenu: (rect: DOMRect, node: KnowledgeTreeNode) => void;
  inlineOp: InlineOp | null;
  onInlineChange: (v: string) => void;
  onInlineTypeChange: (t: NodeType) => void;
  onInlineConfirm: () => void;
  onInlineCancel: () => void;
}

function ExplorerItem({
  node, depth, selectedId, onSelect, onCtxMenu,
  inlineOp, onInlineChange, onInlineTypeChange, onInlineConfirm, onInlineCancel,
}: ExplorerItemProps) {
  const startsOpen = depth < 2;
  const [open, setOpen] = useState(startsOpen);
  const [children, setChildren] = useState<KnowledgeTreeNode[]>(node.children);
  const [loading, setLoading] = useState(false);
  const loaded = useRef(node.children.length > 0);

  // Sync children from fresh tree data after a reload, preserving expanded state.
  //
  // Three cases:
  //   1. node.children has items → tree has data for this depth, sync it
  //   2. node.children empty + children_count === 0 → node truly has no children, sync empty
  //   3. node.children empty + children_count > 0 → node is beyond tree depth, keep lazy-loaded local state
  useEffect(() => {
    if (node.children.length > 0) {
      setChildren(node.children);
      loaded.current = true;
    } else if (node.children_count === 0) {
      setChildren([]);
      loaded.current = false;
    }
    // case 3: preserve local lazy-loaded state
  }, [node.children, node.children_count]);

  const isRenaming = inlineOp?.kind === "rename" && inlineOp.nodeId === node.id;
  const isCreatingChild = inlineOp?.kind === "create" && inlineOp.parentId === node.id;

  const hasChildren = children.length > 0 || node.children_count > 0 || isCreatingChild;
  const isSelected = node.id === selectedId;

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

  // Force open when creating a child inside this node
  useEffect(() => {
    if (isCreatingChild && !open) {
      setOpen(true);
      void expand();
    }
  }, [isCreatingChild, open, expand]);

  useEffect(() => {
    if (startsOpen && !loaded.current) void expand();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleClick = () => {
    if (isRenaming) return;
    onSelect(node.id);
    if (hasChildren) {
      const nextOpen = !open;
      setOpen(nextOpen);
      if (nextOpen) void expand();
    }
  };

  const renameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isRenaming) renameInputRef.current?.focus();
  }, [isRenaming]);

  const handleRenameKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); onInlineConfirm(); }
    if (e.key === "Escape") { e.preventDefault(); onInlineCancel(); }
  };

  return (
    <div className="exp-item-group">
      <div
        className={`exp-item${isSelected ? " exp-item--selected" : ""}${isRenaming ? " exp-item--renaming" : ""}`}
        style={{ paddingLeft: `${6 + depth * 16}px` }}
        onClick={handleClick}
        onContextMenu={e => { e.preventDefault(); onCtxMenu((e.currentTarget as HTMLElement).getBoundingClientRect(), node); }}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? open : undefined}
      >
        {Array.from({ length: depth }, (_, i) => (
          <span key={i} className="exp-guide" style={{ left: `${6 + i * 16 + 8}px` }} />
        ))}

        <span className={`exp-chevron${hasChildren ? "" : " exp-chevron--hidden"}`}>
          {loading ? <span className="exp-spinner exp-spinner--sm" /> : open ? "▾" : "▸"}
        </span>

        <span className="exp-icon">{icon(node.node_type)}</span>

        {isRenaming ? (
          <input
            ref={renameInputRef}
            className="exp-inline-input"
            value={(inlineOp as { value: string }).value}
            onChange={e => onInlineChange(e.target.value)}
            onKeyDown={handleRenameKey}
            onClick={e => e.stopPropagation()}
          />
        ) : (
          <span className="exp-title" title={node.title}>{node.title}</span>
        )}

        {!isRenaming && hasChildren && !open && node.children_count > 0 && (
          <span className="exp-badge">{node.children_count}</span>
        )}
      </div>

      {open && (
        <div className="exp-children" role="group">
          {isCreatingChild && inlineOp?.kind === "create" && (
            <InlineCreateRow
              depth={depth + 1}
              value={inlineOp.value}
              nodeType={inlineOp.nodeType}
              onChange={onInlineChange}
              onTypeChange={onInlineTypeChange}
              onConfirm={onInlineConfirm}
              onCancel={onInlineCancel}
            />
          )}
          {children.map(child => (
            <ExplorerItem
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
              onCtxMenu={onCtxMenu}
              inlineOp={inlineOp}
              onInlineChange={onInlineChange}
              onInlineTypeChange={onInlineTypeChange}
              onInlineConfirm={onInlineConfirm}
              onInlineCancel={onInlineCancel}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// EditPanel — integrated editor in the content pane
// ---------------------------------------------------------------------------

const EDIT_TOOLBAR = [
  { label: "B",   title: "Negrita",      prefix: "**", suffix: "**",     ph: "texto"  },
  { label: "I",   title: "Itálica",      prefix: "_",  suffix: "_",      ph: "texto"  },
  { label: "H1",  title: "Encabezado 1", prefix: "# ", suffix: "",       ph: "Título" },
  { label: "H2",  title: "Encabezado 2", prefix: "## ",suffix: "",       ph: "Título" },
  { label: "❝",   title: "Cita",         prefix: "> ", suffix: "",       ph: "cita"   },
  { label: "≡",   title: "Lista",        prefix: "- ", suffix: "",       ph: "ítem"   },
  { label: "</>", title: "Código",       prefix: "`",  suffix: "`",      ph: "código" },
  { label: "🔗",  title: "Link",         prefix: "[",  suffix: "](url)", ph: "texto"  },
] as const;

function EditPanel({ node, onSaved, onCancel }: {
  node: KnowledgeNode;
  onSaved: (updated: KnowledgeNode) => void;
  onCancel: () => void;
}) {
  const [title, setTitle]       = useState(node.title);
  const [content, setContent]   = useState(node.content ?? "");
  const [nodeType, setNodeType] = useState<NodeType>(node.node_type);
  const [tagInput, setTagInput] = useState(
    node.tags.filter(t => !t.startsWith("__")).join(", ")
  );
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  const [viewMode, setViewMode]               = useState<"editor" | "split" | "preview">("split");
  const [debouncedContent, setDebouncedContent] = useState(content);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (viewMode !== "split") return;
    const t = setTimeout(() => setDebouncedContent(content), 250);
    return () => clearTimeout(t);
  }, [content, viewMode]);

  const applyFormat = useCallback((prefix: string, suffix: string, placeholder: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end   = el.selectionEnd;
    const selected = el.value.slice(start, end) || placeholder;
    const newValue = el.value.slice(0, start) + prefix + selected + suffix + el.value.slice(end);
    setContent(newValue);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    });
  }, []);

  const handleSave = async () => {
    if (!title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const tags = tagInput
        .split(",")
        .map(t => t.trim())
        .filter(Boolean);
      const updated = await updateNode(node.id, {
        title: title.trim(),
        content,
        tags,
        // Don't send node_type for special types managed by other APIs
        ...(!READONLY_TYPES.has(node.node_type) ? { node_type: nodeType } : {}),
      });
      onSaved(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al guardar");
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onCancel();
    if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); void handleSave(); }
  };

  return (
    <div className="exp-edit-panel" onKeyDown={handleKeyDown}>
      <div className="exp-edit-toolbar">
        <span className="exp-edit-label">Editando</span>
        <div className="exp-edit-actions">
          <button className="exp-edit-btn exp-edit-btn--cancel" onClick={onCancel} disabled={saving}>
            Cancelar
          </button>
          <button className="exp-edit-btn exp-edit-btn--save" onClick={() => void handleSave()} disabled={saving}>
            {saving ? "Guardando…" : "Guardar"}
          </button>
        </div>
      </div>

      {error && <div className="exp-edit-error">⚠ {error}</div>}

      <div className="exp-edit-form">
        {/* Title */}
        <div className="exp-edit-field">
          <label className="exp-edit-field-label">Título</label>
          <input
            className="exp-edit-title-input"
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder="Título del nodo…"
            autoFocus
          />
        </div>

        {/* Type — hidden for task/daily since they're managed by other APIs */}
        {!READONLY_TYPES.has(node.node_type) && (
          <div className="exp-edit-field exp-edit-field--row">
            <label className="exp-edit-field-label">Tipo</label>
            <select
              className="exp-edit-select"
              value={nodeType}
              onChange={e => setNodeType(e.target.value as NodeType)}
            >
              {EDITABLE_TYPES.map(t => (
                <option key={t} value={t}>{icon(t)} {t}</option>
              ))}
            </select>
          </div>
        )}

        {/* Tags */}
        <div className="exp-edit-field">
          <label className="exp-edit-field-label">Tags <span className="exp-edit-hint">(separados por coma)</span></label>
          <input
            className="exp-edit-tags-input"
            value={tagInput}
            onChange={e => setTagInput(e.target.value)}
            placeholder="ej: rust, backend, idea…"
          />
        </div>

        {/* Content */}
        <div className="exp-edit-field exp-edit-field--grow">
          <div className="exp-editor-header">
            <label className="exp-edit-field-label">
              Contenido <span className="exp-edit-hint">(Ctrl+S guardar)</span>
            </label>
            <div className="exp-format-bar">
              {EDIT_TOOLBAR.map(a => (
                <button
                  key={a.label}
                  className="exp-fmt-btn"
                  title={a.title}
                  onMouseDown={e => { e.preventDefault(); applyFormat(a.prefix, a.suffix, a.ph); }}
                >{a.label}</button>
              ))}
              <span className="exp-fmt-sep" />
              <div className="exp-view-toggle">
                <button
                  className={`exp-view-btn${viewMode === "editor" ? " exp-view-btn--active" : ""}`}
                  onClick={() => setViewMode("editor")}
                  title="Solo editor"
                >✎</button>
                <button
                  className={`exp-view-btn${viewMode === "split" ? " exp-view-btn--active" : ""}`}
                  onClick={() => setViewMode("split")}
                  title="Split"
                >⧉</button>
                <button
                  className={`exp-view-btn${viewMode === "preview" ? " exp-view-btn--active" : ""}`}
                  onClick={() => setViewMode("preview")}
                  title="Preview"
                >◉</button>
              </div>
            </div>
          </div>

          <div className={`exp-editor-area exp-editor-area--${viewMode}`}>
            {viewMode !== "preview" && (
              <div className="exp-editor-pane">
                <textarea
                  ref={textareaRef}
                  className="exp-editor-textarea"
                  value={content}
                  onChange={e => setContent(e.target.value)}
                  placeholder="Contenido en Markdown…"
                />
              </div>
            )}
            {viewMode !== "editor" && (
              <div className="exp-editor-pane exp-editor-pane--preview">
                <div className="exp-editor-preview exp-markdown">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw]}>
                    {viewMode === "split" ? debouncedContent : content}
                  </ReactMarkdown>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ContentPanel — read view + edit toggle
// ---------------------------------------------------------------------------

function ContentPanel({ nodeId, onOpenNode }: {
  nodeId: string | null;
  onOpenNode?: (id: string) => void;
}) {
  const [node,    setNode]    = useState<KnowledgeNode | null>(null);
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setEditing(false);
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

  if (editing) {
    return (
      <EditPanel
        node={node}
        onSaved={updated => { setNode(updated); setEditing(false); }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const hasContent = Boolean(node.content?.trim());
  const visibleTags = node.tags.filter(t => !t.startsWith("__"));

  return (
    <div className="exp-content">
      <div className="exp-content-header">
        <div className="exp-content-header-top">
          <span className="exp-content-icon">{icon(node.node_type)}</span>
          <h2 className="exp-content-title">{node.title}</h2>
          <div className="exp-content-header-actions">
            {onOpenNode && (
              <button className="exp-open-btn exp-open-btn--secondary" onClick={() => onOpenNode(node.id)} title="Abrir en editor completo">
                ↗ Abrir
              </button>
            )}
            <button className="exp-open-btn" onClick={() => setEditing(true)} title="Editar nodo (o doble clic en el contenido)">
              ✏ Editar
            </button>
          </div>
        </div>
        <div className="exp-content-meta">
          <span className="exp-content-type">{node.node_type}</span>
          {visibleTags.map(t => (
            <span key={t} className="exp-content-tag">{t}</span>
          ))}
        </div>
      </div>

      <div
        className="exp-content-body"
        onDoubleClick={() => setEditing(true)}
        title="Doble clic para editar"
      >
        {hasContent ? (
          <div className="exp-markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw]}>
              {node.content}
            </ReactMarkdown>
          </div>
        ) : (
          <div className="exp-content-empty">
            <span className="exp-content-empty-hint">Sin contenido · doble clic o ✏ Editar para agregar</span>
          </div>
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
  const [panelWidth,  setPanelWidth]  = useState(240);
  const [ctxMenu,     setCtxMenu]     = useState<CtxMenu | null>(null);
  const [inlineOp,    setInlineOp]    = useState<InlineOp | null>(null);

  const dragging     = useRef(false);
  const startX       = useRef(0);
  const startW       = useRef(0);
  const rootRef      = useRef<HTMLDivElement>(null);
  const treePanelRef = useRef<HTMLDivElement>(null);

  // ── Tree loading ───────────────────────────────────────────────────────────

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

  // ── Inline operations ──────────────────────────────────────────────────────

  const startAddChild = useCallback((parentId: string, nodeType: NodeType = "atomic") => {
    setInlineOp({ kind: "create", parentId, value: "", nodeType });
    setCtxMenu(null);
  }, []);

  const startAddRoot = useCallback(() => {
    if (!tree) return;
    setInlineOp({ kind: "create", parentId: tree.id, value: "", nodeType: "atomic" });
  }, [tree]);

  const startRename = useCallback((node: KnowledgeTreeNode) => {
    setInlineOp({ kind: "rename", nodeId: node.id, value: node.title });
    setCtxMenu(null);
  }, []);

  const handleDelete = useCallback(async (node: KnowledgeTreeNode) => {
    setCtxMenu(null);

    // BFS to collect ALL descendant IDs at any depth
    const allIds: string[] = [node.id];
    let frontier: string[] = [node.id];
    while (frontier.length > 0) {
      const nextFrontier: string[] = [];
      await Promise.all(frontier.map(async parentId => {
        try {
          const sub = await getSubtree(parentId, 1);
          for (const child of sub.children) {
            allIds.push(child.id);
            nextFrontier.push(child.id);
          }
        } catch { /* skip */ }
      }));
      frontier = nextFrontier;
    }

    const childCount = allIds.length - 1;

    const doDelete = async () => {
      const results = await Promise.allSettled(allIds.map(id => archiveNode(id)));
      const failed = results.filter(r => r.status === "rejected").length;
      if (allIds.includes(selectedId ?? "")) setSelectedId(null);
      void loadTree();
      if (failed > 0) {
        globalConfirm({
          title: "Eliminación parcial",
          message: `${allIds.length - failed} nodo(s) eliminados, ${failed} fallaron y pueden haber quedado huérfanos.`,
          confirmLabel: "OK",
          danger: false,
          onConfirm: () => {},
        });
      }
    };

    globalConfirm({
      title: "Eliminar nodo",
      message: childCount > 0
        ? `¿Eliminar "${node.title}" y sus ${childCount} nodo(s) hijo(s)? Se eliminarán ${allIds.length} nodos en total. Esta acción no se puede deshacer.`
        : `¿Eliminar "${node.title}"? Esta acción no se puede deshacer.`,
      confirmLabel: "Eliminar",
      danger: true,
      onConfirm: () => { void doDelete(); },
    });
  }, [selectedId, loadTree]);

  const handleInlineConfirm = useCallback(async () => {
    if (!inlineOp) return;

    if (inlineOp.kind === "rename") {
      const newTitle = inlineOp.value.trim();
      if (newTitle) {
        try {
          await updateNode(inlineOp.nodeId, { title: newTitle });
          void loadTree();
        } catch (e) {
          globalConfirm({ title: "Error al renombrar", message: e instanceof Error ? e.message : String(e), confirmLabel: "OK", danger: false, onConfirm: () => {} });
        }
      }
      setInlineOp(null);
    }

    if (inlineOp.kind === "create") {
      const title = inlineOp.value.trim();
      if (title) {
        try {
          const created = await createNode({
            title,
            node_type: inlineOp.nodeType,
            parent_id: inlineOp.parentId ?? undefined,
          });
          setInlineOp(null);
          void loadTree();
          setSelectedId(created.id);
        } catch (e) {
          globalConfirm({ title: "Error al crear nodo", message: e instanceof Error ? e.message : String(e), confirmLabel: "OK", danger: false, onConfirm: () => {} });
        }
      } else {
        setInlineOp(null);
      }
    }
  }, [inlineOp, loadTree]);

  const handleInlineCancel = useCallback(() => setInlineOp(null), []);

  // ── Context menu ───────────────────────────────────────────────────────────

  const openCtxMenu = useCallback((rowRect: DOMRect, node: KnowledgeTreeNode) => {
    const rootRect  = rootRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const treeRect  = treePanelRef.current?.getBoundingClientRect() ?? rowRect;
    const menuW     = 200;
    const menuH     = 260;
    const rootW     = rootRef.current?.offsetWidth ?? window.innerWidth;
    const rootH     = rootRef.current?.offsetHeight ?? window.innerHeight;

    // Position relative to .exp-root (which is position:relative)
    const treeRightRel = treeRect.right - rootRect.left;
    const rowTopRel    = rowRect.top    - rootRect.top;

    const left = treeRightRel + menuW <= rootW
      ? treeRightRel + 4
      : treeRightRel - menuW - treeRect.width - 4;
    const top  = Math.min(rowTopRel, rootH - menuH);

    setCtxMenu({ left, top, node });
  }, []);

  // ── Resizable divider ──────────────────────────────────────────────────────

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
    window.addEventListener("mouseup",  onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup",  onUp);
    };
  }, []);

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div ref={rootRef} className="exp-root">
      {/* ── Tree panel ──────────────────────────────────────────────────── */}
      <div ref={treePanelRef} className="exp-tree" style={{ width: panelWidth }}>
        <div className="exp-tree-header">
          <span className="exp-tree-title">Explorador</span>
          <div className="exp-tree-header-actions">
            <button
              className="exp-tree-action-btn"
              onClick={startAddRoot}
              title="Nuevo nodo"
            >+</button>
            <button
              className="exp-tree-action-btn"
              onClick={() => void loadTree()}
              title="Actualizar"
            >↺</button>
          </div>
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
              onCtxMenu={openCtxMenu}
              inlineOp={inlineOp}
              onInlineChange={v => setInlineOp(op => op ? { ...op, value: v } : op)}
              onInlineTypeChange={t => setInlineOp(op => op?.kind === "create" ? { ...op, nodeType: t } : op)}
              onInlineConfirm={handleInlineConfirm}
              onInlineCancel={handleInlineCancel}
            />
          )}
        </div>
      </div>

      {/* ── Resizable divider ───────────────────────────────────────────── */}
      <div className="exp-divider" onMouseDown={onDividerMouseDown} />

      {/* ── Content panel ───────────────────────────────────────────────── */}
      <div className="exp-content-panel">
        <ContentPanel nodeId={selectedId} onOpenNode={onOpenNode} />
      </div>

      {/* ── Context menu ────────────────────────────────────────────────── */}
      {ctxMenu && (
        <ContextMenu
          menu={ctxMenu}
          onClose={() => setCtxMenu(null)}
          onAddChild={type => { startAddChild(ctxMenu.node.id, type); setCtxMenu(null); }}
          onRename={() => { startRename(ctxMenu.node); setCtxMenu(null); }}
          onDelete={() => { void handleDelete(ctxMenu.node); setCtxMenu(null); }}
        />
      )}
    </div>
  );
}
