export type TaskStatus   = "todo" | "doing" | "done";
export type TaskPriority = "low" | "medium" | "high";

export interface KanbanTask {
  id:               string;
  user_id?:         string;
  project_id?:      string;
  title:            string;
  description?:     string;
  tags:             string[];
  task_status:      TaskStatus;
  priority?:        TaskPriority;
  due_date?:        string;
  position:         number;
  /** Modules (`knowledge_node:<uuid>`) of the task's project it belongs to. */
  module_ids:       string[];
  /** Person who does / owns the task (`knowledge_node:<uuid>`); absent = unknown. */
  author_id?:       string;
  created_by?:      string;
  created_by_name?: string;
  agent_context?:   string;
  created_at:       string;
  updated_at:       string;
}

export const COLUMNS: {
  id:        TaskStatus;
  label:     string;
  icon:      string;
  emptyIcon: string;
  emptyText: string;
}[] = [
  { id: "todo",  label: "Por hacer", icon: "○", emptyIcon: "📋", emptyText: "Sin tareas pendientes" },
  { id: "doing", label: "En curso",  icon: "◑", emptyIcon: "⚡", emptyText: "Nada en progreso"     },
  { id: "done",  label: "Hecho",     icon: "●", emptyIcon: "✓",  emptyText: "Aún sin completar"    },
];

export const PRIORITY_META: Record<TaskPriority, { label: string; color: string; bg: string }> = {
  low:    { label: "Baja",  color: "var(--accent)",   bg: "color-mix(in srgb, var(--accent)  15%, transparent)" },
  medium: { label: "Media", color: "var(--warning)",  bg: "color-mix(in srgb, var(--warning) 15%, transparent)" },
  high:   { label: "Alta",  color: "var(--danger)",   bg: "color-mix(in srgb, var(--danger)  15%, transparent)" },
};

export const NEXT_STATUS: Record<TaskStatus, TaskStatus | null> = {
  todo: "doing", doing: "done", done: null,
};

export const PREV_STATUS: Record<TaskStatus, TaskStatus | null> = {
  todo: null, doing: "todo", done: "doing",
};
