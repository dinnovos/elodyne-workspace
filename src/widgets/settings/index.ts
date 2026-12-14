import { SettingsWidget } from "./SettingsWidget";
import type { WidgetDefinition } from "../../canvas/registry/types";

export const settingsDefinition: WidgetDefinition = {
  type:        "settings",
  label:       "Ajustes",
  icon: `<svg viewBox="0 0 20 20" fill="currentColor">
    <path d="M10 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm7.14 2.36 1.5-1.17-1.5-2.6-1.77.6a6.5 6.5 0 0 0-1.5-.87l-.27-1.86H8.4l-.27 1.86a6.5 6.5 0 0 0-1.5.87l-1.77-.6-1.5 2.6 1.5 1.17a6.6 6.6 0 0 0 0 1.73l-1.5 1.17 1.5 2.6 1.77-.6a6.5 6.5 0 0 0 1.5.87l.27 1.86h3.2l.27-1.86a6.5 6.5 0 0 0 1.5-.87l1.77.6 1.5-2.6-1.5-1.17a6.6 6.6 0 0 0 0-1.73z" stroke="none"/>
  </svg>`,
  defaultSize: [320, 420],
  minSize:     [280, 320],
  desktops:    ["main", "free"],
  component:   SettingsWidget,
  singleton:   true,
};
