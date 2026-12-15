import { DiagramsWidget } from "./DiagramsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const diagramsDefinition: WidgetDefinition = {
  type:        "diagrams",
  label:       "Diagramas",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <rect x="2.5" y="3" width="6" height="4.5" rx="1.2"/>
    <rect x="11.5" y="12.5" width="6" height="4.5" rx="1.2"/>
    <path d="M5.5 7.5v3.5a1.5 1.5 0 0 0 1.5 1.5h4.5"/>
  </svg>`,
  defaultSize: [640, 520],
  minSize:     [360, 320],
  // One list per desktop.
  singleton:   true,
  desktops:    ["project"],
  component:   DiagramsWidget,
};
