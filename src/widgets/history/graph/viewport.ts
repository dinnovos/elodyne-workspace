// The camera of the flat graph without a screen: where it looks, how close, how a pan, a zoom or a
// flight changes that. Pure arithmetic, so it is tested; the scene only applies what these return.

import type { Point3 } from "./layout";

/** The world point at the middle of the screen, and how many pixels one world unit takes. */
export interface Camera2D {
  x: number;
  y: number;
  zoom: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Pixels per world unit: far enough to see a whole hub of 150 nodes, near enough to read one node. */
export const MIN_ZOOM = 1.5;
export const MAX_ZOOM = 36;
/** Space around the outermost nodes when the whole graph is shown, in world units. */
const FIT_MARGIN = 7;
/** A graph never fills the screen with a few big shapes: this is the closest "show everything" goes. */
export const MAX_FIT_ZOOM = 9;
/** What a flight to a node keeps in view around it: its farthest neighbour, with room to spare. */
const REACH_MARGIN = 1.35;
const REACH_PADDING = 7;
/** The smallest reach assumed for a node with no neighbours. */
const MIN_REACH = 8;

export const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** The camera that shows every point, centred on them. */
export function fitCamera(points: Iterable<Point3>, size: Size): Camera2D {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, zoom: MAX_FIT_ZOOM };
  const width = maxX - minX + 2 * FIT_MARGIN;
  const height = maxY - minY + 2 * FIT_MARGIN;
  const zoom = Math.min(size.width / width, size.height / height);
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom: Math.min(MAX_FIT_ZOOM, clampZoom(zoom)) };
}

/** The camera that shows a node with all its neighbours, `reach` away at most, around it. */
export function flightCamera(at: Point3, reach: number, size: Size): Camera2D {
  const half = Math.max(reach, MIN_REACH) * REACH_MARGIN + REACH_PADDING;
  const zoom = Math.min(size.width, size.height) / (2 * half);
  return { x: at[0], y: at[1], zoom: clampZoom(zoom) };
}

/** Moves the picture by a drag of `dx`, `dy` pixels: what was under the pointer stays under it. */
export function panCamera(camera: Camera2D, dx: number, dy: number): Camera2D {
  return { ...camera, x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom };
}

/** Zooms by `factor` keeping the world point under the pixel `anchor` where it is (the pointer, for a wheel). */
export function zoomAround(camera: Camera2D, factor: number, anchor: { x: number; y: number }, size: Size): Camera2D {
  const zoom = clampZoom(camera.zoom * factor);
  const offsetX = anchor.x - size.width / 2;
  const offsetY = anchor.y - size.height / 2;
  return {
    x: camera.x + offsetX / camera.zoom - offsetX / zoom,
    y: camera.y + offsetY / camera.zoom - offsetY / zoom,
    zoom,
  };
}

/** Between two cameras, `t` from 0 to 1; the zoom moves by ratio, so zooming in feels even all the way. */
export function lerpCamera(from: Camera2D, to: Camera2D, t: number): Camera2D {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    zoom: from.zoom * (to.zoom / from.zoom) ** t,
  };
}

export function worldToScreen(camera: Camera2D, size: Size, point: readonly [number, number]): [number, number] {
  return [(point[0] - camera.x) * camera.zoom + size.width / 2, (point[1] - camera.y) * camera.zoom + size.height / 2];
}

export function screenToWorld(camera: Camera2D, size: Size, pixel: readonly [number, number]): [number, number] {
  return [(pixel[0] - size.width / 2) / camera.zoom + camera.x, (pixel[1] - size.height / 2) / camera.zoom + camera.y];
}
