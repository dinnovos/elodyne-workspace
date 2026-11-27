// Human-readable Spanish labels for MCP tool names, used in toasts and the
// activity feed. Keys match tool names from mcp.rs TOOL_DEFS exactly.
export const ACTIVITY_LABELS: Record<string, string> = {
  // Project memory
  entity_save:    "guardó en la memoria",
  entity_delete:  "archivó algo de la memoria",
  entity_link:    "conectó dos cosas",
  catalog_add:    "agregó un tipo",

  // Review inbox
  review_resolve: "resolvió un pendiente",

  // Projects
  project_save:   "guardó un proyecto",

  // System event
  "agent.progress": "completó una operación",
};
