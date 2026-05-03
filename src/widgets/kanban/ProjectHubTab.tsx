import { useState, useEffect, useCallback, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useProjectKnowledge } from "./useProjectKnowledge";
import { createNode, updateNode } from "../knowledge/api";
import { useDesktopStore } from "../../canvas/layout/store";
import { SERVER_URL } from "../../config";
import type { KanbanProject } from "../../lib/types/project";
import "./ProjectHubTab.css";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface Props {
  project:      KanbanProject;
  onPathSaved?: (projectId: string) => void;
}

// ---------------------------------------------------------------------------
// ProjectHubTab — embedded knowledge-node editor for the project node.
// ---------------------------------------------------------------------------

export function ProjectHubTab({ project, onPathSaved }: Props) {
  const { projectNode, loading, refreshGraph } = useProjectKnowledge(project.id);

  const [mode,     setMode]     = useState<"preview" | "edit">("preview");
  const [title,    setTitle]    = useState("");
  const [content,  setContent]  = useState("");
  const [tagInput, setTagInput] = useState("");
  const [tags,     setTags]     = useState<string[]>([]);
  const [dirty,     setDirty]     = useState(false);
  const [saving,    setSaving]    = useState(false);
  const [creating,  setCreating]  = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Path field — project metadata (not knowledge node), always editable
  const [pathDraft,  setPathDraft]  = useState(project.path ?? "");
  const [pathSaving, setPathSaving] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Sync local state when node loads/changes
  useEffect(() => {
    if (projectNode) {
      setTitle(projectNode.title);
      setContent(projectNode.content ?? "");
      setTags(projectNode.tags ?? []);
      setDirty(false);
    }
  }, [projectNode?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync path when project changes
  useEffect(() => { setPathDraft(project.path ?? ""); }, [project.id, project.path]);

  const handleSavePath = useCallback(async () => {
    const p = pathDraft.trim();
    if (p === (project.path ?? "")) return;
    setPathSaving(true);
    try {
      await fetch(`${SERVER_URL}/api/v1/projects/${project.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ path: p || null }),
      });
      // Trigger agent setup so hooks and CLAUDE.md are written to the project directory.
      if (p) onPathSaved?.(project.id);
    } finally {
      setPathSaving(false);
    }
  }, [pathDraft, project.id, project.path, onPathSaved]);

  // Auto-focus textarea when switching to edit mode
  useEffect(() => {
    if (mode === "edit") {
      setTimeout(() => textareaRef.current?.focus(), 50);
    }
  }, [mode]);

  const handleSave = useCallback(async () => {
    if (!projectNode || !dirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await updateNode(projectNode.id, {
        title:   title.trim() || projectNode.title,
        content,
        tags,
      });
      setDirty(false);
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setSaving(false);
    }
  }, [projectNode, dirty, saving, title, content, tags]);

  const handleCreate = useCallback(async () => {
    setCreating(true);
    setSaveError(null);
    try {
      await createNode({
        title:      project.name,
        content:    "",
        node_type:  "project",
        project_id: project.id,
        tags:       ["proyecto"],
      });
      refreshGraph();
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setCreating(false);
    }
  }, [project.id, project.name, refreshGraph]);

  const handleOpenInKnowledge = useCallback(() => {
    if (!projectNode) return;
    const store = useDesktopStore.getState();
    const existing = store.widgets.find(w => w.type === "knowledge");
    if (existing) {
      store.bringToFront(existing.id);
      window.dispatchEvent(new CustomEvent("kg:open-node", { detail: { id: projectNode.id } }));
    } else {
      try { sessionStorage.setItem("kg:pending-open", projectNode.id); } catch { /* ignore */ }
      store.addWidget("knowledge", [200, 80], [860, 580], {});
    }
  }, [projectNode]);

  function addTag() {
    const t = tagInput.trim().replace(/^#/, "");
    if (!t || tags.includes(t)) return;
    const next = [...tags, t];
    setTags(next);
    setTagInput("");
    setDirty(true);
  }

  function removeTag(t: string) {
    setTags(prev => prev.filter(x => x !== t));
    setDirty(true);
  }

  // ── Loading ──────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="info-root">
        <div className="info-loading"><div className="info-spinner" /></div>
      </div>
    );
  }

  // ── Empty state: no knowledge node ───────────────────────────────────────
  if (!projectNode) {
    return (
      <div className="info-root">
        <div className="info-empty">
          <div className="info-empty-icon">
            <svg width="44" height="44" viewBox="0 0 44 44" fill="none">
              <circle cx="22" cy="22" r="21" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.2"/>
              <path d="M22 15v8M22 25v2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeOpacity="0.4"/>
            </svg>
          </div>
          <p className="info-empty-title">Sin nodo de conocimiento</p>
          <p className="info-empty-hint">
            Crea un nodo para documentar este proyecto —&nbsp;objetivos,
            decisiones, stack y notas importantes.
          </p>
          <button
            className="info-create-btn"
            onClick={() => void handleCreate()}
            disabled={creating}
          >
            {creating ? "Creando…" : "+ Crear nodo de conocimiento"}
          </button>
          <CreateError error={saveError} />
        </div>
      </div>
    );
  }

  // ── Node editor / preview ─────────────────────────────────────────────────
  const hasContent = content.trim().length > 0;

  return (
    <div className="info-root">
      {/* Toolbar */}
      <div className="info-toolbar">
        <div className="info-mode-group">
          <button
            className={`info-mode-btn${mode === "preview" ? " info-mode-btn--active" : ""}`}
            onClick={() => setMode("preview")}
          >
            Vista
          </button>
          <button
            className={`info-mode-btn${mode === "edit" ? " info-mode-btn--active" : ""}`}
            onClick={() => setMode("edit")}
          >
            Editar
          </button>
        </div>

        <span className="info-toolbar-spacer" />

        {dirty && (
          <button
            className="info-save-btn"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            {saving ? "Guardando…" : "Guardar"}
          </button>
        )}

        <button className="info-open-kg-btn" onClick={handleOpenInKnowledge} title="Abrir en Knowledge">
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
            <path d="M4.5 2H2a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V6.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
            <path d="M7 1h3v3M10 1L5.5 5.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Knowledge
        </button>
      </div>

      {/* Scrollable body */}
      <div className="info-body">

        {/* Project path — links this project to its filesystem directory for session tracking */}
        <div className="info-path-row">
          <span className="info-path-label">Ruta</span>
          <input
            className="info-path-input"
            value={pathDraft}
            onChange={e => setPathDraft(e.target.value)}
            onBlur={() => void handleSavePath()}
            onKeyDown={e => { if (e.key === "Enter") { e.currentTarget.blur(); } }}
            placeholder="D:\ruta\al\proyecto"
            disabled={pathSaving}
            spellCheck={false}
          />
          {project.path && (
            <button
              className="info-path-setup-btn"
              title="Escribir CLAUDE.md y hooks en el directorio del proyecto"
              disabled={pathSaving}
              onClick={() => onPathSaved?.(project.id)}
            >
              ⚡ Setup
            </button>
          )}
        </div>

        {/* Title */}
        {mode === "edit" ? (
          <input
            className="info-title"
            value={title}
            onChange={e => { setTitle(e.target.value); setDirty(true); }}
            placeholder="Sin título"
          />
        ) : (
          <h2 className="info-title-preview">{title || <em className="info-placeholder">Sin título</em>}</h2>
        )}

        {/* Tags */}
        <div className="info-tags">
          {tags.map(t => (
            <span key={t} className="info-tag">
              #{t}
              {mode === "edit" && (
                <button className="info-tag-remove" onClick={() => removeTag(t)}>×</button>
              )}
            </span>
          ))}
          {mode === "edit" && (
            <input
              className="info-tag-input"
              placeholder="+ tag"
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(); }
              }}
              onBlur={addTag}
            />
          )}
        </div>

        {/* Content */}
        {mode === "edit" ? (
          <textarea
            ref={textareaRef}
            className="info-content-editor"
            value={content}
            onChange={e => { setContent(e.target.value); setDirty(true); }}
            placeholder="Escribe aquí — objetivos, decisiones, stack, contexto del proyecto…&#10;&#10;Soporta Markdown."
          />
        ) : (
          <div className="info-content-preview">
            {hasContent ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {content}
              </ReactMarkdown>
            ) : (
              <p className="info-placeholder info-placeholder--hint">
                Sin contenido — haz clic en <strong>Editar</strong> para empezar.
              </p>
            )}
          </div>
        )}

      </div>

      {/* Footer meta */}
      <div className="info-footer">
        {saveError ? (
          <span className="info-meta" style={{ color: "var(--danger, #f87171)" }}>
            Error al guardar: {saveError}
          </span>
        ) : (
          <span className="info-meta">
            Actualizado {new Date(projectNode.updated_at).toLocaleDateString("es", {
              day: "numeric", month: "short", year: "numeric",
            })}
          </span>
        )}
      </div>
    </div>
  );
}

// Also show error on the empty state
function CreateError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p style={{ fontSize: 11, color: "var(--danger, #f87171)", margin: "4px 0 0" }}>
      {error}
    </p>
  );
}
