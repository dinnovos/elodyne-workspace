import { TerminalWidget } from "./TerminalWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const terminalDefinition: WidgetDefinition = {
  type:        "terminal",
  label:       "Terminal",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5">
    <rect x="2" y="3" width="16" height="14" rx="2"/>
    <polyline points="5,8 8,11 5,14" stroke-linecap="round" stroke-linejoin="round"/>
    <line x1="10" y1="14" x2="15" y2="14" stroke-linecap="round"/>
  </svg>`,
  defaultSize: [1100, 600],
  minSize:     [400, 260],
  desktops:    ["main", "free", "project"],
  component:   TerminalWidget,
};
