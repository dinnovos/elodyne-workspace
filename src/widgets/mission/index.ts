import { MissionWidget } from "./MissionWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const missionDefinition: WidgetDefinition = {
  type:        "mission",
  label:       "Mission Control",
  icon:        `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M10 2a8 8 0 100 16A8 8 0 0010 2zm0 2a6 6 0 110 12A6 6 0 0110 4zm0 2a4 4 0 100 8 4 4 0 000-8zm0 2a2 2 0 110 4 2 2 0 010-4z"/></svg>`,
  defaultSize: [720, 420],
  minSize:     [480, 300],
  component:   MissionWidget,
  hidden:      false,
};
