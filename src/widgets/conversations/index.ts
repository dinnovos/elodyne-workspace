import { ConversationsWidget } from "./ConversationsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const conversationsDefinition: WidgetDefinition = {
  type:        "conversations",
  label:       "Conversaciones",
  icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h8A1.5 1.5 0 0 1 14 4.5v5A1.5 1.5 0 0 1 12.5 11H8l-3 2.5V11h-.5A1.5 1.5 0 0 1 3 9.5z"/>
    <path d="M16.5 8v5.5a1.5 1.5 0 0 1-1.5 1.5h-.5v2.5L11.5 15H8"/>
  </svg>`,
  defaultSize: [520, 560],
  minSize:     [360, 300],
  // One list per desktop.
  singleton:   true,
  desktops:    ["project"],
  component:   ConversationsWidget,
};
