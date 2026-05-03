// Master project type — slim schema (kind/status/description live in knowledge node).

export interface Project {
  id:         string;
  user_id:    string;
  name:       string;
  color:      string;
  path?:      string;
  created_at: string;
  updated_at: string;
}

// Alias used by Kanban components — same shape, different semantic name.
export type KanbanProject = Project;

export const PROJECT_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#ef4444",
  "#f97316", "#f59e0b", "#10b981", "#06b6d4",
  "#3b82f6", "#64748b",
];
