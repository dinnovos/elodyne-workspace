import { HistoryWidget } from "./HistoryWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const historyDefinition: WidgetDefinition = {
  type:        "history",
  label:       "Historia",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
    <line x1="5" y1="3" x2="5" y2="17"/>
    <circle cx="5" cy="6" r="1.6" fill="currentColor"/>
    <circle cx="5" cy="11" r="1.6" fill="currentColor"/>
    <circle cx="5" cy="15.5" r="1.6" fill="currentColor"/>
    <line x1="9" y1="6" x2="16" y2="6"/>
    <line x1="9" y1="11" x2="14" y2="11"/>
    <line x1="9" y1="15.5" x2="15" y2="15.5"/>
  </svg>`,
  defaultSize: [760, 560],
  minSize:     [420, 320],
  desktops:    ["project"],
  component:   HistoryWidget,
};
