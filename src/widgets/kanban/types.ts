// Re-export the master Project type so existing code keeps working.
export type { Project as KanbanProject } from "../../lib/types/project";

export type TaskStatus   = "todo" | "doing" | "done";
export type TaskPriority = "low" | "medium" | "high";

export interface KanbanTask {
  id:              string;
  group_id:        string;
  project_id?:     string;
  title:           string;
  description?:    string;
  priority?:       TaskPriority;
  status:          TaskStatus;
  due_date?:       string;
  position:        number;
  created_by_name?: string;
  agent_context?:   string;
  created_at:      string;
  updated_at:      string;
}

// Shape returned by GET /api/v1/task-groups (user_id is intentionally omitted by the API)
export interface TaskGroupResponse {
  id:         string;
  project_id: string | null;
  title:      string;
  position:   number;
  tasks:      Omit<KanbanTask, "group_id" | "project_id">[];
  created_at: string;
  updated_at: string;
}

export interface ListGroupsResponse {
  groups: TaskGroupResponse[];
  count:  number;
}

export function flattenGroups(groups: TaskGroupResponse[]): KanbanTask[] {
  const seen = new Set<string>();
  const result: KanbanTask[] = [];
  for (const g of groups) {
    for (const t of g.tasks) {
      if (seen.has(t.id)) {
        console.warn(`[flattenGroups] duplicate task id: ${t.id} — skipping`);
        continue;
      }
      seen.add(t.id);
      result.push({ ...t, group_id: g.id, project_id: g.project_id ?? undefined });
    }
  }
  return result;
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

export const PROJECT_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#ef4444",
  "#f97316", "#f59e0b", "#10b981", "#06b6d4",
  "#3b82f6", "#64748b",
];

export const NEXT_STATUS: Record<TaskStatus, TaskStatus | null> = {
  todo: "doing", doing: "done", done: null,
};

export const PREV_STATUS: Record<TaskStatus, TaskStatus | null> = {
  todo: null, doing: "todo", done: "doing",
};
