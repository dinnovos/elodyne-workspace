import { SessionsWidget } from "./SessionsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const sessionsDefinition: WidgetDefinition = {
  type: "sessions",
  label: "Sesiones",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M2 5a2 2 0 012-2h12a2 2 0 012 2v7a2 2 0 01-2 2H6l-4 3V5z" opacity=".3"/><path d="M4 3a2 2 0 00-2 2v10l4-3h10a2 2 0 002-2V5a2 2 0 00-2-2H4zm1 4h10v1.5H5V7zm0 3h7v1.5H5V10z"/></svg>`,
  defaultSize: [380, 500],
  minSize: [300, 360],
  component: SessionsWidget,
};
