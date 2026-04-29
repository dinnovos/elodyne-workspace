// Human-readable Spanish labels for MCP tool names, used in toasts and the
// activity feed. Keys match tool names from mcp.rs TOOL_DEFS exactly.
export const ACTIVITY_LABELS: Record<string, string> = {
  knowledge_save:        "guardó una nota",
  knowledge_update:      "actualizó una nota",
  knowledge_delete:      "archivó una nota",
  knowledge_link:        "creó un vínculo",
  knowledge_unlink:      "eliminó un vínculo",
  project_create:        "creó un proyecto",
  project_update:        "actualizó un proyecto",
  project_delete:        "eliminó un proyecto",
  kanban_create_task:    "creó una tarea",
  kanban_update_task:    "actualizó una tarea",
  kanban_move_task:      "movió una tarea",
  kanban_delete_task:    "eliminó una tarea",
  learning_save:         "guardó un aprendizaje",
  learning_update:       "actualizó un aprendizaje",
  learning_delete:       "eliminó un aprendizaje",
  "agent.progress":      "completó una operación",
};

/** Icon character that represents an action category in the feed. */
export function activityIcon(action: string): string {
  if (action.startsWith("knowledge_")) return "◈";
  if (action.startsWith("kanban_"))    return "◉";
  if (action.startsWith("learning_"))  return "◎";
  if (action.startsWith("project_"))   return "◫";
  if (action.startsWith("canvas_"))    return "◌";
  if (action === "agent.progress")     return "▣";
  return "·";
}
