// Master project type — slim schema (kind/status/description live in knowledge node).

import type { ProjectRoot } from "./structure";

export interface Project {
  id:         string;
  user_id:    string;
  name:       string;
  color:      string;
  /** Primary folder path (alias of the primary root). */
  path?:      string;
  /** Every folder of the project; at most one is `primary` (the code). */
  roots?:     ProjectRoot[];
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
