import { VoiceWidget } from "./VoiceWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const voiceDefinition: WidgetDefinition = {
  type: "voice",
  label: "Voz",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M10 13a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H3a7 7 0 0 0 6 6.93V19h2v-2.07A7 7 0 0 0 17 10h-2z"/></svg>`,
  defaultSize: [280, 380],
  minSize: [240, 300],
  component: VoiceWidget,
  hidden: true,
};
