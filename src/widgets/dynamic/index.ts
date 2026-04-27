import type { WidgetDefinition } from "../../canvas/registry/types";
import { DynamicWidget } from "./DynamicWidget";

export const dynamicDefinition: WidgetDefinition = {
  type: "dynamic",
  label: "Contenido",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M4 4h12v2H4V4zm0 4h8v2H4V8zm0 4h10v2H4v-2z"/></svg>`,
  component: DynamicWidget,
  defaultSize: [520, 480],
  minSize: [300, 200],
  // Not shown in the dock — only created by the agent via EDP
  hidden: true,
};
