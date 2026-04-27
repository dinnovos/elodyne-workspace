import { MemoryWidget } from "./MemoryWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const memoryDefinition: WidgetDefinition = {
  type: "memory",
  label: "Memoria",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M10 2a8 8 0 100 16A8 8 0 0010 2zm0 14a6 6 0 110-12 6 6 0 010 12zm0-9a1 1 0 011 1v3l2 1-1 1.73L10 12V8a1 1 0 01-1-1z"/></svg>`,
  defaultSize: [340, 480],
  minSize: [280, 260],
  component: MemoryWidget,
};
