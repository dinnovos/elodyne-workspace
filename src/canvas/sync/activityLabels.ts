// Human-readable Spanish labels for MCP tool names, used in toasts and the
// activity feed. Keys match tool names from mcp.rs TOOL_DEFS exactly.
export const ACTIVITY_LABELS: Record<string, string> = {
  // Knowledge graph
  knowledge_save:        "guardó una nota",
  knowledge_read:        "leyó una nota",
  knowledge_update:      "actualizó una nota",
  knowledge_delete:      "archivó una nota",
  knowledge_link:        "creó un vínculo",
  knowledge_unlink:      "eliminó un vínculo",
  knowledge_list:        "listó notas",
  knowledge_edges:       "exploró conexiones",

  // Projects
  project_create:           "creó un proyecto",
  project_update:           "actualizó un proyecto",
  project_delete:           "eliminó un proyecto",
  project_list:             "listó proyectos",
  project_resolve:          "identificó el proyecto",
  project_get_claude_md:    "leyó config del proyecto",
  project_setup_agents:     "configuró agentes del proyecto",

  // Kanban
  kanban_create_task:    "creó una tarea",
  kanban_update_task:    "actualizó una tarea",
  kanban_move_task:      "movió una tarea",
  kanban_delete_task:    "eliminó una tarea",
  kanban_list_tasks:     "listó tareas",
  kanban_get_task:       "leyó una tarea",
  kanban_next_task:      "buscó la siguiente tarea",

  // Terminal
  terminal_exec:         "ejecutó un comando",

  // Canvas
  canvas_get_state:      "leyó el estado del canvas",
  canvas_set_layout:     "reorganizó el workspace",
  canvas_send_event:     "envió evento al canvas",

  // System event
  "agent.progress":      "completó una operación",
};

/** Icon character that represents an action category in the feed. */
export function activityIcon(action: string): string {
  if (action.startsWith("knowledge_")) return "◈";
  if (action.startsWith("kanban_"))    return "◉";
  if (action.startsWith("project_"))   return "◫";
  if (action.startsWith("canvas_"))    return "◌";
  if (action.startsWith("terminal_"))  return "▶";
  if (action === "agent.progress")     return "▣";
  return "·";
}
