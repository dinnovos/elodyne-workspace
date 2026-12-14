import type { ComponentType } from "react";
import type { Vec2 } from "../engine/types";
import type { DesktopKind } from "../layout/desktopKind";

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
  /** When true, the widget is not shown in the widget bar (agent-only). */
  hidden?: boolean;
  /**
   * Kinds of desktop whose launcher offers this widget. Required, so a new widget has to
   * say where it belongs. Widgets already saved on a desktop outside this list keep working;
   * they are only no longer offered.
   */
  desktops: readonly DesktopKind[];
  /** When true, only one instance of this widget may exist on the active canvas at a time. */
  singleton?: boolean;
}
