export type TaskPriority = "low" | "medium" | "high";
export type TaskStatus   = "pending" | "in_progress" | "done";

export interface Project {
  id: string;
  name: string;
  color: string;
  description?: string;
  createdAt: string;
}

export interface Task {
  id: string;
  projectId?: string;
  title: string;
  description?: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueDate?: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  name: string;
  color?: string;
  description?: string;
}

export interface UpdateProjectInput {
  name?: string;
  color?: string;
  description?: string;
}

export interface CreateTaskInput {
  projectId?: string;
  title: string;
  description?: string;
  priority?: TaskPriority;
  status?: TaskStatus;
  dueDate?: string;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  status?: TaskStatus;
  dueDate?: string;
  projectId?: string | null;
}

export const TASK_COLUMNS: { id: TaskStatus; label: string }[] = [
  { id: "pending",     label: "Pendientes"  },
  { id: "in_progress", label: "En progreso" },
  { id: "done",        label: "Finalizadas" },
];

export const PRIORITY_META: Record<TaskPriority, { label: string; color: string; bg: string }> = {
  low:    { label: "Baja",  color: "#10b981", bg: "rgba(16,185,129,.15)" },
  medium: { label: "Media", color: "#f59e0b", bg: "rgba(245,158,11,.15)" },
  high:   { label: "Alta",  color: "#ef4444", bg: "rgba(239,68,68,.15)"  },
};

export const PROJECT_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#ef4444",
  "#f97316", "#f59e0b", "#10b981", "#06b6d4",
  "#3b82f6", "#64748b",
];
