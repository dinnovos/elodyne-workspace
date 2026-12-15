import type { Rect, Vec2 } from "./types";

/**
 * Vertical offset of ed-world from the top of the window.
 * Must match the `top` value in `.ed-world` in CanvasRoot.css.
 */
export const WORLD_TOP = 32;

export type SnapZone =
  | "left"
  | "right"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"
  | "maximize"
  | null;

// These values must match the INSET and GAP constants in layout/layouts.ts.
const SNAP_THRESHOLD = 80; // px from each edge to activate a snap zone
const GAP            = 8;
const INSET          = { top: 8, bottom: 80, left: 8, right: 8 };
// Cursor band at the very top that activates "maximize" (a pointer threshold, not a margin).
const MAXIMIZE_BAND  = 44;

/**
 * Returns which snap zone the cursor is in, or null if outside all zones.
 * Corners take priority over edges.
 *
 * @param cursorX  - Cursor X relative to the canvas stage (clientX when stage starts at 0)
 * @param cursorY  - Cursor Y relative to the canvas stage
 * @param stageW   - Stage width  (parent.offsetWidth)
 * @param stageH   - Stage height (parent.offsetHeight)
 */
export function detectSnapZone(
  cursorX: number,
  cursorY: number,
  stageW: number,
  stageH: number,
): SnapZone {
  const nearLeft   = cursorX < SNAP_THRESHOLD;
  const nearRight  = cursorX > stageW - SNAP_THRESHOLD;
  const nearTop    = cursorY < SNAP_THRESHOLD;
  const nearBottom = cursorY > stageH - SNAP_THRESHOLD;

  // Corners take priority
  if (nearLeft  && nearTop)    return "top-left";
  if (nearRight && nearTop)    return "top-right";
  if (nearLeft  && nearBottom) return "bottom-left";
  if (nearRight && nearBottom) return "bottom-right";

  if (nearLeft)  return "left";
  if (nearRight) return "right";

  // Narrow band at very top (above titlebar inset) → maximize
  if (cursorY < MAXIMIZE_BAND) return "maximize";

  return null;
}

/**
 * Returns the complementary half-screen zone for snap assist, or null when the
 * zone does not have a meaningful "other side" (corners, maximize).
 */
export function getOppositeZone(zone: SnapZone): "left" | "right" | null {
  if (zone === "left")  return "right";
  if (zone === "right") return "left";
  return null;
}

/**
 * Returns the absolute position and size a widget should occupy when snapped
 * to the given zone. Coordinates are in ed-world space (same as widget pos/size).
 *
 * @param zone    - The target snap zone
 * @param stageW  - Full stage width  (window.innerWidth)
 * @param stageH  - Full stage height (window.innerHeight)
 */
export function computeSnapRect(
  zone: Exclude<SnapZone, null>,
  stageW: number,
  stageH: number,
): Rect {
  const usableW = stageW - INSET.left - INSET.right;
  const usableH = stageH - INSET.top  - INSET.bottom;
  const halfW   = Math.round((usableW - GAP) / 2);
  const halfH   = Math.round((usableH - GAP) / 2);
  const x0      = INSET.left;
  const y0      = INSET.top;
  const x1      = x0 + halfW + GAP;
  const y1      = y0 + halfH + GAP;

  switch (zone) {
    case "left":         return { pos: [x0, y0] as Vec2, size: [halfW,   usableH] as Vec2 };
    case "right":        return { pos: [x1, y0] as Vec2, size: [halfW,   usableH] as Vec2 };
    case "top-left":     return { pos: [x0, y0] as Vec2, size: [halfW,   halfH  ] as Vec2 };
    case "top-right":    return { pos: [x1, y0] as Vec2, size: [halfW,   halfH  ] as Vec2 };
    case "bottom-left":  return { pos: [x0, y1] as Vec2, size: [halfW,   halfH  ] as Vec2 };
    case "bottom-right": return { pos: [x1, y1] as Vec2, size: [halfW,   halfH  ] as Vec2 };
    case "maximize":     return { pos: [x0, y0] as Vec2, size: [usableW, usableH] as Vec2 };
  }
}
