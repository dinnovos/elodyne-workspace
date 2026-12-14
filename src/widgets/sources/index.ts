import { SourcesWidget } from "./SourcesWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const sourcesDefinition: WidgetDefinition = {
  type:        "sources",
  label:       "Fuentes",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 2.5h6.5L15 6v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z"/>
    <path d="M11 2.5V6h4M7 10h6M7 13h4"/>
  </svg>`,
  defaultSize: [520, 560],
  minSize:     [360, 320],
  // One list per desktop.
  singleton:   true,
  desktops:    ["project"],
  component:   SourcesWidget,
};
