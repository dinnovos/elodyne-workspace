import { ReviewWidget } from "./ReviewWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const reviewDefinition: WidgetDefinition = {
  type:        "review",
  label:       "Por revisar",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 11l2.5-6.5h9L17 11"/>
    <path d="M3 11v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5h-4.5a2.5 2.5 0 0 1-5 0H3z"/>
  </svg>`,
  defaultSize: [520, 560],
  minSize:     [360, 300],
  // One inbox per desktop: the title bar's counter opens it, it does not make a second.
  singleton:   true,
  desktops:    ["project"],
  component:   ReviewWidget,
};
