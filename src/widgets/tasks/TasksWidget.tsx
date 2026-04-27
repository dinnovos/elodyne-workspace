import { useState, type KeyboardEvent } from "react";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useTasks } from "./useTasks";
import {
  TASK_COLUMNS, PRIORITY_META, PROJECT_COLORS,
  type Task, type TaskStatus, type TaskPriority, type Project, type UpdateTaskInput,
} from "./types";
import "./TasksWidget.css";

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

export function TasksWidget({ id }: WidgetProps) {
  const tasks = useTasks();
  const [showNewProject, setShowNewProject] = useState(false);

  const tasksByStatus = tasks.tasks.reduce<Record<string, number>>((acc, t) => {
    acc[t.status] = (acc[t.status] ?? 0) + 1;
    return acc;
  }, {});

  useWidgetReport(id, {
    active_project_id: tasks.selectedProjectId ?? null,
    projects: tasks.projects.map((p: { id: string; name: string }) => ({ id: p.id, name: p.name })),
    task_counts: tasksByStatus,
    total_tasks: tasks.tasks.length,
  });
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectColor, setNewProjectColor] = useState(PROJECT_COLORS[0]);
  const [detailTask, setDetailTask] = useState<Task | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  async function handleCreateProject() {
    if (!newProjectName.trim()) return;
    await tasks.createProject({ name: newProjectName.trim(), color: newProjectColor });
    setNewProjectName("");
    setNewProjectColor(PROJECT_COLORS[0]);
    setShowNewProject(false);
  }

  function handleProjectKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter")  void handleCreateProject();
    if (e.key === "Escape") { setShowNewProject(false); setNewProjectName(""); }
  }

  function handleUpdateTask(id: string, input: UpdateTaskInput) {
    void tasks.updateTask(id, input);
    if (detailTask?.id === id) setDetailTask(prev => prev ? { ...prev, ...input } as Task : null);
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const taskId = active.id as string;
    const newStatus = over.id as string;
    const task = tasks.tasks.find(t => t.id === taskId);
    if (task && task.status !== newStatus) {
      void tasks.moveTask(taskId, newStatus);
    }
  }

  return (
    <div className="tasks-root">
      {/* Sidebar */}
      <aside className="tasks-sidebar">
        <div className="tasks-sidebar-header">
          <span className="tasks-sidebar-title">Proyectos</span>
          <button className="tasks-sidebar-add" onClick={() => setShowNewProject(v => !v)} title="Nuevo proyecto">+</button>
        </div>

        {showNewProject && (
          <div className="tasks-new-project-form">
            <div className="tasks-color-row">
              {PROJECT_COLORS.map(c => (
                <button key={c}
                  className={`tasks-color-dot ${c === newProjectColor ? "tasks-color-dot--active" : ""}`}
                  style={{ background: c }}
                  onClick={() => setNewProjectColor(c)} />
              ))}
            </div>
            <input className="tasks-input" placeholder="Nombre del proyecto…"
              value={newProjectName} onChange={e => setNewProjectName(e.target.value)}
              onKeyDown={handleProjectKeyDown} autoFocus />
          </div>
        )}

        <nav className="tasks-nav">
          <button
            className={`tasks-nav-item ${tasks.selectedProjectId === null ? "tasks-nav-item--active" : ""}`}
            onClick={() => tasks.selectProject(null)}>
            <span className="tasks-nav-icon">≡</span>
            <span>Todas las tareas</span>
            <span className="tasks-nav-count">{tasks.tasks.length}</span>
          </button>
          <button
            className={`tasks-nav-item ${tasks.selectedProjectId === "unassigned" ? "tasks-nav-item--active" : ""}`}
            onClick={() => tasks.selectProject("unassigned")}>
            <span className="tasks-nav-icon">·</span>
            <span>Sin proyecto</span>
          </button>

          {tasks.projects.length > 0 && <div className="tasks-nav-divider" />}

          {tasks.projects.map(p => (
            <ProjectNavItem key={p.id} project={p}
              active={tasks.selectedProjectId === p.id}
              taskCount={tasks.tasks.filter(t => t.projectId === p.id).length}
              onSelect={() => tasks.selectProject(p.id)}
              onDelete={() => void tasks.deleteProject(p.id)}
              onRename={name => void tasks.updateProject(p.id, { name })} />
          ))}
        </nav>
      </aside>

      {/* Board */}
      <main className="tasks-board">
        {tasks.loading ? (
          <div className="tasks-loader">Cargando…</div>
        ) : (
          <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
            <div className="tasks-columns">
              {(() => {
                const visibleTasks = tasks.selectedProjectId === "unassigned"
                  ? tasks.tasks.filter(t => !t.projectId)
                  : tasks.selectedProjectId
                    ? tasks.tasks.filter(t => t.projectId === tasks.selectedProjectId)
                    : tasks.tasks;
                return TASK_COLUMNS.map(col => {
                const colTasks = visibleTasks.filter(t => t.status === col.id);
                return (
                  <Column
                    key={col.id}
                    colId={col.id}
                    label={col.label}
                    tasks={colTasks}
                    onDelete={(id) => void tasks.deleteTask(id)}
                    onCreateTask={(title) => void tasks.createTask({ title, status: col.id as TaskStatus })}
                    onOpenDetail={setDetailTask}
                  />
                );
              });
              })()}
            </div>
          </DndContext>
        )}
      </main>

      {detailTask && (
        <TaskDetailModal
          task={detailTask}
          onClose={() => setDetailTask(null)}
          onUpdate={handleUpdateTask}
          onDelete={(id) => { void tasks.deleteTask(id); setDetailTask(null); }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProjectNavItem
// ---------------------------------------------------------------------------

function ProjectNavItem({ project, active, taskCount, onSelect, onDelete, onRename }: {
  project: Project; active: boolean; taskCount: number;
  onSelect: () => void; onDelete: () => void; onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter")  { onRename(name); setEditing(false); }
    if (e.key === "Escape") { setName(project.name); setEditing(false); }
  }

  return (
    <div className={`tasks-nav-item tasks-nav-project ${active ? "tasks-nav-item--active" : ""}`}>
      <button className="tasks-nav-project-btn" onClick={onSelect}>
        <span className="tasks-nav-dot" style={{ background: project.color }} />
        {editing ? (
          <input className="tasks-nav-edit" value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => { onRename(name); setEditing(false); }}
            autoFocus onClick={e => e.stopPropagation()} />
        ) : (
          <span className="tasks-nav-label" onDoubleClick={() => setEditing(true)}>{project.name}</span>
        )}
        <span className="tasks-nav-count">{taskCount}</span>
      </button>
      <button className="tasks-nav-delete" title="Eliminar"
        onClick={e => { e.stopPropagation(); onDelete(); }}>✕</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Column
// ---------------------------------------------------------------------------

function Column({ colId, label, tasks, onDelete, onCreateTask, onOpenDetail }: {
  colId: string; label: string; tasks: Task[];
  onDelete: (id: string) => void;
  onCreateTask: (title: string) => void;
  onOpenDetail: (task: Task) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: colId });
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");

  function handleAdd() {
    if (!newTitle.trim()) { setAdding(false); return; }
    onCreateTask(newTitle.trim());
    setNewTitle("");
    setAdding(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter")  handleAdd();
    if (e.key === "Escape") { setAdding(false); setNewTitle(""); }
  }

  return (
    <div
      ref={setNodeRef}
      className={`tasks-col tasks-col--${colId} ${isOver ? "tasks-col--drag-over" : ""}`}
    >
      <div className="tasks-col-header">
        <span className={`tasks-col-dot tasks-col-dot--${colId}`} />
        <span className="tasks-col-title">{label}</span>
        <span className="tasks-col-count">{tasks.length}</span>
      </div>

      <div className="tasks-cards">
        {tasks.map(task => (
          <TaskCard
            key={task.id}
            task={task}
            onDelete={onDelete}
            onOpenDetail={onOpenDetail}
          />
        ))}

        {adding ? (
          <div className="tasks-add-form">
            <input className="tasks-input" placeholder="Título de la tarea…"
              value={newTitle} onChange={e => setNewTitle(e.target.value)}
              onKeyDown={handleKeyDown} autoFocus />
            <div className="tasks-add-actions">
              <button className="tasks-add-confirm" onClick={handleAdd}>Agregar</button>
              <button className="tasks-add-cancel" onClick={() => { setAdding(false); setNewTitle(""); }}>✕</button>
            </div>
          </div>
        ) : (
          <button className="tasks-add-btn" onClick={() => setAdding(true)}>+ Tarea</button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TaskCard
// ---------------------------------------------------------------------------

function TaskCard({ task, onDelete, onOpenDetail }: {
  task: Task;
  onDelete: (id: string) => void;
  onOpenDetail: (task: Task) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: task.id });
  const p = PRIORITY_META[task.priority as TaskPriority];
  const isOverdue = task.dueDate && new Date(task.dueDate) < new Date() && task.status !== "done";

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    ...(isDragging ? {
      boxShadow: "0 8px 24px rgba(0,0,0,.45)",
      cursor: "grabbing",
    } : {}),
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`tasks-card ${isDragging ? "tasks-card--dragging" : ""}`}
      {...listeners}
      {...attributes}
      onClick={() => { if (!isDragging) onOpenDetail(task); }}
    >
      <div className="tasks-card-title">{task.title}</div>

      {task.description && (
        <div className="tasks-card-desc">{task.description}</div>
      )}

      <div className="tasks-card-footer">
        <span className="tasks-priority-badge" style={{ color: p.color, background: p.bg }}>
          {p.label}
        </span>
        {task.dueDate && (
          <span className={`tasks-due-badge ${isOverdue ? "tasks-due-badge--overdue" : ""}`}>
            {formatDate(task.dueDate)}
          </span>
        )}
        <button
          className="tasks-card-delete"
          title="Eliminar"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); onDelete(task.id); }}
        >✕</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TaskDetailModal
// ---------------------------------------------------------------------------

function TaskDetailModal({ task, onClose, onUpdate, onDelete }: {
  task: Task;
  onClose: () => void;
  onUpdate: (id: string, input: UpdateTaskInput) => void;
  onDelete: (id: string) => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const [priority, setPriority] = useState<TaskPriority>(task.priority as TaskPriority);
  const [dueDate, setDueDate] = useState(task.dueDate ?? "");
  const [dirty, setDirty] = useState(false);

  function mark() { setDirty(true); }

  function handleSave() {
    onUpdate(task.id, {
      title: title.trim() || task.title,
      description: description.trim() || undefined,
      priority,
      dueDate: dueDate || undefined,
    });
    setDirty(false);
    onClose();
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target === e.currentTarget) { if (dirty) handleSave(); else onClose(); }
  }

  return (
    <div className="tasks-modal-backdrop" onClick={handleBackdrop}>
      <div className="tasks-modal" onClick={e => e.stopPropagation()}>
        <div className="tasks-modal-header">
          <input className="tasks-modal-title" value={title}
            onChange={e => { setTitle(e.target.value); mark(); }}
            placeholder="Título de la tarea" />
          <button className="tasks-modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="tasks-modal-body">
          <div className="tasks-modal-field">
            <label className="tasks-modal-label">Descripción</label>
            <textarea className="tasks-modal-textarea" value={description}
              onChange={e => { setDescription(e.target.value); mark(); }}
              placeholder="Agrega detalles, notas o contexto…" rows={6} />
          </div>

          <div className="tasks-modal-row">
            <div className="tasks-modal-field">
              <label className="tasks-modal-label">Prioridad</label>
              <div className="tasks-priority-group">
                {(["low", "medium", "high"] as TaskPriority[]).map(p => {
                  const meta = PRIORITY_META[p];
                  return (
                    <button key={p}
                      className={`tasks-priority-btn ${priority === p ? "tasks-priority-btn--active" : ""}`}
                      style={priority === p ? { color: meta.color, background: meta.bg, borderColor: meta.color } : {}}
                      onClick={() => { setPriority(p); mark(); }}>
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="tasks-modal-field">
              <label className="tasks-modal-label">Fecha límite</label>
              <input type="date" className="tasks-modal-date" value={dueDate}
                onChange={e => { setDueDate(e.target.value); mark(); }} />
            </div>
          </div>
        </div>

        <div className="tasks-modal-footer">
          <button className="tasks-modal-delete"
            onClick={() => { if (confirm("¿Eliminar esta tarea?")) onDelete(task.id); }}>
            Eliminar
          </button>
          <div className="tasks-modal-footer-right">
            <button className="tasks-modal-cancel" onClick={onClose}>Cancelar</button>
            <button className="tasks-modal-save" onClick={handleSave} disabled={!dirty}>Guardar</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("es", { day: "2-digit", month: "short" });
}
