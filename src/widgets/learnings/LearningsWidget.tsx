import { useState } from "react";
import { useLearnings } from "./useLearnings";
import { useProjects } from "../../lib/hooks/useProjects";
import { CATEGORIES, CATEGORY_META } from "./types";
import type { AgentLearning, LearningCategory, LearningScope } from "./types";
import { confirm } from "../../hooks/useConfirm";
import "./LearningsWidget.css";

export function LearningsWidget() {
  const {
    visible, items, filterScope, filterCat,
    loading, error, activeProjectId,
    setScope, setCat, create, update, remove,
  } = useLearnings();
  const { items: projects } = useProjects();

  const projectMap = new Map(projects.map(p => [p.id, p]));
  const activeProject = activeProjectId ? projectMap.get(activeProjectId) : null;

  const [draft, setDraft]           = useState("");
  const [draftCat, setDraftCat]     = useState<LearningCategory>("convention");
  const [draftScope, setDraftScope] = useState<LearningScope>("global");
  const [draftProjectId, setDraftProjectId] = useState<string>("");
  const [editing, setEditing] = useState<string | null>(null);

  // When the active project changes, default new entries to scope="project"
  // and pre-select that project. The user can still switch to global.
  const effectiveScope = activeProject ? "project" : draftScope;
  const effectiveProjectId =
    activeProject ? activeProject.id :
    (draftScope === "project" ? draftProjectId : "");

  async function onCreate() {
    if (!draft.trim()) return;
    if (effectiveScope === "project" && !effectiveProjectId) return;
    await create({
      content:    draft.trim(),
      category:   draftCat,
      scope:      effectiveScope,
      project_id: effectiveScope === "project" ? effectiveProjectId : undefined,
    });
    setDraft("");
  }

  return (
    <div className="learnings-widget">
      {activeProject && (
        <div className="learnings-active-banner" style={{ borderColor: activeProject.color }}>
          <span className="learnings-active-dot" style={{ backgroundColor: activeProject.color }} />
          Filtrando por proyecto: <strong>{activeProject.name}</strong>
        </div>
      )}

      <div className="learnings-toolbar">
        <div className="learnings-filter-group">
          <button
            className={`learnings-chip ${filterScope === "all" ? "active" : ""}`}
            onClick={() => setScope("all")}
          >Todos</button>
          <button
            className={`learnings-chip ${filterScope === "global" ? "active" : ""}`}
            onClick={() => setScope("global")}
          >Globales</button>
          <button
            className={`learnings-chip ${filterScope === "project" ? "active" : ""}`}
            onClick={() => setScope("project")}
          >Proyecto</button>
        </div>

        <div className="learnings-filter-group">
          <button
            className={`learnings-chip ${filterCat === "all" ? "active" : ""}`}
            onClick={() => setCat("all")}
          >Todo</button>
          {CATEGORIES.map(c => (
            <button
              key={c.id}
              className={`learnings-chip ${filterCat === c.id ? "active" : ""}`}
              onClick={() => setCat(c.id)}
              style={{
                borderColor: filterCat === c.id ? CATEGORY_META[c.id].color : undefined,
                color:       filterCat === c.id ? CATEGORY_META[c.id].color : undefined,
              }}
            >{c.icon} {c.label}</button>
          ))}
        </div>
      </div>

      <div className="learnings-create">
        <textarea
          className="learnings-input"
          placeholder={activeProject
            ? `Nuevo aprendizaje en ${activeProject.name}…`
            : "Nuevo aprendizaje…"}
          value={draft}
          rows={2}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void onCreate(); }
          }}
        />
        <div className="learnings-create-row">
          <select
            value={draftCat}
            onChange={e => setDraftCat(e.target.value as LearningCategory)}
            className="learnings-select"
          >
            {CATEGORIES.map(c => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
          {!activeProject && (
            <>
              <select
                value={draftScope}
                onChange={e => setDraftScope(e.target.value as LearningScope)}
                className="learnings-select"
              >
                <option value="global">Global</option>
                <option value="project">Proyecto</option>
              </select>
              {draftScope === "project" && (
                <select
                  value={draftProjectId}
                  onChange={e => setDraftProjectId(e.target.value)}
                  className="learnings-select"
                >
                  <option value="">Selecciona un proyecto…</option>
                  {projects.filter(p => p.status === "active").map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              )}
            </>
          )}
          <button
            className="learnings-btn-primary"
            disabled={
              !draft.trim() ||
              (effectiveScope === "project" && !effectiveProjectId)
            }
            onClick={() => void onCreate()}
          >Guardar</button>
        </div>
      </div>

      {error && <div className="learnings-error" role="alert">{error}</div>}

      <div className="learnings-list">
        {loading && items.length === 0 && (
          <div className="learnings-empty">Cargando…</div>
        )}
        {!loading && visible.length === 0 && (
          <div className="learnings-empty">Sin aprendizajes que coincidan con el filtro.</div>
        )}
        {visible.map(item => (
          <LearningRow
            key={item.id}
            item={item}
            projectName={item.project_id ? projectMap.get(item.project_id)?.name : undefined}
            projectColor={item.project_id ? projectMap.get(item.project_id)?.color : undefined}
            allProjects={projects}
            editing={editing === item.id}
            onEditStart={() => setEditing(item.id)}
            onEditCancel={() => setEditing(null)}
            onSave={async patch => {
              await update(item.id, patch);
              setEditing(null);
            }}
            onDelete={() => confirm({
              title: "Eliminar aprendizaje",
              message: "¿Eliminar este aprendizaje? Esta acción no se puede deshacer.",
              confirmLabel: "Eliminar",
              danger: true,
              onConfirm: () => void remove(item.id),
            })}
          />
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

interface RowProps {
  item:         AgentLearning;
  projectName?: string;
  projectColor?: string;
  allProjects:  { id: string; name: string; status: string }[];
  editing:      boolean;
  onEditStart:  () => void;
  onEditCancel: () => void;
  onSave:       (patch: {
    content?: string;
    category?: LearningCategory;
    scope?: LearningScope;
    project_id?: string | null;
  }) => Promise<void> | void;
  onDelete:     () => void;
}

function LearningRow({
  item, projectName, projectColor, allProjects,
  editing, onEditStart, onEditCancel, onSave, onDelete,
}: RowProps) {
  const [content, setContent]     = useState(item.content);
  const [category, setCategory]   = useState<LearningCategory>(item.category);
  const [scope, setScope]         = useState<LearningScope>(item.scope);
  const [projectId, setProjectId] = useState(item.project_id ?? "");
  const meta = CATEGORY_META[item.category];

  if (editing) {
    return (
      <div className="learnings-row editing">
        <textarea
          className="learnings-input"
          rows={3}
          value={content}
          onChange={e => setContent(e.target.value)}
        />
        <div className="learnings-create-row">
          <select value={category} onChange={e => setCategory(e.target.value as LearningCategory)} className="learnings-select">
            {CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <select value={scope} onChange={e => setScope(e.target.value as LearningScope)} className="learnings-select">
            <option value="global">Global</option>
            <option value="project">Proyecto</option>
          </select>
          {scope === "project" && (
            <select
              value={projectId}
              onChange={e => setProjectId(e.target.value)}
              className="learnings-select"
            >
              <option value="">Selecciona un proyecto…</option>
              {allProjects.filter(p => p.status === "active").map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          )}
          <button
            className="learnings-btn-primary"
            disabled={scope === "project" && !projectId}
            onClick={() => void onSave({
              content,
              category,
              scope,
              project_id: scope === "project" ? projectId : null,
            })}
          >Guardar</button>
          <button className="learnings-btn-ghost" onClick={onEditCancel}>Cancelar</button>
        </div>
      </div>
    );
  }

  return (
    <div className="learnings-row">
      <div className="learnings-row-header">
        <span className="learnings-cat-badge" style={{ color: meta.color, borderColor: meta.color }}>
          {meta.label}
        </span>
        {item.scope === "global" ? (
          <span className="learnings-scope-badge">Global</span>
        ) : projectName ? (
          <span
            className="learnings-scope-badge"
            style={projectColor ? { color: projectColor, borderColor: projectColor } : undefined}
          >
            {projectName}
          </span>
        ) : (
          <span className="learnings-scope-badge orphan">Proyecto eliminado</span>
        )}
        <span className="learnings-agent">por {item.agent_name}</span>
        <div className="learnings-actions">
          <button className="learnings-btn-ghost" onClick={onEditStart}>Editar</button>
          <button className="learnings-btn-ghost danger" onClick={onDelete}>Eliminar</button>
        </div>
      </div>
      <div className="learnings-content">{item.content}</div>
    </div>
  );
}
