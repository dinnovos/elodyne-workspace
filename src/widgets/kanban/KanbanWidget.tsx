import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { confirm } from "../../hooks/useConfirm";
import {
  DndContext, DragOverlay, PointerSensor, useSensor, useSensors,
  useDroppable, closestCenter,
  type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext, useSortable, verticalListSortingStrategy, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useKanban } from "./useKanban";
import { useAgentPresence, type AgentSlot } from "../../canvas/sync/agentPresenceStore";
import {
  COLUMNS, PROJECT_COLORS, PRIORITY_META,
  type KanbanTask, type KanbanProject, type TaskStatus, type TaskPriority,
} from "./types";
import "./KanbanWidget.css";

const NARROW_BREAKPOINT = 520;

// ---------------------------------------------------------------------------
// Task detail modal
// ---------------------------------------------------------------------------

function TaskModal({
  task, projects, onClose, onUpdate, onDelete,
}: {
  task:     KanbanTask;
  projects: KanbanProject[];
  onClose:  () => void;
  onUpdate: (id: string, patch: Record<string, unknown>) => void;
  onDelete: (id: string) => void;
}) {
  const [title,       setTitle]       = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const [priority,    setPriority]    = useState<TaskPriority | "">(task.priority ?? "");
  const [dueDate,     setDueDate]     = useState(task.due_date ?? "");
  const [projectId,   setProjectId]   = useState<string>(task.project_id ?? "");
  const [dirty,       setDirty]       = useState(false);

  function mark() { setDirty(true); }

  function handleSave() {
    onUpdate(task.id, {
      title:       title.trim() || task.title,
      description: description.trim() || null,
      priority:    priority || null,
      due_date:    dueDate || null,
      project_id:  projectId || null,
    });
    onClose();
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target !== e.currentTarget) return;
    if (dirty) {
      confirm({
        title: "Cambios sin guardar",
        message: "¿Deseas guardar los cambios antes de cerrar?",
        confirmLabel: "Guardar",
        onConfirm: handleSave,
      });
    } else {
      onClose();
    }
  }

  return (
    <div className="km-backdrop" onClick={handleBackdrop}>
      <div className="km-modal" role="dialog" aria-modal="true" aria-label="Detalle de tarea" onClick={e => e.stopPropagation()}>
        <div className="km-modal-header">
          <input
            className="km-modal-title"
            value={title}
            onChange={e => { setTitle(e.target.value); mark(); }}
            placeholder="Título de la tarea"
          />
          <button className="km-modal-close" aria-label="Cerrar" onClick={onClose}>✕</button>
        </div>

        <div className="km-modal-body">
          {task.created_by === "agent" && (
            <div className="km-modal-attribution">
              <div className="km-modal-attribution-header">
                <span className="km-modal-attribution-badge">✦</span>
                <span className="km-modal-attribution-name">{task.created_by_name ?? "Agente IA"}</span>
                <span className="km-modal-attribution-sep">·</span>
                <span className="km-modal-attribution-date">
                  {new Date(task.created_at).toLocaleDateString("es", {
                    day: "numeric", month: "short", year: "numeric",
                  })}
                </span>
              </div>
              {task.agent_context && (
                <p className="km-modal-attribution-context">{task.agent_context}</p>
              )}
            </div>
          )}

          <div className="km-modal-field">
            <label className="km-modal-label">Descripción</label>
            <textarea
              className="km-modal-textarea"
              value={description}
              rows={5}
              onChange={e => { setDescription(e.target.value); mark(); }}
              placeholder="Agrega detalles, notas o contexto…"
            />
          </div>

          <div className="km-modal-row">
            <div className="km-modal-field">
              <label className="km-modal-label">Prioridad</label>
              <div className="km-priority-group">
                {(["low", "medium", "high"] as TaskPriority[]).map(p => {
                  const meta   = PRIORITY_META[p];
                  const active = priority === p;
                  return (
                    <button
                      key={p}
                      className={`km-priority-btn${active ? " km-priority-btn--active" : ""}`}
                      style={active ? { color: meta.color, background: meta.bg, borderColor: meta.color } : {}}
                      onClick={() => { setPriority(active ? "" : p); mark(); }}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="km-modal-field">
              <label className="km-modal-label">Fecha límite</label>
              <input
                type="date"
                className="km-modal-date"
                value={dueDate}
                onChange={e => { setDueDate(e.target.value); mark(); }}
              />
            </div>
          </div>

          {projects.length > 0 && (
            <div className="km-modal-field">
              <label className="km-modal-label">Proyecto</label>
              <select
                className="km-modal-select"
                value={projectId}
                onChange={e => { setProjectId(e.target.value); mark(); }}
              >
                <option value="">Sin proyecto</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="km-modal-footer">
          <button
            className="km-modal-delete"
            onClick={() => confirm({
              title: "Eliminar tarea",
              message: `¿Eliminar "${task.title}"? Esta acción no se puede deshacer.`,
              confirmLabel: "Eliminar",
              danger: true,
              onConfirm: () => { onDelete(task.id); onClose(); },
            })}
          >
            Eliminar
          </button>
          <div className="km-modal-footer-right">
            <button className="km-modal-cancel" onClick={onClose}>Cancelar</button>
            <button className="km-modal-save" onClick={handleSave} disabled={!dirty}>Guardar</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sortable card
// ---------------------------------------------------------------------------

function TaskCard({
  task, projects, onOpenModal, isOverlay = false, agentSlot,
}: {
  task:        KanbanTask;
  projects:    KanbanProject[];
  onOpenModal: (task: KanbanTask) => void;
  isOverlay?:  boolean;
  agentSlot?:  AgentSlot | null;
}) {
  const {
    attributes, listeners, setNodeRef,
    transform, transition, isDragging,
  } = useSortable({ id: task.id });

  const style: React.CSSProperties = isOverlay ? {} : {
    transform:  CSS.Transform.toString(transform),
    transition: isDragging ? undefined : transition,
  };

  const pm      = task.priority ? PRIORITY_META[task.priority] : null;
  const project = task.project_id ? projects.find(p => p.id === task.project_id) : null;
  const overdue = task.due_date && task.status !== "done" && new Date(task.due_date) < new Date();

  const hasProgress = agentSlot && Object.keys(agentSlot.progress).length > 0;
  const firstProgress = hasProgress
    ? Object.values(agentSlot!.progress)[0]
    : null;

  return (
    <div
      ref={isOverlay ? undefined : setNodeRef}
      style={style}
      className={[
        "km-card",
        `km-card--${task.status}`,
        isDragging  ? "km-card--dragging"  : "",
        isOverlay   ? "km-card--overlay"   : "",
        agentSlot   ? "km-card--agent"     : "",
      ].join(" ").trim()}
      {...(isOverlay ? {} : { ...listeners, ...attributes })}
      onClick={() => { if (!isDragging) onOpenModal(task); }}
    >
      {pm && <div className="km-card-stripe" style={{ background: pm.color }} />}

      <div className="km-card-body">
        <div className="km-card-title-row">
          <span className="km-card-title">{task.title}</span>
          {task.created_by === "agent" && (
            <span
              className="km-agent-badge"
              title={task.created_by_name ?? "Agente IA"}
            >✦</span>
          )}
        </div>

        {task.description && (
          <p className="km-card-desc">{task.description}</p>
        )}

        <div className="km-card-meta">
          {project && (
            <span className="km-card-project" style={{ color: project.color }}>
              <span className="km-card-project-dot" style={{ background: project.color }} />
              {project.name}
            </span>
          )}
          {task.due_date && (
            <span className={`km-card-due${overdue ? " km-card-due--overdue" : ""}`}>
              {formatDate(task.due_date)}
            </span>
          )}
          {pm && (
            <span className="km-card-priority" style={{ color: pm.color, background: pm.bg }}>
              {pm.label}
            </span>
          )}
        </div>

        {agentSlot && (
          <div className="km-card-agent-row">
            <span className={`km-card-agent-dot${agentSlot.isThinking ? " km-card-agent-dot--thinking" : ""}`} />
            <span className="km-card-agent-name">{agentSlot.agentName}</span>
            {agentSlot.thinkingTask && (
              <span className="km-card-agent-task">{agentSlot.thinkingTask}</span>
            )}
            {firstProgress && (
              <div
                className="km-card-agent-progress"
                style={{ "--pct": `${Math.round((firstProgress.current / firstProgress.total) * 100)}%` } as React.CSSProperties}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Droppable column (also serves as sortable context)
// ---------------------------------------------------------------------------

function KanbanColumn({
  col, tasks, totalTasks, projects, addingHere,
  onAddToggle, onAddConfirm, onOpenModal,
  newTitle, setNewTitle, agentSlots,
}: {
  col:          typeof COLUMNS[number];
  tasks:        KanbanTask[];
  totalTasks:   number;
  projects:     KanbanProject[];
  addingHere:   boolean;
  onAddToggle:  () => void;
  onAddConfirm: (title: string) => void;
  onOpenModal:  (task: KanbanTask) => void;
  newTitle:     string;
  setNewTitle:  (v: string) => void;
  agentSlots:   AgentSlot[];
}) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  const colPct   = totalTasks > 0 ? (tasks.length / totalTasks) * 100 : 0;
  const taskIds  = tasks.map(t => t.id);

  function handleAddKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onAddConfirm(newTitle); }
    if (e.key === "Escape") onAddToggle();
  }

  return (
    <div className={`km-col km-col--${col.id}${isOver ? " km-col--over" : ""}`}>
      <div className="km-col-header">
        <span className="km-col-icon">{col.icon}</span>
        <span className="km-col-title">{col.label}</span>
        <span className="km-col-count">{tasks.length}</span>
      </div>

      <div className="km-col-bar">
        <div className="km-col-bar-fill" style={{ width: `${colPct}%` }} />
      </div>

      <div ref={setNodeRef} className="km-col-cards">
        {/* Add button always at top */}
        {addingHere ? (
          <div className="km-add-form">
            <textarea
              className="km-add-input"
              placeholder="Título de la tarea…"
              value={newTitle}
              rows={2}
              autoFocus
              onChange={e => setNewTitle(e.target.value)}
              onKeyDown={handleAddKey}
            />
            <div className="km-add-actions">
              <button className="km-add-confirm" onClick={() => onAddConfirm(newTitle)}>Agregar</button>
              <button className="km-add-cancel" onClick={onAddToggle}>✕</button>
            </div>
          </div>
        ) : (
          <button className="km-add-btn" onClick={onAddToggle}>
            <span>+</span>
            <span>Tarea</span>
          </button>
        )}

        <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
          {tasks.map(task => {
            const slot = agentSlots.find(s => s.taskId === task.id) ?? null;
            return (
              <TaskCard key={task.id} task={task} projects={projects} onOpenModal={onOpenModal} agentSlot={slot} />
            );
          })}
        </SortableContext>

        {tasks.length === 0 && !addingHere && (
          <div className="km-empty">
            <span className="km-empty-icon">{col.emptyIcon}</span>
            <span className="km-empty-text">{col.emptyText}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Project edit modal
// ---------------------------------------------------------------------------

function ProjectEditModal({
  project, onClose, onSave,
}: {
  project: KanbanProject;
  onClose: () => void;
  onSave:  (patch: { name: string; description: string | null; color: string }) => void;
}) {
  const [name,        setName]        = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  const [color,       setColor]       = useState(project.color);

  const dirty = name.trim() !== project.name
    || (description.trim() || null) !== (project.description ?? null)
    || color !== project.color;

  function handleSave() {
    if (!name.trim()) return;
    onSave({
      name:        name.trim(),
      description: description.trim() || null,
      color,
    });
    onClose();
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target !== e.currentTarget) return;
    onClose();
  }

  return (
    <div className="km-backdrop" onClick={handleBackdrop}>
      <div className="km-modal km-modal--project" role="dialog" aria-modal="true" aria-label="Editar proyecto" onClick={e => e.stopPropagation()}>
        <div className="km-modal-header">
          <span className="km-modal-title-text">Editar proyecto</span>
          <button className="km-modal-close" aria-label="Cerrar" onClick={onClose}>✕</button>
        </div>

        <div className="km-modal-body">
          <div className="km-modal-field">
            <label className="km-modal-label">Nombre</label>
            <input
              className="km-modal-date"
              value={name}
              autoFocus
              onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleSave(); if (e.key === "Escape") onClose(); }}
              placeholder="Nombre del proyecto"
            />
          </div>

          <div className="km-modal-field">
            <label className="km-modal-label">Descripción</label>
            <textarea
              className="km-modal-textarea"
              value={description}
              rows={3}
              onChange={e => setDescription(e.target.value)}
              placeholder="Descripción opcional…"
            />
          </div>

          <div className="km-modal-field">
            <label className="km-modal-label">Color</label>
            <div className="km-color-picker">
              {PROJECT_COLORS.map(c => (
                <button
                  key={c}
                  className={`km-color-dot${c === color ? " km-color-dot--active" : ""}`}
                  style={{ background: c }}
                  aria-label={`Color ${c}`}
                  aria-pressed={c === color}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="km-modal-footer">
          <div />
          <div className="km-modal-footer-right">
            <button className="km-modal-cancel" onClick={onClose}>Cancelar</button>
            <button className="km-modal-save" onClick={handleSave} disabled={!dirty || !name.trim()}>
              Guardar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Project sidebar
// ---------------------------------------------------------------------------

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function pickFolder(): Promise<string | null> {
  if (!IS_TAURI) return null;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({ directory: true, multiple: false });
    return typeof result === "string" ? result : null;
  } catch {
    return null;
  }
}

function ProjectSidebar({
  projects, tasks, selectedId, onSelect, onCreate, onEdit, onDelete, onSetPath,
}: {
  projects:   KanbanProject[];
  tasks:      KanbanTask[];
  selectedId: string | null;
  onSelect:   (id: string | null) => void;
  onCreate:   (name: string, color: string) => void;
  onEdit:     (id: string, patch: { name: string; description: string | null; color: string }) => void;
  onDelete:   (id: string) => void;
  onSetPath:  (id: string, path: string | null) => void;
}) {
  const [showForm,      setShowForm]      = useState(false);
  const [newName,       setNewName]       = useState("");
  const [newColor,      setNewColor]      = useState(PROJECT_COLORS[0]);
  const [editingProject, setEditingProject] = useState<KanbanProject | null>(null);
  const [menuAnchor,    setMenuAnchor]    = useState<{ id: string; x: number; y: number } | null>(null);

  // Close menu on outside click
  useEffect(() => {
    if (!menuAnchor) return;
    const close = () => setMenuAnchor(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuAnchor]);

  function openMenu(e: React.MouseEvent<HTMLButtonElement>, pid: string) {
    e.stopPropagation();
    if (menuAnchor?.id === pid) { setMenuAnchor(null); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    setMenuAnchor({ id: pid, x: rect.right, y: rect.bottom });
  }

  async function handlePickPath(pid: string) {
    setMenuAnchor(null);
    const path = await pickFolder();
    if (path !== null) onSetPath(pid, path);
  }

  function handleCreate() {
    if (!newName.trim()) return;
    onCreate(newName.trim(), newColor);
    setNewName("");
    setNewColor(PROJECT_COLORS[0]);
    setShowForm(false);
  }

  function countFor(id: string | null) {
    if (id === null)           return tasks.length;
    if (id === "unassigned")   return tasks.filter(t => !t.project_id).length;
    return tasks.filter(t => t.project_id === id).length;
  }

  return (
    <div className="km-sidebar">
      <div className="km-sidebar-header">
        <span className="km-sidebar-title">Proyectos</span>
        <button className="km-sidebar-add" title="Nuevo proyecto" onClick={() => setShowForm(v => !v)}>+</button>
      </div>

      <div className="km-sidebar-nav">
        <button
          className={`km-nav-item${selectedId === null ? " km-nav-item--active" : ""}`}
          onClick={() => onSelect(null)}
        >
          <span className="km-nav-all-icon">≡</span>
          <span className="km-nav-label">Todas las tareas</span>
          <span className="km-nav-count">{countFor(null)}</span>
        </button>

        <button
          className={`km-nav-item${selectedId === "unassigned" ? " km-nav-item--active" : ""}`}
          onClick={() => onSelect("unassigned")}
        >
          <span className="km-nav-all-icon">·</span>
          <span className="km-nav-label">Sin proyecto</span>
          <span className="km-nav-count">{countFor("unassigned")}</span>
        </button>

        {projects.map(p => (
          <div key={p.id} className={`km-nav-item km-nav-item--project${selectedId === p.id ? " km-nav-item--active" : ""}`}>
            <button className="km-nav-project-btn" onClick={() => onSelect(p.id)}>
              <span className="km-nav-dot" style={{ background: p.color }} />
              <span
                className="km-nav-label"
                title={p.description ?? p.path ?? undefined}
              >
                {p.name}
                {p.path && <span className="km-nav-path-dot" title={p.path}>●</span>}
              </span>
              <span className="km-nav-count">{countFor(p.id)}</span>
            </button>

            {/* ⋮ context menu — rendered via portal to escape overflow:hidden */}
            <div className="km-nav-menu-wrap" onClick={e => e.stopPropagation()}>
              <button
                className="km-nav-menu-btn"
                title="Opciones"
                onClick={e => openMenu(e, p.id)}
              >
                ⋮
              </button>
            </div>
          </div>
        ))}
      </div>

      {showForm && (
        <div className="km-project-form">
          <input
            className="km-project-input"
            placeholder="Nombre del proyecto…"
            value={newName}
            autoFocus
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") handleCreate(); if (e.key === "Escape") setShowForm(false); }}
          />
          <div className="km-color-picker">
            {PROJECT_COLORS.map(c => (
              <button
                key={c}
                className={`km-color-dot${c === newColor ? " km-color-dot--active" : ""}`}
                style={{ background: c }}
                aria-label={`Color ${c}`}
                aria-pressed={c === newColor}
                onClick={() => setNewColor(c)}
              />
            ))}
          </div>
          <div className="km-project-form-actions">
            <button className="km-project-confirm" onClick={handleCreate}>Crear</button>
            <button className="km-project-cancel" onClick={() => setShowForm(false)}>Cancelar</button>
          </div>
        </div>
      )}

      {editingProject && (
        <ProjectEditModal
          project={editingProject}
          onClose={() => setEditingProject(null)}
          onSave={patch => onEdit(editingProject.id, patch)}
        />
      )}

      {/* Context menu portaled to body to escape overflow:hidden containers */}
      {menuAnchor && createPortal(
        (() => {
          const p = projects.find(pr => pr.id === menuAnchor.id);
          if (!p) return null;
          return (
            <div
              className="km-nav-menu"
              style={{ position: "fixed", left: menuAnchor.x, top: menuAnchor.y, zIndex: 99999 }}
              onPointerDown={e => e.stopPropagation()}
            >
              <button
                className="km-nav-menu-item"
                onClick={() => { setEditingProject(p); setMenuAnchor(null); }}
              >
                ✎ Editar proyecto
              </button>
              <button
                className="km-nav-menu-item"
                onClick={() => void handlePickPath(p.id)}
              >
                📁 {p.path ? "Cambiar carpeta" : "Vincular carpeta"}
              </button>
              {p.path && (
                <button
                  className="km-nav-menu-item"
                  onClick={() => { onSetPath(p.id, null); setMenuAnchor(null); }}
                >
                  ✕ Quitar ruta
                </button>
              )}
              <div className="km-nav-menu-sep" />
              <button
                className="km-nav-menu-item km-nav-menu-item--danger"
                onClick={() => confirm({
                  title: "Eliminar proyecto",
                  message: `¿Eliminar el proyecto? Se perderán todas sus tareas.`,
                  confirmLabel: "Eliminar",
                  danger: true,
                  onConfirm: () => { onDelete(p.id); setMenuAnchor(null); },
                })}
              >
                🗑 Eliminar proyecto
              </button>
            </div>
          );
        })(),
        document.body,
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main widget
// ---------------------------------------------------------------------------

export function KanbanWidget({ id }: WidgetProps) {
  const kanban = useKanban();
  const allAgentSlots = useAgentPresence(s => s.agentSlots);

  const rootRef   = useRef<HTMLDivElement>(null);
  const agentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isNarrow,    setIsNarrow]    = useState(false);
  const [agentActive, setAgentActive] = useState(false);
  const [activeTab,   setActiveTab]   = useState<TaskStatus>("todo");
  const [modalTask,   setModalTask]   = useState<KanbanTask | null>(null);
  const [activeTask,  setActiveTask]  = useState<KanbanTask | null>(null);
  const [addingCol,   setAddingCol]   = useState<TaskStatus | null>(null);
  const [newTitle,    setNewTitle]    = useState("");

  // Local ordered tasks during drag — null means use server state
  const [localTasks, setLocalTasks] = useState<KanbanTask[] | null>(null);
  const displayTasks = localTasks ?? kanban.visibleTasks;

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setIsNarrow(entry.contentRect.width < NARROW_BREAKPOINT);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Flash a brief "agent active" indicator when the agent operates on kanban tasks.
  useEffect(() => {
    function handleAgentActivity(e: Event) {
      const p = (e as CustomEvent<{ action?: string } | undefined>).detail;
      if (!p?.action?.startsWith("kanban_")) return;
      if (agentTimerRef.current) clearTimeout(agentTimerRef.current);
      setAgentActive(true);
      agentTimerRef.current = setTimeout(() => {
        setAgentActive(false);
        agentTimerRef.current = null;
      }, 5_000);
    }
    window.addEventListener("elodyne:agent-activity", handleAgentActivity);
    return () => {
      window.removeEventListener("elodyne:agent-activity", handleAgentActivity);
      if (agentTimerRef.current) clearTimeout(agentTimerRef.current);
    };
  }, []);

  // Sync localTasks when server state changes (but not during drag)
  useEffect(() => {
    if (!activeTask) setLocalTasks(null);
  }, [kanban.visibleTasks, activeTask]);

  const totalCards = displayTasks.length;
  const doneCards  = displayTasks.filter(t => t.status === "done").length;
  const pctDone    = totalCards > 0 ? Math.round((doneCards / totalCards) * 100) : 0;

  useWidgetReport(id, {
    todo_count:  displayTasks.filter(t => t.status === "todo").length,
    doing_count: displayTasks.filter(t => t.status === "doing").length,
    done_count:  doneCards,
    total_tasks: totalCards,
    pct_done:    pctDone,
  });

  // Agent slots active in the selected project (or any project if no filter)
  const projectAgentSlots = Object.values(allAgentSlots).filter(slot => {
    if (!slot.isThinking && Object.keys(slot.progress).length === 0) return false;
    if (!kanban.selectedProjectId) return true;
    return slot.projectId === kanban.selectedProjectId;
  });

  function handleDragStart(event: DragStartEvent) {
    const task = kanban.visibleTasks.find(t => t.id === event.active.id);
    if (!task) return;
    setActiveTask(task);
    setLocalTasks([...kanban.visibleTasks]);
  }

  function handleDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over || !localTasks) return;

    const activeId = active.id as string;
    const overId   = over.id as string;
    if (activeId === overId) return;

    const activeTask = localTasks.find(t => t.id === activeId);
    if (!activeTask) return;

    // Is the target a column id or a task id?
    const overColumn = COLUMNS.find(c => c.id === overId);
    const overTask   = localTasks.find(t => t.id === overId);

    if (overColumn) {
      // Dropped over an empty column — move to that column, append at end
      if (activeTask.status === overColumn.id) return;
      setLocalTasks(prev => prev!.map(t =>
        t.id === activeId ? { ...t, status: overColumn.id } : t,
      ));
    } else if (overTask) {
      // Dropped over another task
      const targetStatus = overTask.status;

      if (activeTask.status === targetStatus) {
        // Same column: reorder
        const colTasks    = localTasks.filter(t => t.status === targetStatus);
        const activeIdx   = colTasks.findIndex(t => t.id === activeId);
        const overIdx     = colTasks.findIndex(t => t.id === overId);
        const reordered   = arrayMove(colTasks, activeIdx, overIdx);
        setLocalTasks(prev => {
          const others = prev!.filter(t => t.status !== targetStatus);
          return [...others, ...reordered];
        });
      } else {
        // Different column: move active to target column, insert before overTask
        const targetColTasks = localTasks.filter(t => t.status === targetStatus && t.id !== activeId);
        const overIdx        = targetColTasks.findIndex(t => t.id === overId);
        const movedTask      = { ...activeTask, status: targetStatus };
        targetColTasks.splice(overIdx, 0, movedTask);
        setLocalTasks(prev => {
          const others = prev!.filter(t => t.status !== targetStatus && t.id !== activeId);
          return [...others, ...targetColTasks];
        });
      }
    }
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveTask(null);
    const { active } = event;
    if (!localTasks) return;

    const activeId   = active.id as string;
    const original   = kanban.visibleTasks.find(t => t.id === activeId);
    const finalTask  = localTasks.find(t => t.id === activeId);
    if (!original || !finalTask) { setLocalTasks(null); return; }

    // Collect all affected columns and persist new order
    const affectedStatuses = new Set<TaskStatus>([original.status, finalTask.status]);
    const reorderItems: { id: string; position: number; status: TaskStatus }[] = [];

    for (const status of affectedStatuses) {
      localTasks
        .filter(t => t.status === status)
        .forEach((t, idx) => reorderItems.push({ id: t.id, position: idx, status }));
    }

    void kanban.reorderTasks(reorderItems);
    setLocalTasks(null);
  }

  function handleAddConfirm(status: TaskStatus, title: string) {
    if (!title.trim()) { setAddingCol(null); setNewTitle(""); return; }
    void kanban.createTask(title, status);
    setAddingCol(null);
    setNewTitle("");
  }

  const visibleColumns = isNarrow ? COLUMNS.filter(c => c.id === activeTab) : COLUMNS;
  const hasSidebar     = !isNarrow;

  return (
    <div className={`km-root${isNarrow ? " km-root--narrow" : ""}`} ref={rootRef}>

      {hasSidebar && (
        <ProjectSidebar
          projects={kanban.projects}
          tasks={kanban.tasks}
          selectedId={kanban.selectedProjectId}
          onSelect={kanban.selectProject}
          onCreate={(name, color) => void kanban.createProject(name, color)}
          onEdit={(pid, patch)    => void kanban.updateProject(pid, patch)}
          onDelete={(pid)         => void kanban.deleteProject(pid)}
          onSetPath={(pid, path)  => void kanban.updateProject(pid, { path })}
        />
      )}

      <div className="km-main">
        <div className="km-header">
          <span className="km-header-title">Tareas</span>
          {agentActive && projectAgentSlots.length === 0 && (
            <span className="km-agent-active" aria-label="Agente operando en el tablero">
              <span className="km-agent-active-dot" aria-hidden="true" />
              Agente
            </span>
          )}
          {projectAgentSlots.length > 0 && (
            <div className="km-agent-chips">
              {projectAgentSlots.map(slot => {
                const progVals = Object.values(slot.progress);
                const firstProg = progVals[0];
                const pct = firstProg
                  ? Math.round((firstProg.current / firstProg.total) * 100)
                  : null;
                return (
                  <span key={slot.agentId} className="km-agent-chip" title={slot.thinkingTask ?? slot.agentName}>
                    <span className={`km-agent-chip-dot${slot.isThinking ? " km-agent-chip-dot--thinking" : ""}`} />
                    <span className="km-agent-chip-name">{slot.agentName}</span>
                    {pct !== null && (
                      <span className="km-agent-chip-pct">{pct}%</span>
                    )}
                  </span>
                );
              })}
            </div>
          )}
          <div className="km-header-right">
            {totalCards > 0 && (
              <span className="km-global-stat">
                <span className="km-global-done">{doneCards}</span>
                <span className="km-global-sep">/</span>
                {totalCards}
              </span>
            )}
            <button
              className="km-header-add"
              title="Nueva tarea"
              onClick={() => setAddingCol(isNarrow ? activeTab : "todo")}
            >
              ＋
            </button>
          </div>
        </div>

        {projectAgentSlots.length > 0 && (() => {
          const allOps = projectAgentSlots.flatMap(s => Object.values(s.progress));
          if (allOps.length === 0) return null;
          const total   = allOps.reduce((acc, op) => acc + op.total,   0);
          const current = allOps.reduce((acc, op) => acc + op.current, 0);
          const pct = Math.round((current / total) * 100);
          return (
            <div className="km-agent-progress-track">
              <div className="km-agent-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          );
        })()}

        {totalCards > 0 && (
          <div className="km-progress-track">
            <div className="km-progress-fill" style={{ width: `${pctDone}%` }} />
          </div>
        )}

        {isNarrow && (
          <div className="km-tabs">
            {COLUMNS.map(col => {
              const count = displayTasks.filter(t => t.status === col.id).length;
              return (
                <button
                  key={col.id}
                  className={`km-tab km-tab--${col.id}${activeTab === col.id ? " km-tab--active" : ""}`}
                  onClick={() => setActiveTab(col.id)}
                >
                  <span>{col.icon}</span>
                  <span>{col.label}</span>
                  {count > 0 && <span className="km-tab-count">{count}</span>}
                </button>
              );
            })}
          </div>
        )}

        {kanban.loading && <div className="km-loading">Cargando…</div>}
        {kanban.error   && <div className="km-error" role="alert">{kanban.error}</div>}

        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragEnd={handleDragEnd}
        >
          <div className="km-board">
            {visibleColumns.map(col => {
              const colTasks = displayTasks
                .filter(t => t.status === col.id)
                .sort((a, b) => a.position - b.position);
              return (
                <KanbanColumn
                  key={col.id}
                  col={col}
                  tasks={colTasks}
                  totalTasks={totalCards}
                  projects={kanban.projects}
                  addingHere={addingCol === col.id}
                  onAddToggle={() => setAddingCol(v => v === col.id ? null : col.id)}
                  onAddConfirm={title => handleAddConfirm(col.id, title)}
                  onOpenModal={setModalTask}
                  newTitle={newTitle}
                  setNewTitle={setNewTitle}
                  agentSlots={projectAgentSlots}
                />
              );
            })}
          </div>

          {createPortal(
            <DragOverlay dropAnimation={{ duration: 180, easing: "ease" }}>
              {activeTask && (
                <TaskCard
                  task={activeTask}
                  projects={kanban.projects}
                  onOpenModal={() => {}}
                  isOverlay
                />
              )}
            </DragOverlay>,
            document.body,
          )}
        </DndContext>
      </div>

      {modalTask && (
        <TaskModal
          task={modalTask}
          projects={kanban.projects}
          onClose={() => setModalTask(null)}
          onUpdate={(tid, patch) => {
            void kanban.updateTask(tid, patch as Parameters<typeof kanban.updateTask>[1]);
            setModalTask(null);
          }}
          onDelete={tid => { void kanban.deleteTask(tid); setModalTask(null); }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("es", { day: "numeric", month: "short" });
}
