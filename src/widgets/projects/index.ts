import { ProjectsWidget } from "./ProjectsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const projectsDefinition: WidgetDefinition = {
  type:        "projects",
  label:       "Proyectos",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4H8l1.5 2h6A1.5 1.5 0 0 1 17 7.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/>
  </svg>`,
  defaultSize: [560, 560],
  minSize:     [380, 300],
  // The hub for working on several projects at once: the main desktop only.
  desktops:    ["main"],
  singleton:   true,
  component:   ProjectsWidget,
};
