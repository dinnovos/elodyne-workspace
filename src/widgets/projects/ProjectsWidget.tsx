import { useState } from "react";
import { useProjects } from "../../lib/hooks/useProjects";
import { useActiveProject } from "../../lib/hooks/useActiveProject";
import { confirm } from "../../hooks/useConfirm";
import {
  PROJECT_COLORS, PROJECT_KIND_ICONS, PROJECT_KIND_LABELS,
} from "./types";
import type { Project, ProjectKind, ProjectStatus } from "./types";
import "./ProjectsWidget.css";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
async function pickFolder(): Promise<string | null> {
  if (!IS_TAURI) return window.prompt("Ruta del directorio:");
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, multiple: false });
  return typeof selected === "string" ? selected : null;
}

const KIND_OPTIONS: ProjectKind[]  = ["code", "personal", "other"];
const STATUS_OPTIONS: ProjectStatus[] = ["active", "archived"];

export function ProjectsWidget() {
  const { items, loading, error, create, update, remove } = useProjects();
  const [activeId, setActiveId] = useActiveProject();

  const [draftName, setDraftName] = useState("");
  const [draftKind, setDraftKind] = useState<ProjectKind>("code");
  const [draftPath, setDraftPath] = useState("");
  const [draftColor, setDraftColor] = useState(PROJECT_COLORS[0]);

  const [filterKind, setFilterKind]   = useState<ProjectKind | "all">("all");
  const [filterStatus, setFilterStatus] = useState<ProjectStatus | "all">("active");
  const [editing, setEditing] = useState<string | null>(null);

  const visible = items.filter(p => {
    if (filterKind   !== "all" && p.kind   !== filterKind)   return false;
    if (filterStatus !== "all" && p.status !== filterStatus) return false;
    return true;
  });

  async function onCreate() {
    if (!draftName.trim()) return;
    await create({
      name:  draftName.trim(),
      kind:  draftKind,
      color: draftColor,
      path:  draftKind === "code" && draftPath.trim() ? draftPath.trim() : undefined,
    });
    setDraftName("");
    setDraftPath("");
  }

  return (
    <div className="projects-widget">
      <div className="projects-toolbar">
        <div className="projects-filter-group">
          <button
            className={`projects-chip ${filterKind === "all" ? "active" : ""}`}
            onClick={() => setFilterKind("all")}
          >Todos</button>
          {KIND_OPTIONS.map(k => (
            <button
              key={k}
              className={`projects-chip ${filterKind === k ? "active" : ""}`}
              onClick={() => setFilterKind(k)}
            >{PROJECT_KIND_ICONS[k]} {PROJECT_KIND_LABELS[k]}</button>
          ))}
        </div>
        <div className="projects-filter-group">
          {STATUS_OPTIONS.map(s => (
            <button
              key={s}
              className={`projects-chip ${filterStatus === s ? "active" : ""}`}
              onClick={() => setFilterStatus(s)}
            >{s === "active" ? "Activos" : "Archivados"}</button>
          ))}
        </div>
      </div>

      <div className="projects-create">
        <input
          className="projects-input"
          placeholder="Nombre del proyecto"
          value={draftName}
          onChange={e => setDraftName(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") void onCreate(); }}
        />
        <div className="projects-create-row">
          <select
            className="projects-select"
            value={draftKind}
            onChange={e => setDraftKind(e.target.value as ProjectKind)}
          >
            {KIND_OPTIONS.map(k => (
              <option key={k} value={k}>{PROJECT_KIND_LABELS[k]}</option>
            ))}
          </select>
          {draftKind === "code" && (
            <div className="projects-path-row">
              <input
                className="projects-input"
                placeholder="Ruta (opcional)"
                value={draftPath}
                onChange={e => setDraftPath(e.target.value)}
              />
              <button
                type="button"
                className="projects-browse-btn"
                title="Seleccionar carpeta"
                onClick={async () => {
                  const p = await pickFolder();
                  if (p) setDraftPath(p);
                }}
              >📁</button>
            </div>
          )}
          <ColorPicker value={draftColor} onChange={setDraftColor} />
          <button
            className="projects-btn-primary"
            disabled={!draftName.trim()}
            onClick={() => void onCreate()}
          >Crear</button>
        </div>
      </div>

      {error && <div className="projects-error" role="alert">{error}</div>}

      <div className="projects-list">
        {loading && items.length === 0 && <div className="projects-empty">Cargando…</div>}
        {!loading && visible.length === 0 && (
          <div className="projects-empty">Sin proyectos en el filtro.</div>
        )}
        {visible.map(p => (
          <ProjectRow
            key={p.id}
            project={p}
            isActive={activeId === p.id}
            editing={editing === p.id}
            onActivate={() => setActiveId(activeId === p.id ? null : p.id)}
            onEditStart={() => setEditing(p.id)}
            onEditCancel={() => setEditing(null)}
            onSave={async patch => {
              await update(p.id, patch);
              setEditing(null);
            }}
            onDelete={() => confirm({
              title: "Eliminar proyecto",
              message: `¿Eliminar "${p.name}"? Esta acción no se puede deshacer.`,
              confirmLabel: "Eliminar",
              danger: true,
              onConfirm: () => {
                if (activeId === p.id) setActiveId(null);
                void remove(p.id);
              },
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
  project:      Project;
  isActive:     boolean;
  editing:      boolean;
  onActivate:   () => void;
  onEditStart:  () => void;
  onEditCancel: () => void;
  onSave:       (patch: {
    name?: string; color?: string; description?: string | null;
    path?: string | null; kind?: ProjectKind; status?: ProjectStatus;
  }) => Promise<void> | void;
  onDelete:     () => void;
}

function ProjectRow({
  project, isActive, editing,
  onActivate, onEditStart, onEditCancel, onSave, onDelete,
}: RowProps) {
  const [name, setName]       = useState(project.name);
  const [kind, setKind]       = useState<ProjectKind>(project.kind);
  const [color, setColor]     = useState(project.color);
  const [path, setPath]       = useState(project.path ?? "");
  const [status, setStatus]   = useState<ProjectStatus>(project.status);

  if (editing) {
    return (
      <div className="projects-row editing">
        <input className="projects-input" value={name} onChange={e => setName(e.target.value)} />
        <div className="projects-create-row">
          <select className="projects-select" value={kind} onChange={e => setKind(e.target.value as ProjectKind)}>
            {KIND_OPTIONS.map(k => <option key={k} value={k}>{PROJECT_KIND_LABELS[k]}</option>)}
          </select>
          <select className="projects-select" value={status} onChange={e => setStatus(e.target.value as ProjectStatus)}>
            {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s === "active" ? "Activo" : "Archivado"}</option>)}
          </select>
          {kind === "code" && (
            <div className="projects-path-row">
              <input
                className="projects-input"
                placeholder="Ruta"
                value={path}
                onChange={e => setPath(e.target.value)}
              />
              <button
                type="button"
                className="projects-browse-btn"
                title="Seleccionar carpeta"
                onClick={async () => {
                  const p = await pickFolder();
                  if (p) setPath(p);
                }}
              >📁</button>
            </div>
          )}
          <ColorPicker value={color} onChange={setColor} />
          <button
            className="projects-btn-primary"
            onClick={() => void onSave({
              name: name.trim() || undefined,
              kind, color, status,
              path: kind === "code" ? (path.trim() || null) : null,
            })}
          >Guardar</button>
          <button className="projects-btn-ghost" onClick={onEditCancel}>Cancelar</button>
        </div>
      </div>
    );
  }

  return (
    <div className={`projects-row ${isActive ? "is-active" : ""}`}>
      <button
        className="projects-color-dot"
        style={{ backgroundColor: project.color }}
        title={isActive ? "Quitar como proyecto activo" : "Marcar como activo"}
        onClick={onActivate}
      />
      <div className="projects-row-main">
        <div className="projects-row-title">
          <span>{project.name}</span>
          <span className="projects-kind-badge">
            {PROJECT_KIND_ICONS[project.kind]} {PROJECT_KIND_LABELS[project.kind]}
          </span>
          {project.status === "archived" && (
            <span className="projects-status-archived">archivado</span>
          )}
          {isActive && <span className="projects-active-badge">activo</span>}
        </div>
        {project.path && <div className="projects-row-path">{project.path}</div>}
      </div>
      <div className="projects-actions">
        <button className="projects-btn-ghost" onClick={onEditStart}>Editar</button>
        <button className="projects-btn-ghost danger" onClick={onDelete}>Eliminar</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Color picker
// ---------------------------------------------------------------------------

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="projects-colors">
      {PROJECT_COLORS.map(c => (
        <button
          key={c}
          className={`projects-color-swatch ${value === c ? "selected" : ""}`}
          style={{ backgroundColor: c }}
          aria-label={`Color ${c}`}
          aria-pressed={value === c}
          onClick={() => onChange(c)}
        />
      ))}
    </div>
  );
}
