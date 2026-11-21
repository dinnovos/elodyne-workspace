import React, { useRef, useState, useEffect, useCallback, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { oneDark } from "react-syntax-highlighter/dist/esm/styles/prism";
import type { Components } from "react-markdown";
import type { KnowledgeNode, KnowledgeLink, NodeStatus, NodeType, RelationType } from "../types";
import {
  ALL_NODE_TYPES, ALL_RELATION_TYPES, NODE_TYPE_LABELS,
  RELATION_TYPE_LABELS, NODE_TYPE_COLORS,
} from "../types";
import { NodeTypeIcon } from "../NodeTypeIcon";
import type { Project } from "../../../lib/types/project";
import "./NodeView.css";
import { NodeStructureEditor } from "../components/NodeStructureEditor";

interface Props {
  node: KnowledgeNode | null;
  edges: KnowledgeLink[];
  backlinks: KnowledgeLink[];
  isLoading: boolean;
  isSaving: boolean;
  isEditMode: boolean;
  editTitle: string;
  editContent: string;
  editStatus: NodeStatus;
  editType: NodeType;
  editTags: string[];
  // link form
  isLinkFormOpen: boolean;
  linkQuery: string;
  linkResults: KnowledgeNode[];
  linkTargetId: string;
  linkTargetTitle: string;
  linkRelation: RelationType;
  // handlers
  onGoBack: () => void;
  onRevert: () => void;
  onEditTitle: (v: string) => void;
  onEditContent: (v: string) => void;
  onEditStatus: (v: NodeStatus) => void;
  onEditType: (v: NodeType) => void;
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onSave: () => void;
  onArchive: () => void;
  onOpenLinkForm: () => void;
  onCloseLinkForm: () => void;
  onSetLinkQuery: (q: string) => void;
  onSelectLinkTarget: (id: string, title: string) => void;
  onSetLinkRelation: (r: RelationType) => void;
  onSubmitLink: () => void;
  onDeleteLink: (linkId: string) => void;
  onSelectNode: (id: string) => void;
  // B5: tag autocomplete
  allGraphTags: string[];
  // B6: draft system
  onSaveDraft: (nodeId: string, title: string, content: string, tags: string[]) => void;
  onLoadDraft: (nodeId: string) => { nodeId: string; title: string; content: string; tags: string[]; timestamp: number } | null;
  onClearDraft: (nodeId: string) => void;
  onSetEditTags: (tags: string[]) => void;
  // Project linking
  projects: Project[];
  onUpdateProjectId: (projectId: string | null) => void;
  onOpenKanban?: (projectId: string) => void;
}

// ── YouTube helpers ───────────────────────────────────────────────────────────

function getYouTubeId(url: string): string | null {
  const patterns = [
    /youtube\.com\/watch\?v=([^&\s]+)/,
    /youtu\.be\/([^?&\s]+)/,
    /youtube\.com\/embed\/([^?&\s]+)/,
    /youtube\.com\/shorts\/([^?&\s]+)/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

function isYouTubeUrl(url: string): boolean {
  return getYouTubeId(url) !== null;
}

// ── B3: Word count helper ─────────────────────────────────────────────────────

function countWords(text: string): { words: number; chars: number } {
  const trimmed = text.trim();
  if (!trimmed) return { words: 0, chars: 0 };
  return { words: trimmed.split(/\s+/).length, chars: trimmed.length };
}

// ── Toolbar actions ───────────────────────────────────────────────────────────

interface ToolbarAction {
  label: string;
  title: string;
  prefix: string;
  suffix: string;
  placeholder: string;
  extraClass?: string;
  sep?: boolean;
}

const TOOLBAR_ACTIONS: ToolbarAction[] = [
  { label: "B",   title: "Negrita",      prefix: "**",   suffix: "**",     placeholder: "texto",  extraClass: "nv-toolbar-btn--bold" },
  { label: "I",   title: "Itálica",      prefix: "_",    suffix: "_",      placeholder: "texto",  extraClass: "nv-toolbar-btn--italic" },
  { label: "S",   title: "Tachado",      prefix: "~~",   suffix: "~~",     placeholder: "texto",  extraClass: "nv-toolbar-btn--strike" },
  { label: "H1",  title: "Encabezado 1", prefix: "# ",   suffix: "",       placeholder: "Título", sep: true },
  { label: "H2",  title: "Encabezado 2", prefix: "## ",  suffix: "",       placeholder: "Título" },
  { label: "H3",  title: "Encabezado 3", prefix: "### ", suffix: "",       placeholder: "Título" },
  { label: "❝",   title: "Cita",         prefix: "> ",   suffix: "",       placeholder: "cita",   sep: true },
  { label: "≡",   title: "Lista",        prefix: "- ",   suffix: "",       placeholder: "ítem" },
  { label: "</>", title: "Código",       prefix: "`",    suffix: "`",      placeholder: "código" },
  { label: "🔗",  title: "Link",         prefix: "[",    suffix: "](url)", placeholder: "texto" },
];

// ── Markdown components ───────────────────────────────────────────────────────

function useMarkdownComponents(): Components {
  return useMemo((): Components => ({
    code({ node: _n, className, children, ...rest }) {
      const match = /language-(\w+)/.exec(className ?? "");
      const isInline = !className;
      if (isInline) {
        return <code className="nv-md-inline-code" {...rest}>{children}</code>;
      }
      return (
        <SyntaxHighlighter
          style={oneDark}
          language={match?.[1] ?? "text"}
          PreTag="div"
          className="nv-md-code-block"
          customStyle={{ borderRadius: 7, fontSize: 12, margin: "8px 0" }}
        >
          {String(children).replace(/\n$/, "")}
        </SyntaxHighlighter>
      );
    },

    a({ href, children }) {
      if (!href) return <span>{children}</span>;
      const youtubeId = getYouTubeId(href);
      const childText = typeof children === "string" ? children : "";
      if (youtubeId && (childText === href || childText === "")) {
        return (
          <span className="nv-md-video-wrap">
            <iframe
              src={`https://www.youtube.com/embed/${youtubeId}`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="nv-md-video"
              title="YouTube video"
            />
          </span>
        );
      }
      return (
        <a
          href={href}
          className="nv-md-link"
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => { e.preventDefault(); window.open(href, "_blank"); }}
        >
          {children}
        </a>
      );
    },

    img({ src, alt }) {
      if (!src) return null;
      if (isYouTubeUrl(src)) {
        const id = getYouTubeId(src);
        return (
          <span className="nv-md-video-wrap">
            <iframe
              src={`https://www.youtube.com/embed/${id}`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="nv-md-video"
              title={alt ?? "YouTube video"}
            />
          </span>
        );
      }
      return (
        <span className="nv-md-img-wrap">
          <img src={src} alt={alt ?? ""} className="nv-md-img" loading="lazy" />
          {alt && <span className="nv-md-img-caption">{alt}</span>}
        </span>
      );
    },

    table({ children }) {
      return <div className="nv-md-table-wrap"><table className="nv-md-table">{children}</table></div>;
    },

    input({ type, checked }) {
      if (type === "checkbox") {
        return (
          <span className={`nv-md-checkbox ${checked ? "nv-md-checkbox--checked" : ""}`}>
            {checked ? "✓" : ""}
          </span>
        );
      }
      return null;
    },

    blockquote({ children }) {
      return <blockquote className="nv-md-blockquote">{children}</blockquote>;
    },

    h1({ children }) { return <h1 className="nv-md-h1">{children}</h1>; },
    h2({ children }) { return <h2 className="nv-md-h2">{children}</h2>; },
    h3({ children }) { return <h3 className="nv-md-h3">{children}</h3>; },

  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);
}

// ── Memoized markdown renderer ────────────────────────────────────────────────

const MarkdownPreview = React.memo(function MarkdownPreview({
  content,
  components,
}: {
  content: string;
  components: Components;
}) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {content}
    </ReactMarkdown>
  );
}, (prev, next) => prev.content === next.content);

// ── Component ─────────────────────────────────────────────────────────────────

export function NodeView({
  node, edges, backlinks, isLoading, isSaving, isEditMode,
  editTitle, editContent, editStatus, editType, editTags,
  isLinkFormOpen, linkQuery, linkResults, linkTargetId, linkTargetTitle, linkRelation,
  onGoBack, onRevert, onEditTitle, onEditContent, onEditStatus, onEditType,
  onAddTag, onRemoveTag, onSave, onArchive,
  onOpenLinkForm, onCloseLinkForm, onSetLinkQuery, onSelectLinkTarget,
  onSetLinkRelation, onSubmitLink, onDeleteLink, onSelectNode,
  allGraphTags,
  onSaveDraft, onLoadDraft, onClearDraft, onSetEditTags,
  projects, onUpdateProjectId, onOpenKanban,
}: Props) {
  const [tagInput, setTagInput]             = useState("");
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [localProjectId, setLocalProjectId] = useState(node?.project_id ?? "");

  useEffect(() => {
    setLocalProjectId(node?.project_id ?? "");
  }, [node?.id, node?.project_id]);
  // B1: three-mode view toggle
  const [viewMode, setViewMode]             = useState<"editor" | "preview" | "split">("preview");
  const [linksOpen, setLinksOpen]           = useState(false);
  const tagInputRef  = useRef<HTMLInputElement>(null);
  const textareaRef  = useRef<HTMLTextAreaElement>(null);
  const mdComponents = useMarkdownComponents();

  // B4: copy wikilink toast
  const [copyToast, setCopyToast]           = useState(false);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // B5: tag autocomplete
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [tagSuggestIdx, setTagSuggestIdx]   = useState(-1);
  const tagDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Debounced content for split-mode preview — avoids re-parsing on every keystroke
  const [debouncedContent, setDebouncedContent] = useState(editContent);
  useEffect(() => {
    if (viewMode !== "split") return;
    const t = setTimeout(() => setDebouncedContent(editContent), 250);
    return () => clearTimeout(t);
  }, [editContent, viewMode]);

  // B6: draft system
  const [draftBanner, setDraftBanner]       = useState(false);
  const [lastDraftSave, setLastDraftSave]   = useState<number | null>(null);
  const [draftTimeAgo, setDraftTimeAgo]     = useState("");
  const draftDataRef = useRef({ editTitle, editContent, editTags });

  // Keep draftDataRef current on every render (no effect needed)
  draftDataRef.current = { editTitle, editContent, editTags };

  // When a new node loads, start in preview mode
  useEffect(() => {
    setViewMode("preview");
    setLinksOpen(false);
    setConfirmArchive(false);
  }, [node?.id]);

  // Ctrl+S to save
  useEffect(() => {
    if (!isEditMode) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (!isSaving) onSave();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isEditMode, isSaving, onSave]);

  // Cleanup toast timeout on unmount
  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  // B2: unsaved changes indicator
  const hasUnsavedChanges = useMemo(() => {
    if (!node) return false;
    const tagsMatch = [...editTags].sort().join(",") === [...node.tags].sort().join(",");
    return (
      editTitle !== node.title ||
      editContent !== (node.content ?? "") ||
      !tagsMatch
    );
  }, [editTitle, editContent, editTags, node]);

  // B3: word count
  const wordCount = useMemo(() => countWords(editContent), [editContent]);

  const applyFormat = useCallback((prefix: string, suffix: string, placeholder: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end   = el.selectionEnd;
    const selected = el.value.slice(start, end) || placeholder;
    const newValue = el.value.slice(0, start) + prefix + selected + suffix + el.value.slice(end);
    onEditContent(newValue);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    });
  }, [onEditContent]);

  // B4: copy wikilink
  const handleCopyWikilink = useCallback(async () => {
    if (!node) return;
    const wikilink = `[[${node.title}]]`;
    try {
      await navigator.clipboard.writeText(wikilink);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      setCopyToast(true);
      toastTimeoutRef.current = setTimeout(() => setCopyToast(false), 2000);
    } catch {
      // clipboard unavailable
    }
  }, [node]);

  // B5: tag autocomplete input handler
  const handleTagInputChange = useCallback((value: string) => {
    setTagInput(value);
    setTagSuggestIdx(-1);
    if (tagDebounceRef.current) clearTimeout(tagDebounceRef.current);
    if (!value.trim()) { setTagSuggestions([]); return; }
    tagDebounceRef.current = setTimeout(() => {
      const q = value.trim().toLowerCase().replace(/^#/, "");
      const matches = allGraphTags
        .filter(t => t.toLowerCase().includes(q) && !editTags.includes(t))
        .slice(0, 8);
      setTagSuggestions(matches);
    }, 150);
  }, [allGraphTags, editTags]);

  // B5: tag key handler with arrow navigation
  const handleTagKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (tagSuggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setTagSuggestIdx(i => Math.min(i + 1, tagSuggestions.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setTagSuggestIdx(i => Math.max(i - 1, -1));
        return;
      }
      if (e.key === "Enter" && tagSuggestIdx >= 0) {
        e.preventDefault();
        onAddTag(tagSuggestions[tagSuggestIdx]);
        setTagInput("");
        setTagSuggestions([]);
        setTagSuggestIdx(-1);
        return;
      }
      if (e.key === "Escape") {
        setTagSuggestions([]);
        setTagSuggestIdx(-1);
        return;
      }
    }
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      if (tagInput.trim()) { onAddTag(tagInput.trim()); setTagInput(""); setTagSuggestions([]); }
    }
    if (e.key === "Escape") { setTagInput(""); tagInputRef.current?.blur(); }
  };

  // B6: check for draft when node opens
  useEffect(() => {
    if (!node) return;
    setDraftBanner(false);
    setLastDraftSave(null);
    const draft = onLoadDraft(node.id);
    if (!draft) return;
    const nodeUpdated = new Date(node.updated_at).getTime();
    if (!isNaN(nodeUpdated) && draft.timestamp > nodeUpdated) {
      setDraftBanner(true);
    } else {
      onClearDraft(node.id);
    }
  }, [node?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // B6: autosave draft every 20s when there are unsaved changes
  useEffect(() => {
    if (!node || !hasUnsavedChanges) return;
    const interval = setInterval(() => {
      const { editTitle: t, editContent: c, editTags: tags } = draftDataRef.current;
      onSaveDraft(node.id, t, c, tags);
      setLastDraftSave(Date.now());
    }, 20_000);
    return () => clearInterval(interval);
  }, [node?.id, hasUnsavedChanges]); // eslint-disable-line react-hooks/exhaustive-deps

  // B6: timeAgo ticker
  useEffect(() => {
    if (!lastDraftSave) { setDraftTimeAgo(""); return; }
    const tick = () => {
      const secs = Math.floor((Date.now() - lastDraftSave) / 1000);
      setDraftTimeAgo(secs < 60 ? `hace ${secs}s` : `hace ${Math.floor(secs / 60)}min`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [lastDraftSave]);

  // B6: restore draft callback
  const handleRestoreDraft = useCallback(() => {
    if (!node) return;
    const draft = onLoadDraft(node.id);
    if (!draft) return;
    onEditTitle(draft.title);
    onEditContent(draft.content);
    onSetEditTags(draft.tags);
    setDraftBanner(false);
    onClearDraft(node.id);
  }, [node, onLoadDraft, onEditTitle, onEditContent, onSetEditTags, onClearDraft]);

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleString("es", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });

  if (isLoading && !node) {
    return <div className="nv-loading"><span className="nv-spinner" /></div>;
  }
  if (!node) return null;

  const hasConnections = edges.length > 0 || backlinks.length > 0;
  const contentToShow  = isEditMode ? editContent : node.content;

  return (
    <div className="nv-root">

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <div className="nv-header">
        <button className="nv-back" onClick={onGoBack}>← Volver</button>

        {/* B6: draft indicator */}
        {lastDraftSave && (
          <span className="nv-draft-indicator">
            Borrador guardado {draftTimeAgo}
          </span>
        )}

        <div className="nv-header-actions">
          {/* B2: dirty state on save button */}
          <button
            className={`nv-btn nv-btn--primary${hasUnsavedChanges ? " nv-btn--dirty" : ""}`}
            onClick={onSave}
            disabled={isSaving}
          >
            {isSaving ? "Guardando…" : "✓ Guardar"}
          </button>
          <button className="nv-btn" onClick={() => { onRevert(); setViewMode("preview"); }}>
            Descartar
          </button>
          {/* B4: copy wikilink button */}
          <button
            className="nv-btn nv-btn--ghost"
            onClick={() => void handleCopyWikilink()}
            title={node ? `Copiar [[${node.title}]]` : "Copiar enlace"}
          >
            🔗
          </button>
          {confirmArchive ? (
            <>
              <button className="nv-btn nv-btn--danger" onClick={onArchive} disabled={isSaving}>
                {isSaving ? "…" : "Confirmar"}
              </button>
              <button className="nv-btn" onClick={() => setConfirmArchive(false)}>No</button>
            </>
          ) : (
            <button
              className="nv-btn nv-btn--ghost"
              onClick={() => setConfirmArchive(true)}
              title="Archivar nodo"
            >🗑</button>
          )}
        </div>
      </div>

      <div className="nv-scroll">

        {/* B6: draft banner */}
        {draftBanner && node && (
          <div className="nv-draft-banner">
            <span>Hay un borrador guardado más reciente. ¿Restaurar?</span>
            <div className="nv-draft-banner-actions">
              <button className="nv-btn nv-btn--sm nv-btn--primary" onClick={handleRestoreDraft}>
                Restaurar
              </button>
              <button className="nv-btn nv-btn--sm" onClick={() => { setDraftBanner(false); onClearDraft(node.id); }}>
                Descartar
              </button>
            </div>
          </div>
        )}

        {/* ── Title ───────────────────────────────────────────────────────── */}
        {isEditMode ? (
          // B2: title wrap with unsaved dot
          <div className="nv-title-wrap">
            {hasUnsavedChanges && <span className="nv-unsaved-dot" title="Cambios sin guardar" />}
            <input
              className="nv-title-input"
              value={editTitle}
              onChange={e => onEditTitle(e.target.value)}
              placeholder="Título del nodo"
            />
          </div>
        ) : (
          <h2 className="nv-title">{node.title}</h2>
        )}

        {/* ── Meta ────────────────────────────────────────────────────────── */}
        <div className="nv-meta">
          {isEditMode ? (
            <>
              <select
                className="nv-select"
                value={editType}
                onChange={e => onEditType(e.target.value as NodeType)}
                disabled={editType === "project"}
              >
                {editType === "project" && <option value="project">{NODE_TYPE_LABELS["project"]}</option>}
                {/* Projects and modules are created from their own APIs, never by retyping a node. */}
                {ALL_NODE_TYPES.filter(t => t !== "project" && t !== "module").map(t => <option key={t} value={t}>{NODE_TYPE_LABELS[t]}</option>)}
              </select>
              <select className="nv-select" value={editStatus} onChange={e => onEditStatus(e.target.value as NodeStatus)}>
                <option value="active">Active</option>
                <option value="draft">Draft</option>
                <option value="archived">Archived</option>
              </select>
              {projects.length > 0 && (
                <select
                  className="nv-select nv-select--project"
                  value={localProjectId}
                  onChange={e => { setLocalProjectId(e.target.value); onUpdateProjectId(e.target.value || null); }}
                  title="Vincular a proyecto"
                >
                  <option value="">+ Proyecto</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              )}
              {node.node_type === "project" && node.project_id && onOpenKanban && (
                <button
                  className="nv-btn nv-btn--kanban"
                  title="Abrir proyecto en Kanban"
                  onClick={() => onOpenKanban(node.project_id!)}
                >
                  ⊞ Kanban
                </button>
              )}
            </>
          ) : (
            <>
              <span
                className="nv-type-badge"
                style={{ color: NODE_TYPE_COLORS[node.node_type], borderColor: NODE_TYPE_COLORS[node.node_type] + "44" }}
              >
                <NodeTypeIcon type={node.node_type} />
                {NODE_TYPE_LABELS[node.node_type]}
              </span>
              <span className={`nv-status nv-status--${node.status}`}>{node.status}</span>
              {projects.length > 0 && (
                <select
                  className="nv-select nv-select--project"
                  value={localProjectId}
                  onChange={e => { setLocalProjectId(e.target.value); onUpdateProjectId(e.target.value || null); }}
                  title="Vincular a proyecto"
                >
                  <option value="">+ Proyecto</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              )}
              {node.node_type === "project" && node.project_id && onOpenKanban && (
                <button
                  className="nv-btn nv-btn--kanban"
                  title="Abrir proyecto en Kanban"
                  onClick={() => onOpenKanban(node.project_id!)}
                >
                  ⊞ Kanban
                </button>
              )}
            </>
          )}
        </div>



        {/* ── Modules & author ────────────────────────────────────────────── */}
        <NodeStructureEditor node={node} />

        {/* ── Tags ────────────────────────────────────────────────────────── */}
        {(isEditMode || node.tags.length > 0) && (
          <div className="nv-tags">
            {(isEditMode ? editTags : node.tags).map(tag => (
              <span key={tag} className="nv-tag">
                #{tag}
                {isEditMode && (
                  <button className="nv-tag-remove" onClick={() => onRemoveTag(tag)}>✕</button>
                )}
              </span>
            ))}
            {/* B5: tag input with autocomplete */}
            {isEditMode && (
              <div className="nv-tag-input-wrap">
                <input
                  ref={tagInputRef}
                  className="nv-tag-input"
                  placeholder="+ tag"
                  value={tagInput}
                  onChange={e => handleTagInputChange(e.target.value)}
                  onKeyDown={handleTagKey}
                  onBlur={() => setTimeout(() => { setTagSuggestions([]); setTagSuggestIdx(-1); }, 150)}
                  autoComplete="off"
                />
                {tagSuggestions.length > 0 && (
                  <div className="nv-tag-suggestions">
                    {tagSuggestions.map((tag, idx) => (
                      <button
                        key={tag}
                        className={`nv-tag-suggest-item${idx === tagSuggestIdx ? " nv-tag-suggest-item--active" : ""}`}
                        onMouseDown={e => {
                          e.preventDefault();
                          onAddTag(tag);
                          setTagInput("");
                          setTagSuggestions([]);
                          setTagSuggestIdx(-1);
                        }}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Navigation chips ────────────────────────────────────────────── */}
        {hasConnections && (
          <div className="nv-nav-row">
            {backlinks.map(bl => (
              <button
                key={bl.id}
                className="nv-nav-chip nv-nav-chip--back"
                onClick={() => onSelectNode(bl.from_id)}
                title={`Backlink: ${bl.from_title ?? bl.from_id}`}
              >
                ←&nbsp;{bl.from_title ?? bl.from_id.slice(0, 12) + "…"}
              </button>
            ))}
            {edges.map(e => (
              <button
                key={e.id}
                className="nv-nav-chip nv-nav-chip--fwd"
                onClick={() => onSelectNode(e.to_id)}
                title={`${RELATION_TYPE_LABELS[e.relation_type as RelationType] ?? e.relation_type}: ${e.to_title ?? e.to_id}`}
              >
                {e.to_title ?? e.to_id.slice(0, 12) + "…"}&nbsp;→
              </button>
            ))}
          </div>
        )}

        {/* ── Decision details (rationale + alternatives considered) ────────── */}
        {node.node_type === "decision" && (
          <div className="nv-decision-panel">
            {node.status === "superseded" && (
              <p className="nv-decision-superseded">
                ⚠ Superseded — see this node's outgoing "Supersedes" link for the current decision.
              </p>
            )}
            {typeof node.properties.rationale === "string" && node.properties.rationale && (
              <div className="nv-decision-block">
                <span className="nv-decision-label">Rationale</span>
                <p className="nv-decision-text">{node.properties.rationale}</p>
              </div>
            )}
            {Array.isArray(node.properties.alternatives_considered) &&
              node.properties.alternatives_considered.length > 0 && (
                <div className="nv-decision-block">
                  <span className="nv-decision-label">Alternatives considered</span>
                  <ul className="nv-decision-list">
                    {(node.properties.alternatives_considered as unknown[]).map((alt, i) => (
                      <li key={i}>{String(alt)}</li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        )}

        {/* ── Content ─────────────────────────────────────────────────────── */}
        <div className="nv-section">
          {/* Toolbar — only in edit mode */}
          {isEditMode && (
            <div className="nv-editor-toolbar">
              <div className="nv-toolbar-left">
                {TOOLBAR_ACTIONS.map(action => (
                  <span key={action.label} style={{ display: "contents" }}>
                    {action.sep && <span className="nv-toolbar-sep" />}
                    <button
                      className={`nv-toolbar-btn${action.extraClass ? ` ${action.extraClass}` : ""}`}
                      title={action.title}
                      onMouseDown={e => { e.preventDefault(); applyFormat(action.prefix, action.suffix, action.placeholder); }}
                    >
                      {action.label}
                    </button>
                  </span>
                ))}
              </div>
              <div className="nv-toolbar-right">
                {/* B3: word count */}
                {viewMode !== "preview" && (
                  <span className="nv-word-count">
                    {wordCount.words} {wordCount.words === 1 ? "palabra" : "palabras"}
                    {" · "}
                    {wordCount.chars >= 1000
                      ? `${(wordCount.chars / 1000).toFixed(1)}k`
                      : wordCount.chars} chars
                  </span>
                )}
                {/* B1: segmented view toggle */}
                <div className="nv-view-toggle-group">
                  <button
                    className={`nv-view-toggle-btn${viewMode === "editor" ? " nv-view-toggle-btn--active" : ""}`}
                    onClick={() => setViewMode("editor")}
                    title="Editor"
                  >✎</button>
                  <button
                    className={`nv-view-toggle-btn${viewMode === "split" ? " nv-view-toggle-btn--active" : ""}`}
                    onClick={() => setViewMode("split")}
                    title="Split"
                  >⧉</button>
                  <button
                    className={`nv-view-toggle-btn${viewMode === "preview" ? " nv-view-toggle-btn--active" : ""}`}
                    onClick={() => setViewMode("preview")}
                    title="Preview"
                  >◉</button>
                </div>
              </div>
            </div>
          )}

          {/* B1: content area — three branches */}

          {/* Editor solo */}
          {isEditMode && viewMode === "editor" && (
            <textarea
              ref={textareaRef}
              className="nv-content-textarea"
              value={editContent}
              onChange={e => {
                onEditContent(e.target.value);
                const el = e.target;
                el.style.height = "auto";
                el.style.height = el.scrollHeight + "px";
              }}
              onKeyDown={e => {
                if (e.key === "Escape") { e.preventDefault(); onRevert(); setViewMode("preview"); }
              }}
              placeholder="Contenido en Markdown…"
              rows={12}
            />
          )}

          {/* Preview solo — when in edit+preview mode OR when not editing at all */}
          {(!isEditMode || viewMode === "preview") && (
            <div className={`nv-content-preview${isEditMode ? " nv-content-preview--editing" : ""}`}>
              {contentToShow ? (
                <MarkdownPreview content={contentToShow} components={mdComponents} />
              ) : (
                <p className="nv-content-empty">
                  {isEditMode
                    ? "Sin contenido aún. Usa ✎ Editor para agregar."
                    : "Sin contenido. Haz clic en ✎ Editar para agregar."}
                </p>
              )}
            </div>
          )}

          {/* Split */}
          {isEditMode && viewMode === "split" && (
            <div className="nv-split-container">
              <div className="nv-split-editor">
                <textarea
                  ref={textareaRef}
                  className="nv-content-textarea nv-content-textarea--split"
                  value={editContent}
                  onChange={e => onEditContent(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Escape") { e.preventDefault(); onRevert(); setViewMode("preview"); }
                  }}
                  placeholder="Contenido en Markdown…"
                />
              </div>
              <div className="nv-split-preview">
                <div className="nv-content-preview nv-content-preview--split">
                  {debouncedContent ? (
                    <MarkdownPreview content={debouncedContent} components={mdComponents} />
                  ) : (
                    <p className="nv-content-empty">Sin contenido aún.</p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── Connections management (collapsible) ────────────────────────── */}
        <div className="nv-connections">
          <button
            className="nv-connections-toggle"
            onClick={() => setLinksOpen(v => !v)}
          >
            <span>Conexiones ({edges.length + backlinks.length})</span>
            <span className={`nv-connections-chevron ${linksOpen ? "nv-connections-chevron--open" : ""}`}>▲</span>
          </button>

          {linksOpen && (
            <div className="nv-connections-body">
              {/* Add link form */}
              <div className="nv-connections-add">
                <button className="nv-add-link-btn" onClick={onOpenLinkForm}>+ Vincular nodo</button>
              </div>

              {isLinkFormOpen && (
                <div className="nv-link-form">
                  <div className="nv-link-form-top">
                    <input
                      className="nv-link-search"
                      placeholder="Filtrar por título..."
                      value={linkQuery}
                      onChange={e => onSetLinkQuery(e.target.value)}
                      autoFocus
                    />
                    <select
                      className="nv-select nv-select--sm"
                      value={linkRelation}
                      onChange={e => onSetLinkRelation(e.target.value as RelationType)}
                    >
                      {ALL_RELATION_TYPES.map(r => (
                        <option key={r} value={r}>{RELATION_TYPE_LABELS[r]}</option>
                      ))}
                    </select>
                    <button className="nv-btn nv-btn--sm" onClick={onCloseLinkForm}>✕</button>
                  </div>
                  <div className="nv-link-picker">
                    {linkResults.length === 0 && (
                      <p className="nv-link-picker-empty">Sin nodos disponibles</p>
                    )}
                    {linkResults.map(r => (
                      <button
                        key={r.id}
                        className={`nv-link-pick-item ${linkTargetId === r.id ? "nv-link-pick-item--selected" : ""}`}
                        onClick={() => onSelectLinkTarget(r.id, r.title)}
                      >
                        <NodeTypeIcon type={r.node_type} />
                        <span className="nv-link-pick-title">{r.title}</span>
                        {linkTargetId === r.id && <span className="nv-link-pick-check">✓</span>}
                      </button>
                    ))}
                  </div>
                  {linkTargetId && (
                    <div className="nv-link-form-confirm">
                      <span className="nv-link-target-badge">→ {linkTargetTitle}</span>
                      <button className="nv-btn nv-btn--primary nv-btn--sm" onClick={onSubmitLink} disabled={isSaving}>
                        {isSaving ? "…" : "Vincular"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Outgoing links */}
              {edges.length > 0 && (
                <div className="nv-links">
                  {edges.map(edge => (
                    <div key={edge.id} className="nv-link-item">
                      <span className="nv-link-relation">
                        {RELATION_TYPE_LABELS[edge.relation_type as RelationType] ?? edge.relation_type}
                      </span>
                      <button className="nv-link-target" onClick={() => onSelectNode(edge.to_id)}>
                        {edge.to_title ?? edge.to_id}
                      </button>
                      <button className="nv-link-delete" onClick={() => onDeleteLink(edge.id)} title="Eliminar">✕</button>
                    </div>
                  ))}
                </div>
              )}

              {/* Backlinks (read-only) */}
              {backlinks.length > 0 && (
                <div className="nv-links">
                  {backlinks.map(bl => (
                    <div key={bl.id} className="nv-link-item nv-link-item--backlink">
                      <span className="nv-link-relation">
                        ← {RELATION_TYPE_LABELS[bl.relation_type as RelationType] ?? bl.relation_type}
                      </span>
                      <button className="nv-link-target" onClick={() => onSelectNode(bl.from_id)}>
                        {bl.from_title ?? bl.from_id}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {edges.length === 0 && backlinks.length === 0 && !isLinkFormOpen && (
                <p className="nv-links-empty">Sin conexiones</p>
              )}
            </div>
          )}
        </div>

        {/* ── Timestamps ──────────────────────────────────────────────────── */}
        <div className="nv-timestamps">
          <span>Creado: {formatDate(node.created_at)}</span>
          <span>Actualizado: {formatDate(node.updated_at)}</span>
        </div>

      </div>

      {/* B4: copy toast */}
      {copyToast && (
        <div className="nv-copy-toast" role="status">
          ¡Copiado al portapapeles!
        </div>
      )}
    </div>
  );
}
