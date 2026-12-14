import type { Vec2, ViewportState } from "../engine/types";

export interface WidgetRecord {
  id: string;
  type: string;
  pos: Vec2;
  size: Vec2;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  /** Saved rect before maximize — used to restore */
  savedRect: { pos: Vec2; size: Vec2 } | null;
  /** Widget-specific persistent config (e.g. sessionId for chat) */
  config: Record<string, unknown>;
}

export interface BackgroundWidgetConfig {
  type: string;
  config: Record<string, unknown>;
}

export interface CanvasTab {
  id: string;
  label: string;
  /**
   * Project this desktop belongs to (at most one desktop per project). Its widgets are
   * scoped to that project. Absent for the main and free desktops (see `desktopKind`).
   */
  projectId?: string;
  /** The user renamed this project desktop: its label no longer follows the project name. */
  customLabel?: boolean;
  /**
   * Closed project desktop: hidden from the tab bar but its layout is kept, so reopening
   * the project brings it back as it was. Free desktops are removed instead.
   */
  hidden?: boolean;
  backgroundWidget?: BackgroundWidgetConfig;
  widgets: WidgetRecord[];
  viewport: ViewportState;
  maxZ: number;
}

export interface DesktopLayout {
  version: string;
  // v1.1+ multi-canvas
  canvases?: CanvasTab[];
  activeCanvasId?: string;
  // v1.0 legacy single-canvas (kept for migration)
  viewport?: ViewportState;
  widgets?: WidgetRecord[];
}

export const LAYOUT_VERSION = "1.1";
