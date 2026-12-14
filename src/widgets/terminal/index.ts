import { TerminalWidget } from "./TerminalWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const terminalDefinition: WidgetDefinition = {
  type:        "terminal",
  label:       "Agente",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
    <path d="M8.5 5 C9.1 9.4 10.6 10.9 15 11.5 C10.6 12.1 9.1 13.6 8.5 18 C7.9 13.6 6.4 12.1 2 11.5 C6.4 10.9 7.9 9.4 8.5 5 Z"/>
    <path d="M15.5 2.5 v4 M13.5 4.5 h4" stroke-linecap="round"/>
  </svg>`,
  defaultSize: [1100, 600],
  minSize:     [400, 260],
  desktops:    ["main", "project"],
  component:   TerminalWidget,
};
