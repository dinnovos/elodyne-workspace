import { NoteWidget } from "./NoteWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const noteDefinition: WidgetDefinition = {
  type:        "note",
  label:       "Nota",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor">
    <path d="M4 3h9l4 4v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm8 0v4h4"/>
    <line x1="6" y1="9"  x2="14" y2="9"  stroke="white" stroke-width="1" fill="none"/>
    <line x1="6" y1="12" x2="14" y2="12" stroke="white" stroke-width="1" fill="none"/>
    <line x1="6" y1="15" x2="10" y2="15" stroke="white" stroke-width="1" fill="none"/>
  </svg>`,
  defaultSize: [280, 200],
  minSize:     [180, 120],
  desktops:    ["main", "free", "project"],
  component:   NoteWidget,
};
