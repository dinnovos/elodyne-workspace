import { LearningsWidget } from "./LearningsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const learningsDefinition: WidgetDefinition = {
  type: "learnings",
  label: "Aprendizajes",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M10 2a1 1 0 01.894.553l1.382 2.764 3.05.443a1 1 0 01.554 1.706l-2.207 2.151.521 3.038a1 1 0 01-1.451 1.054L10 12.347l-2.743 1.362a1 1 0 01-1.451-1.054l.521-3.038L4.12 7.466a1 1 0 01.554-1.706l3.05-.443L9.106 2.553A1 1 0 0110 2z"/></svg>`,
  defaultSize: [620, 520],
  minSize: [380, 300],
  component: LearningsWidget,
  hidden: false,
};
