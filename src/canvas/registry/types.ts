import type { ComponentType } from "react";
import type { Vec2 } from "../engine/types";

export interface WidgetProps {
  id: string;
  config: Record<string, unknown>;
  /** True when the widget is rendered as the canvas background (fullscreen, no chrome). */
  backgroundMode?: boolean;
}

export interface WidgetDefinition {
  type: string;
  label: string;
  icon: string;
  defaultSize: Vec2;
  /** Minimum [width, height] the user can resize to. Defaults to [280, 160]. */
  minSize?: Vec2;
  /** Called once when the widget is first created to produce its initial config. */
  initConfig?: () => Record<string, unknown>;
  component: ComponentType<WidgetProps>;
  /** When true, the widget is not shown in the Dock launcher (agent-only). */
  hidden?: boolean;
  /** When true, only one instance of this widget may exist on the active canvas at a time. */
  singleton?: boolean;
}
