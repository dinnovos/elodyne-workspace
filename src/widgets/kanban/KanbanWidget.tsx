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
import { SERVER_URL } from "../../config";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useKanban } from "./useKanban";
import { useAgentPresence, type AgentSlot } from "../../canvas/sync/agentPresenceStore";
import { useDesktopProjectId, useDesktopStore } from "../../canvas/layout/store";
import { getSystemInfo } from "../../lib/api/systemInfo";
import {
  COLUMNS, PRIORITY_META,
  type KanbanTask, type TaskStatus, type TaskPriority,
} from "./types";
import { PROJECT_COLORS, type KanbanProject } from "../../lib/types/project";
import { ProjectGraphTab } from "./ProjectGraphTab";
import { ProjectHubTab }   from "./ProjectHubTab";
import { ProjectStructureTab } from "./ProjectStructureTab";
import { ActivityTab } from "./ActivityTab";
import { PanoramaTab } from "./PanoramaTab";
import { ProjectStructureContext, useProjectStructure, useStructureContext } from "../_shared/structure/useProjectStructure";
import { ModuleChips, ModulePicker, PersonBadge, PersonPicker } from "../_shared/structure/StructureBits";
import { pickFolder } from "../_shared/structure/pickFolder";
import { listNodes, createNode } from "../knowledge/api";
import type { KnowledgeNode } from "../knowledge/types";
import { NODE_TYPE_CONFIG } from "../knowledge/nodeTypeConfig";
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
  const [tags,        setTags]        = useState<string[]>(task.tags ?? []);
  const [tagInput,    setTagInput]    = useState("");
  const [moduleIds,   setModuleIds]   = useState<string[]>(task.module_ids ?? []);
  const [authorId,    setAuthorId]    = useState<string>(task.author_id ?? "");
  const [dirty,       setDirty]       = useState(false);
  const structure = useStructureContext();
  // Modules belong to a project: only editable while the task stays in the loaded project.
  const canPickModules = !!structure
    && !!projectId
    && projectId === task.project_id
    && projectId === structure.projectId
    && structure.modules.length > 0;

  function mark() { setDirty(true); }

  function addTag() {
    const t = tagInput.trim().replace(/^#/, "");
    if (!t || tags.includes(t)) return;
    setTags(prev => [...prev, t]);
    setTagInput("");
    mark();
  }

  function removeTag(t: string) { setTags(prev => prev.filter(x => x !== t)); mark(); }

  function handleSave() {
    const modulesChanged = JSON.stringify(moduleIds) !== JSON.stringify(task.module_ids ?? []);
    const authorChanged  = authorId !== (task.author_id ?? "");
    onUpdate(task.id, {
      title:       title.trim() || task.title,
      description: description.trim() || null,
      priority:    priority || null,
      due_date:    dueDate || null,
      project_id:  projectId || null,
      tags,
      ...(canPickModules && modulesChanged ? { module_ids: moduleIds } : {}),
      ...(authorChanged ? { author: authorId || null } : {}),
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
          {task.created_by_name && (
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

          {canPickModules && structure && (
            <div className="km-modal-field">
              <label className="km-modal-label">Módulos</label>
              <ModulePicker
                modules={structure.modules}
                selected={moduleIds}
                onChange={ids => { setModuleIds(ids); mark(); }}
              />
            </div>
          )}

          {structure && structure.people.length > 0 && (
            <div className="km-modal-field">
              <label className="km-modal-label">Quién la hace</label>
              <PersonPicker
                className="km-modal-select"
                people={structure.people}
                value={authorId}
                onChange={id => { setAuthorId(id); mark(); }}
                emptyLabel="Sin asignar"
              />
            </div>
          )}

          <div className="km-modal-field">
            <label className="km-modal-label">Etiquetas</label>
            <div className="km-modal-tags">
              {tags.map(t => (
                <span key={t} className="km-modal-tag">
                  #{t}
                  <button className="km-modal-tag-remove" onClick={() => removeTag(t)}>×</button>
                </span>
              ))}
              <input
                className="km-modal-tag-input"
                placeholder="+ etiqueta"
                value={tagInput}
                onChange={e => setTagInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(); }
                }}
                onBlur={addTag}
              />
            </div>
          </div>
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
  const structure = useStructureContext();
  const author  = task.author_id ? structure?.peopleById.get(task.author_id) : undefined;
  // Your own initials add noise until someone else is involved.
  const showAuthor = !!author && (structure?.people.length ?? 0) > 1;
  const overdue = task.due_date && task.task_status !== "done" && new Date(task.due_date) < new Date();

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
        `km-card--${task.task_status}`,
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
          {task.created_by_name && (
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

        {task.tags.length > 0 && (
          <div className="km-card-tags">
            {task.tags.map(t => (
              <span key={t} className="km-card-tag">#{t}</span>
            ))}
          </div>
        )}

        {((task.module_ids?.length ?? 0) > 0 && structure) || showAuthor ? (
          <div className="km-card-structure">
            {structure && (
              <ModuleChips moduleIds={task.module_ids ?? []} modulesById={structure.modulesById} compact />
            )}
            {showAuthor && author && <PersonBadge person={author} />}
          </div>
        ) : null}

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
// Project create modal (centered, full-featured)
// ---------------------------------------------------------------------------

function ProjectCreateModal({
  onClose, onCreate,
}: {
  onClose:  () => void;
  onCreate: (
    name: string, color: string,
    path?: string, stack?: string, conventions?: string,
    parentNodeId?: string,
  ) => Promise<void>;
}) {
  const [name,           setName]           = useState("");
  const [path,           setPath]           = useState("");
  const [stack,          setStack]          = useState("");
  const [conventions,    setConventions]    = useState("");
  const [color,          setColor]          = useState(PROJECT_COLORS[0]);
  const [saving,         setSaving]         = useState(false);
  const [status,         setStatus]         = useState<string | null>(null);
  const [allNodes,       setAllNodes]       = useState<KnowledgeNode[]>([]);
  const [nodeSearch,     setNodeSearch]     = useState("");
  const [showPicker,     setShowPicker]     = useState(false);
  const [parentNodeId,   setParentNodeId]   = useState<string | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listNodes({ limit: 300 }).then(setAllNodes).catch(() => {});
  }, []);

  useEffect(() => {
    if (!showPicker) return;
    function onMouseDown(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node))
        setShowPicker(false);
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [showPicker]);

  const filteredNodes = nodeSearch.trim()
    ? allNodes.filter(n => n.title.toLowerCase().includes(nodeSearch.toLowerCase()))
    : allNodes;

  const selectedNode = parentNodeId ? allNodes.find(n => n.id === parentNodeId) ?? null : null;

  async function handlePickPath() {
    const picked = await pickFolder();
    if (picked !== null) setPath(picked);
  }

  async function handleCreate() {
    if (!name.trim() || saving) return;
    setSaving(true);
    setStatus(null);
    try {
      await onCreate(
        name.trim(), color,
        path.trim() || undefined,
        stack.trim() || undefined,
        conventions.trim() || undefined,
        parentNodeId ?? undefined,
      );
      onClose();
    } catch (e) {
      setStatus(String(e));
      setSaving(false);
    }
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target !== e.currentTarget) return;
    onClose();
  }

  return (
    <div className="km-backdrop" onClick={handleBackdrop}>
      <div
        className="km-modal km-modal--create"
        role="dialog"
        aria-modal="true"
        aria-label="Nuevo proyecto"
        onClick={e => e.stopPropagation()}
      >
        <div className="km-modal-header">
          <span className="km-modal-title-text">Nuevo proyecto</span>
          <button className="km-modal-close" aria-label="Cerrar" onClick={onClose}>✕</button>
        </div>

        <div className="km-modal-body">

          {/* Nombre */}
          <div className="km-modal-field">
            <label className="km-modal-label">Nombre <span className="km-modal-required">*</span></label>
            <input
              className="km-modal-input"
              value={name}
              autoFocus
              placeholder="Mi proyecto…"
              onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") void handleCreate(); if (e.key === "Escape") onClose(); }}
            />
          </div>

          {/* Carpeta del proyecto */}
          <div className="km-modal-field">
            <label className="km-modal-label">Carpeta del proyecto <span className="km-modal-optional">(opcional)</span></label>
            <div className="km-modal-path-row">
              <input
                className="km-modal-input km-modal-input--path"
                value={path}
                placeholder="Selecciona o escribe la ruta…"
                onChange={e => setPath(e.target.value)}
              />
              <button
                className="km-modal-browse-btn"
                title="Seleccionar carpeta"
                onClick={() => void handlePickPath()}
              >
                📁
              </button>
            </div>
            {path && (
              <p className="km-modal-hint">
                Elodyne añadirá sus hooks a <code>.claude/settings.local.json</code> (tu configuración personal). Si git ya versiona ese archivo, no se toca y te aviso. La configuración compartida del proyecto no se modifica.
              </p>
            )}
          </div>

          {/* Stack */}
          <div className="km-modal-field">
            <label className="km-modal-label">Stack tecnológico <span className="km-modal-optional">(opcional)</span></label>
            <input
              className="km-modal-input"
              value={stack}
              placeholder="ej. React + Node.js + PostgreSQL"
              onChange={e => setStack(e.target.value)}
            />
          </div>

          {/* Convenciones */}
          <div className="km-modal-field">
            <label className="km-modal-label">Convenciones <span className="km-modal-optional">(opcional)</span></label>
            <textarea
              className="km-modal-textarea"
              value={conventions}
              rows={4}
              placeholder={"Reglas que el agente debe seguir en este proyecto…\n- Usa TypeScript estricto\n- Tests antes de commit"}
              onChange={e => setConventions(e.target.value)}
            />
          </div>

          {/* Nodo padre */}
          <div className="km-modal-field km-modal-field--relative" ref={pickerRef}>
            <label className="km-modal-label">
              Nodo padre <span className="km-modal-optional">(opcional)</span>
            </label>
            {selectedNode ? (
              <div className="km-node-chip">
                <span className="km-node-chip-symbol" style={{ color: NODE_TYPE_CONFIG[selectedNode.node_type]?.color }}>
                  {NODE_TYPE_CONFIG[selectedNode.node_type]?.symbol}
                </span>
                <span className="km-node-chip-title">{selectedNode.title}</span>
                <button className="km-node-chip-clear" onClick={() => setParentNodeId(null)}>✕</button>
              </div>
            ) : (
              <input
                className="km-modal-input"
                placeholder="Buscar nodo…"
                value={nodeSearch}
                onChange={e => { setNodeSearch(e.target.value); setShowPicker(true); }}
                onFocus={() => setShowPicker(true)}
              />
            )}
            {showPicker && !selectedNode && (
              <div className="km-node-picker">
                {filteredNodes.slice(0, 10).map(n => {
                  const cfg = NODE_TYPE_CONFIG[n.node_type];
                  return (
                    <button
                      key={n.id}
                      className="km-node-picker-item"
                      onMouseDown={e => { e.preventDefault(); setParentNodeId(n.id); setNodeSearch(""); setShowPicker(false); }}
                    >
                      <span className="km-node-picker-symbol" style={{ color: cfg?.color }}>{cfg?.symbol}</span>
                      <span className="km-node-picker-title">{n.title}</span>
                      <span className="km-node-picker-type">{cfg?.label}</span>
                    </button>
                  );
                })}
                {filteredNodes.length === 0 && (
                  <div className="km-node-picker-empty">Sin resultados</div>
                )}
              </div>
            )}
          </div>

          {/* Color */}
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

          {status && <p className="km-modal-error">{status}</p>}
        </div>

        <div className="km-modal-footer">
          <div />
          <div className="km-modal-footer-right">
            <button className="km-modal-cancel" onClick={onClose} disabled={saving}>
              Cancelar
            </button>
            <button
              className="km-modal-save"
              onClick={() => void handleCreate()}
              disabled={!name.trim() || saving}
            >
              {saving
                ? (path ? "Creando y configurando…" : "Creando…")
                : "Crear proyecto"}
            </button>
          </div>
        </div>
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
  onSave:  (patch: { name: string; color: string }) => void;
}) {
  const [name,  setName]  = useState(project.name);
  const [color, setColor] = useState(project.color);

  const dirty = name.trim() !== project.name || color !== project.color;

  function handleSave() {
    if (!name.trim()) return;
    onSave({ name: name.trim(), color });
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
              className="km-modal-input"
              value={name}
              autoFocus
              onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleSave(); if (e.key === "Escape") onClose(); }}
              placeholder="Nombre del proyecto"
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


function ProjectSidebar({
  projects, tasks, selectedId, collapsed,
  onSelect, onOpenCreate, onEdit, onDelete, onSetPath,
}: {
  projects:      KanbanProject[];
  tasks:         KanbanTask[];
  selectedId:    string | null;
  collapsed:     boolean;
  onSelect:      (id: string | null) => void;
  onOpenCreate:  () => void;
  onEdit:        (id: string, patch: { name: string; color: string }) => void;
  onDelete:      (id: string) => void;
  onSetPath:     (id: string, path: string | null) => void;
}) {
  const [editingProject, setEditingProject] = useState<KanbanProject | null>(null);
  const [menuAnchor,     setMenuAnchor]     = useState<{ id: string; x: number; y: number } | null>(null);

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
    const path = await pickFolder();
    if (path === null) return;
    setMenuAnchor(null);
    onSetPath(pid, path);
  }

  function countFor(id: string | null) {
    if (id === null)         return tasks.length;
    if (id === "unassigned") return tasks.filter(t => !t.project_id).length;
    return tasks.filter(t => t.project_id === id).length;
  }

  if (collapsed) return null;

  return (
    <div className="km-sidebar">
      <div className="km-sidebar-header">
        <span className="km-sidebar-title">Proyectos</span>
        <button className="km-sidebar-add" title="Nuevo proyecto" onClick={onOpenCreate}>+</button>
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
          <div key={p.id} className={[
            "km-nav-item km-nav-item--project",
            selectedId === p.id ? "km-nav-item--active" : "",
          ].filter(Boolean).join(" ")}>
            <button className="km-nav-project-btn" onClick={() => onSelect(p.id)}>
              <span className="km-nav-dot" style={{ background: p.color }} />
              <span className="km-nav-label" title={p.path ?? undefined}>
                {p.name}
              </span>
              <span className="km-nav-count">{countFor(p.id)}</span>
            </button>
            <div className="km-nav-menu-wrap" onClick={e => e.stopPropagation()}>
              <button className="km-nav-menu-btn" title="Opciones" onClick={e => openMenu(e, p.id)}>⋮</button>
            </div>
          </div>
        ))}
      </div>

      {editingProject && (
        <ProjectEditModal
          project={editingProject}
          onClose={() => setEditingProject(null)}
          onSave={patch => onEdit(editingProject.id, patch)}
        />
      )}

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
                onClick={() => { useDesktopStore.getState().openProjectDesktop(p.id, p.name); setMenuAnchor(null); }}
              >
                ▣ Abrir escritorio del proyecto
              </button>
              <button className="km-nav-menu-item" onClick={() => { setEditingProject(p); setMenuAnchor(null); }}>
                ✎ Editar proyecto
              </button>
              <button className="km-nav-menu-item" onClick={() => void handlePickPath(p.id)}>
                📁 {p.path ? "Cambiar carpeta" : "Vincular carpeta"}
              </button>
              {p.path && (
                <button className="km-nav-menu-item" onClick={() => { onSetPath(p.id, null); setMenuAnchor(null); }}>
                  ✕ Quitar ruta
                </button>
              )}
              <div className="km-nav-menu-sep" />
              <button
                className="km-nav-menu-item km-nav-menu-item--danger"
                onClick={() => confirm({
                  title: "Eliminar proyecto",
                  message: `¿Eliminar "${p.name}"? Se perderán todas sus tareas.`,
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
// Terminal launch helper
// ---------------------------------------------------------------------------

const TERMINAL_DEFAULT_POS:  [number, number] = [260, 80];
const TERMINAL_DEFAULT_SIZE: [number, number] = [860, 480];

function ensureTerminalWidget(): void {
  const store = useDesktopStore.getState();
  const existing = store.widgets.find(w => w.type === "terminal");
  if (existing) {
    if (existing.minimized) store.setMinimized(existing.id, false);
    store.bringToFront(existing.id);
  } else {
    store.addWidget("terminal", TERMINAL_DEFAULT_POS, TERMINAL_DEFAULT_SIZE, {});
  }
}

function buildAgentCommands(project: KanbanProject, platform: string): string[] {
  const isWindows = platform === "windows";
  const name = project.name;
  const pid  = project.id;

  // No inner double-quotes — cmd.exe cannot nest them reliably.
  const prompt = [
    `Eres un agente autonomo trabajando en el proyecto ${name} (project_id: ${pid}).`,
    `Sigue estos pasos:`,
    `1. Llama kanban_list_tasks con project_id ${pid} y task_status todo para ver las tareas pendientes.`,
    `2. Para cada tarea: muevela a doing con kanban_move_task, implementala completamente, luego muevela a done.`,
    `3. Usa canvas_send_event con agent.thinking y agent.progress para reportar tu avance en tiempo real.`,
    `Si existe un archivo CLAUDE.md en el proyecto, leelo antes de comenzar.`,
  ].join(" ");

  // MCP is registered globally in ~/.claude.json at backend startup — no flag needed.
  const claudeCmd = `claude "${prompt}"`;

  if (!project.path) return [claudeCmd];

  const cdCmd = isWindows
    ? `cd /d "${project.path.replace(/\//g, "\\")}"`
    : `cd "${project.path}"`;

  return [cdCmd, claudeCmd];
}

// ---------------------------------------------------------------------------
// Main widget
// ---------------------------------------------------------------------------

export function KanbanWidget({ id, config }: WidgetProps) {
  const initialProjectId = config.initialProjectId as string | undefined;
  const kanban = useKanban(initialProjectId);
  const { bringToFront } = useDesktopStore();
  // On a project's desktop the board is locked to that project and the project list hides.
  const desktopProjectId = useDesktopProjectId();
  useEffect(() => {
    if (desktopProjectId && kanban.selectedProjectId !== desktopProjectId) {
      kanban.selectProject(desktopProjectId);
    }
  }, [desktopProjectId, kanban.selectedProjectId, kanban.selectProject]); // eslint-disable-line react-hooks/exhaustive-deps
  const allAgentSlots = useAgentPresence(s => s.agentSlots);

  const rootRef   = useRef<HTMLDivElement>(null);
  const agentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  type ProjectTab = "panorama" | "tareas" | "estructura" | "actividad" | "grafo" | "info";

  const [isNarrow,         setIsNarrow]         = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [projectTab,       setProjectTab]       = useState<ProjectTab>("panorama");
  const [agentActive,      setAgentActive]      = useState(false);
  const [showCreateModal,  setShowCreateModal]  = useState(false);
  const [activeTab,        setActiveTab]        = useState<TaskStatus>("todo");
  const [modalTask,   setModalTask]   = useState<KanbanTask | null>(null);
  const [activeTask,  setActiveTask]  = useState<KanbanTask | null>(null);
  const [addingCol,   setAddingCol]   = useState<TaskStatus | null>(null);
  const [newTitle,    setNewTitle]    = useState("");

  const structureProjectId = kanban.selectedProjectId && kanban.selectedProjectId !== "unassigned"
    ? kanban.selectedProjectId
    : null;
  const structure = useProjectStructure(structureProjectId);

  // Board filters (per selected project); "" = no filter.
  const [moduleFilter, setModuleFilter] = useState("");
  const [personFilter, setPersonFilter] = useState("");
  useEffect(() => { setModuleFilter(""); setPersonFilter(""); }, [kanban.selectedProjectId]);
  const filterActive = !!moduleFilter || !!personFilter;
  const filteredTasks = filterActive
    ? kanban.visibleTasks.filter(t =>
        (!moduleFilter || (t.module_ids ?? []).includes(moduleFilter))
        && (!personFilter || t.author_id === personFilter))
    : kanban.visibleTasks;

  // Local ordered tasks during drag — null means use server state
  const [localTasks, setLocalTasks] = useState<KanbanTask[] | null>(null);
  const displayTasks = localTasks ?? filteredTasks;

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

  // Listen for external project-selection requests (e.g. from Knowledge node button).
  useEffect(() => {
    function handler(e: Event) {
      const projectId = (e as CustomEvent<{ projectId: string }>).detail?.projectId;
      if (!projectId) return;
      // A project desktop's board stays on its own project.
      if (desktopProjectId && projectId !== desktopProjectId) return;
      kanban.selectProject(projectId);
      bringToFront(id);
    }
    window.addEventListener("kanban:select-project", handler);
    return () => window.removeEventListener("kanban:select-project", handler);
  }, [id, kanban.selectProject, bringToFront, desktopProjectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync localTasks when server state changes (but not during drag)
  useEffect(() => {
    if (!activeTask) setLocalTasks(null);
  }, [kanban.visibleTasks, activeTask]);

  const totalCards = displayTasks.length;
  const doneCards  = displayTasks.filter(t => t.task_status === "done").length;
  const pctDone    = totalCards > 0 ? Math.round((doneCards / totalCards) * 100) : 0;

  useWidgetReport(id, {
    todo_count:  displayTasks.filter(t => t.task_status === "todo").length,
    doing_count: displayTasks.filter(t => t.task_status === "doing").length,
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
    const task = filteredTasks.find(t => t.id === event.active.id);
    if (!task) return;
    setActiveTask(task);
    setLocalTasks([...filteredTasks]);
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
      if (activeTask.task_status === overColumn.id) return;
      setLocalTasks(prev => prev!.map(t =>
        t.id === activeId ? { ...t, task_status: overColumn.id as TaskStatus } : t,
      ));
    } else if (overTask) {
      // Dropped over another task
      const targetStatus = overTask.task_status;

      if (activeTask.task_status === targetStatus) {
        // Same column: reorder
        const colTasks    = localTasks.filter(t => t.task_status === targetStatus);
        const activeIdx   = colTasks.findIndex(t => t.id === activeId);
        const overIdx     = colTasks.findIndex(t => t.id === overId);
        const reordered   = arrayMove(colTasks, activeIdx, overIdx);
        setLocalTasks(prev => {
          const others = prev!.filter(t => t.task_status !== targetStatus);
          return [...others, ...reordered];
        });
      } else {
        // Different column: move active to target column, insert before overTask
        const targetColTasks = localTasks.filter(t => t.task_status === targetStatus && t.id !== activeId);
        const overIdx        = targetColTasks.findIndex(t => t.id === overId);
        const movedTask      = { ...activeTask, task_status: targetStatus };
        targetColTasks.splice(overIdx, 0, movedTask);
        setLocalTasks(prev => {
          const others = prev!.filter(t => t.task_status !== targetStatus && t.id !== activeId);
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

    // With a filter on, hidden tasks share the columns: rewriting positions from the
    // visible subset would scramble them. Only column moves apply (appended at the end).
    if (filterActive) {
      if (finalTask.task_status !== original.task_status) {
        void kanban.moveTask(activeId, finalTask.task_status);
      }
      setLocalTasks(null);
      return;
    }

    // Collect all affected columns and persist new order
    const affectedStatuses = new Set<TaskStatus>([original.task_status, finalTask.task_status]);
    const reorderItems: { id: string; position: number; task_status: TaskStatus }[] = [];

    for (const status of affectedStatuses) {
      localTasks
        .filter(t => t.task_status === status)
        .forEach((t, idx) => reorderItems.push({ id: t.id, position: idx, task_status: status }));
    }

    void kanban.reorderTasks(reorderItems);
    setLocalTasks(null);
  }

  function handleAddConfirm(status: TaskStatus, title: string) {
    if (!title.trim()) { setAddingCol(null); setNewTitle(""); return; }
    // New tasks inherit the active filters, so they stay visible where they were added.
    void kanban.createTask(title, status, kanban.selectedProjectId ?? undefined, undefined, {
      module_ids: moduleFilter ? [moduleFilter] : undefined,
      author:     personFilter || undefined,
    });
    setAddingCol(null);
    setNewTitle("");
  }

  const visibleColumns = isNarrow ? COLUMNS.filter(c => c.id === activeTab) : COLUMNS;
  const hasSidebar     = !isNarrow && !desktopProjectId;

  const selectedProject = kanban.selectedProjectId
    ? kanban.projects.find(p => p.id === kanban.selectedProjectId) ?? null
    : null;
  // Without a project there is nothing to show a panorama of: the board is the only view.
  const effectiveTab: ProjectTab = selectedProject ? projectTab : "tareas";

  async function handleRunAgent() {
    if (!selectedProject) return;
    const { platform } = await getSystemInfo();
    ensureTerminalWidget();
    const commands = buildAgentCommands(selectedProject, platform);
    // Delay so the terminal widget has time to mount and connect before receiving commands.
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent("elodyne:terminal-exec", { detail: { commands } }));
    }, 600);
  }

  async function handleOpenTerminalAtPath() {
    if (!selectedProject?.path) return;
    const { platform } = await getSystemInfo();
    ensureTerminalWidget();
    const isWindows = platform === "windows";
    const cdCmd = isWindows
      ? `cd /d "${selectedProject.path.replace(/\//g, "\\")}"`
      : `cd "${selectedProject.path}"`;
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent("elodyne:terminal-exec", { detail: { commands: [cdCmd] } }));
    }, 600);
  }

  return (
    <ProjectStructureContext.Provider value={structure}>
    <div className={`km-root${isNarrow ? " km-root--narrow" : ""}`} ref={rootRef}>

      {hasSidebar && (
        <>
          {/* Collapse toggle — tab on the right edge of the sidebar area */}
          <button
            className={`km-sidebar-collapse-btn${sidebarCollapsed ? " km-sidebar-collapse-btn--collapsed" : ""}`}
            title={sidebarCollapsed ? "Expandir proyectos" : "Colapsar proyectos"}
            onClick={() => setSidebarCollapsed(v => !v)}
          >
            {sidebarCollapsed ? "›" : "‹"}
          </button>
          <div className={`km-sidebar-wrap${sidebarCollapsed ? " km-sidebar-wrap--collapsed" : ""}`}>
            <ProjectSidebar
              projects={kanban.projects}
              tasks={kanban.tasks}
              selectedId={kanban.selectedProjectId}
              collapsed={sidebarCollapsed}
              onSelect={kanban.selectProject}
              onOpenCreate={() => setShowCreateModal(true)}
              onEdit={(pid, patch)    => void kanban.updateProject(pid, patch)}
              onDelete={(pid)         => void kanban.deleteProject(pid)}
              onSetPath={async (pid, path) => {
                await kanban.updateProject(pid, { path });
                if (path) void kanban.setupAgents(pid);
              }}
            />
          </div>
        </>
      )}

      <div className="km-main">
        <div className="km-header">
          {/* Project chip when sidebar is collapsed */}
          {sidebarCollapsed && selectedProject && (
            <button
              className="km-header-project-chip"
              style={{ "--project-color": selectedProject.color } as React.CSSProperties}
              title={`Proyecto: ${selectedProject.name}`}
              onClick={() => setSidebarCollapsed(false)}
            >
              <span className="km-header-project-dot" />
              <span className="km-header-project-name">{selectedProject.name}</span>
            </button>
          )}

          {/* Project-level tabs — only when a project is selected */}
          {selectedProject ? (
            <div className="km-project-tabs">
              {(["panorama", "tareas", "estructura", "actividad", "grafo", "info"] as const).map(tab => (
                <button
                  key={tab}
                  className={`km-project-tab${effectiveTab === tab ? " km-project-tab--active" : ""}`}
                  onClick={() => setProjectTab(tab)}
                >
                  {tab === "panorama"   ? "Panorama"   :
                   tab === "tareas"     ? "Tareas"     :
                   tab === "estructura" ? "Estructura" :
                   tab === "actividad"  ? "Actividad"  :
                   tab === "grafo"      ? "Grafo"      :
                   "Info"}
                </button>
              ))}
            </div>
          ) : (
            <span className="km-header-title">Tareas</span>
          )}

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
            {effectiveTab === "tareas" && totalCards > 0 && (
              <span className="km-global-stat">
                <span className="km-global-done">{doneCards}</span>
                <span className="km-global-sep">/</span>
                {totalCards}
              </span>
            )}
            {selectedProject?.path && (
              <button
                className="km-open-terminal-btn"
                title={`Abrir terminal en ${selectedProject.path}`}
                onClick={() => void handleOpenTerminalAtPath()}
              >
                ⌨
              </button>
            )}
            {selectedProject && (
              <button
                className="km-run-agent-btn"
                title={`Ejecutar agente en "${selectedProject.name}"`}
                onClick={handleRunAgent}
              >
                ▶
              </button>
            )}
            {effectiveTab === "tareas" && (
              <button
                className="km-header-add"
                title="Nueva tarea"
                onClick={() => setAddingCol(isNarrow ? activeTab : "todo")}
              >
                ＋
              </button>
            )}
          </div>
        </div>

        {/* Tab: Panorama */}
        {effectiveTab === "panorama" && selectedProject && (
          <PanoramaTab key={selectedProject.id} project={selectedProject} structure={structure} onOpenTab={setProjectTab} />
        )}

        {/* Tab: Estructura */}
        {effectiveTab === "estructura" && selectedProject && (
          <ProjectStructureTab project={selectedProject} structure={structure} tasks={kanban.visibleTasks} />
        )}

        {/* Tab: Actividad */}
        {effectiveTab === "actividad" && selectedProject && (
          <ActivityTab project={selectedProject} structure={structure} />
        )}

        {/* Tab: Grafo */}
        {effectiveTab === "grafo" && selectedProject && (
          <ProjectGraphTab projectId={selectedProject.id} />
        )}

        {/* Tab: Info */}
        {effectiveTab === "info" && selectedProject && (
          <ProjectHubTab
            project={selectedProject}
            onPathSaved={pid => void kanban.setupAgents(pid)}
          />
        )}

        {/* Tab: Tareas (default board view) */}
        {effectiveTab === "tareas" && (
          <>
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

            {selectedProject && (structure.modules.length > 0 || structure.people.length > 1) && (
              <div className="km-filters">
                {structure.modules.length > 0 && (
                  <select
                    className="km-filter-select"
                    aria-label="Filtrar por módulo"
                    value={moduleFilter}
                    onChange={e => setModuleFilter(e.target.value)}
                  >
                    <option value="">Todos los módulos</option>
                    {structure.modules.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
                  </select>
                )}
                {structure.people.length > 1 && (
                  <PersonPicker
                    className="km-filter-select"
                    people={structure.people}
                    value={personFilter}
                    onChange={setPersonFilter}
                    emptyLabel="Todas las personas"
                  />
                )}
                {filterActive && (
                  <>
                    <span className="km-filter-note">Con filtro solo se mueve entre columnas</span>
                    <button className="km-filter-clear" onClick={() => { setModuleFilter(""); setPersonFilter(""); }}>
                      Quitar filtros
                    </button>
                  </>
                )}
              </div>
            )}

            {totalCards > 0 && (
              <div className="km-progress-track">
                <div className="km-progress-fill" style={{ width: `${pctDone}%` }} />
              </div>
            )}

            {isNarrow && (
              <div className="km-tabs">
                {COLUMNS.map(col => {
                  const count = displayTasks.filter(t => t.task_status === col.id).length;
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
                    .filter(t => t.task_status === col.id)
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
          </>
        )}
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

      {showCreateModal && (
        <ProjectCreateModal
          onClose={() => setShowCreateModal(false)}
          onCreate={async (name, color, path, stack, conventions, parentNodeId) => {
            const project = await kanban.createProject(name, color, path, stack, conventions);
            if (project) {
              if (path) await kanban.setupAgents(project.id);
              if (parentNodeId) {
                try {
                  // The backend already created a project node synchronously.
                  // Find it and set parent_id instead of creating a child link.
                  const res = await fetch(`${SERVER_URL}/api/v1/knowledge/nodes?project_id=${encodeURIComponent(project.id)}&node_type=project&limit=1`);
                  const data = await res.json() as { nodes?: { id: string }[] };
                  const nodeId = data.nodes?.[0]?.id
                    ?? (await createNode({ title: name, node_type: "project", project_id: project.id })).id;
                  await fetch(`${SERVER_URL}/api/v1/knowledge/nodes/${nodeId}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ parent_id: parentNodeId }),
                  });
                } catch { /* non-fatal */ }
              }
              kanban.selectProject(project.id);
            }
          }}
        />
      )}
    </div>
    </ProjectStructureContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("es", { day: "numeric", month: "short" });
}

