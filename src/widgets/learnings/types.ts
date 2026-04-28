export type LearningCategory = "convention" | "error" | "decision" | "pattern" | "gotcha";
export type LearningScope    = "global" | "project";

export interface AgentLearning {
  id:           string;
  user_id:      string;
  content:      string;
  category:     LearningCategory;
  scope:        LearningScope;
  project_path?: string;
  agent_name:   string;
  created_at:   string;
}

export const CATEGORIES: { id: LearningCategory; label: string; icon: string }[] = [
  { id: "convention", label: "Convención", icon: "▣" },
  { id: "pattern",    label: "Patrón",     icon: "❖" },
  { id: "decision",   label: "Decisión",   icon: "✦" },
  { id: "error",      label: "Error",      icon: "⚠" },
  { id: "gotcha",     label: "Gotcha",     icon: "!" },
];

export const CATEGORY_META: Record<LearningCategory, { label: string; color: string }> = {
  convention: { label: "Convención", color: "var(--accent)"   },
  pattern:    { label: "Patrón",     color: "#06b6d4"          },
  decision:   { label: "Decisión",   color: "#8b5cf6"          },
  error:      { label: "Error",      color: "var(--danger)"   },
  gotcha:     { label: "Gotcha",     color: "var(--warning)"  },
};
