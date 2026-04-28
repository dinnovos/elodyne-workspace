import { ProjectsWidget } from "./ProjectsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const projectsDefinition: WidgetDefinition = {
  type: "projects",
  label: "Proyectos",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M3 5a2 2 0 012-2h3.172a2 2 0 011.414.586l.828.828A2 2 0 0011.828 5H15a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V5z"/></svg>`,
  defaultSize: [620, 540],
  minSize: [420, 320],
  component: ProjectsWidget,
  hidden: false,
};
