// How far the camera stands: pure arithmetic, apart from the scene so it can be tested.

import type { Point3 } from "./layout";

/** Nearest and farthest the camera goes from what it looks at, in scene units. */
export const MIN_FLIGHT_DISTANCE = 24;
export const MAX_FLIGHT_DISTANCE = 70;
/** Margin over the farthest neighbour, so it is not at the edge of the screen. */
const REACH_MARGIN = 1.45;
const REACH_PADDING = 12;
/** The smallest reach assumed for a node with no neighbours. */
export const MIN_REACH = 8;

/** Distance to stand from a node so that all its neighbours, `reach` away at most, are in view. */
export function flightDistance(reach: number): number {
  const wanted = Math.max(reach, MIN_REACH) * REACH_MARGIN + REACH_PADDING;
  return Math.min(MAX_FLIGHT_DISTANCE, Math.max(MIN_FLIGHT_DISTANCE, wanted));
}

const FIT_MARGIN = 1.15;
/** Never closer than this to the middle, however small the graph. */
export const MIN_FIT_DISTANCE = 30;

/** Distance from the origin at which a sphere of `radius` fits the view, for the narrower side of the screen. */
export function fitDistance(radius: number, fovDegrees: number, aspect: number): number {
  const vertical = (fovDegrees * Math.PI) / 180 / 2;
  const horizontal = Math.atan(Math.tan(vertical) * Math.max(aspect, 0.2));
  const half = Math.min(vertical, horizontal);
  return Math.max(MIN_FIT_DISTANCE, (radius * FIT_MARGIN) / Math.sin(half));
}

/** Slow at both ends: how a camera moves between two places, 0 to 1. */
export const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The largest distance of any of `points` from the origin. */
export function radiusOf(points: Iterable<Point3>): number {
  let largest = 0;
  for (const [x, y, z] of points) largest = Math.max(largest, Math.hypot(x, y, z));
  return largest;
}
