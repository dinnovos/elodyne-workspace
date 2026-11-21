import { HomeWidget } from "./HomeWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const homeDefinition: WidgetDefinition = {
  type:        "home",
  label:       "Inicio",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor">
    <path d="M10 2.5 2 9.2h2.2V17h4.1v-4.6h3.4V17h4.1V9.2H18L10 2.5z"/>
  </svg>`,
  defaultSize: [520, 560],
  minSize:     [340, 320],
  component:   HomeWidget,
  singleton:   true,
};
