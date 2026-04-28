// Master project type — used by kanban, learnings, and (future) knowledge widgets.

export type ProjectKind   = "code" | "personal" | "other";
export type ProjectStatus = "active" | "archived";

export interface Project {
  id:          string;
  user_id:     string;
  name:        string;
  kind:        ProjectKind;
  color:       string;
  description?: string;
  path?:        string;
  status:      ProjectStatus;
  created_at:  string;
  updated_at:  string;
}

export const PROJECT_KIND_LABELS: Record<ProjectKind, string> = {
  code:     "Código",
  personal: "Personal",
  other:    "Otro",
};

export const PROJECT_KIND_ICONS: Record<ProjectKind, string> = {
  code:     "⌨",
  personal: "✦",
  other:    "○",
};

export const PROJECT_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#ef4444",
  "#f97316", "#f59e0b", "#10b981", "#06b6d4",
  "#3b82f6", "#64748b",
];
