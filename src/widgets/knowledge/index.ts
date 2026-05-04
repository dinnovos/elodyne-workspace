import { KnowledgeWidget } from "./KnowledgeWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const knowledgeDefinition: WidgetDefinition = {
  type: "knowledge",
  label: "Knowledge Graph",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor">
    <circle cx="10" cy="4"  r="2"/>
    <circle cx="3"  cy="14" r="2"/>
    <circle cx="17" cy="14" r="2"/>
    <circle cx="10" cy="14" r="2"/>
    <line x1="10" y1="6"  x2="3"  y2="12" stroke="currentColor" stroke-width="1.5"/>
    <line x1="10" y1="6"  x2="17" y2="12" stroke="currentColor" stroke-width="1.5"/>
    <line x1="10" y1="6"  x2="10" y2="12" stroke="currentColor" stroke-width="1.5"/>
    <line x1="3"  y1="14" x2="10" y2="14" stroke="currentColor" stroke-width="1.5"/>
    <line x1="10" y1="14" x2="17" y2="14" stroke="currentColor" stroke-width="1.5"/>
  </svg>`,
  defaultSize: [820, 500],
  minSize:     [480, 420],
  component:   KnowledgeWidget,
  hidden: false,
  singleton: true,
};
