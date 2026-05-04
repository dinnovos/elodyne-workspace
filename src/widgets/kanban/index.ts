import { KanbanWidget } from "./KanbanWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const kanbanDefinition: WidgetDefinition = {
  type: "kanban",
  label: "Kanban",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M3 4a1 1 0 000 2h3a1 1 0 000-2H3zm0 5a1 1 0 000 2h3a1 1 0 000-2H3zm0 5a1 1 0 000 2h3a1 1 0 000-2H3zm5-10a1 1 0 000 2h6a1 1 0 000-2H8zm0 5a1 1 0 000 2h6a1 1 0 000-2H8zm0 5a1 1 0 000 2h6a1 1 0 000-2H8z"/></svg>`,
  defaultSize: [860, 480],
  minSize: [480, 340],
  component: KanbanWidget,
  hidden: false,
  singleton: true,
};
