import { ChatWidget } from "./ChatWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const chatDefinition: WidgetDefinition = {
  type: "chat",
  label: "Chat",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M2 5a2 2 0 012-2h12a2 2 0 012 2v7a2 2 0 01-2 2H6l-4 3V5z"/></svg>`,
  defaultSize: [440, 560],
  minSize: [320, 340],
  initConfig: () => ({ sessionId: crypto.randomUUID() }),
  component: ChatWidget,
};
