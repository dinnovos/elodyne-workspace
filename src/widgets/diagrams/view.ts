// Where the picture sits on the screen: a pan (x, y in pixels) and a zoom. Pure arithmetic, so it is tested.

export interface View { x: number; y: number; k: number }
export interface Size { width: number; height: number }

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
/** Showing everything never blows a small diagram up beyond this. */
export const MAX_FIT_ZOOM = 1.4;
/** Space kept around the picture when it is fitted, in pixels. */
export const FIT_PADDING = 16;
export const ZOOM_STEP = 1.25;

export const clampZoom = (k: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

/** The view that shows the whole picture (`content`, in its own units) centred in `screen`. */
export function fitView(content: Size, screen: Size): View {
  if (content.width <= 0 || content.height <= 0 || screen.width <= 0 || screen.height <= 0) return { x: 0, y: 0, k: 1 };
  const k = clampZoom(Math.min(
    MAX_FIT_ZOOM,
    (screen.width - 2 * FIT_PADDING) / content.width,
    (screen.height - 2 * FIT_PADDING) / content.height,
  ));
  return { k, x: (screen.width - content.width * k) / 2, y: (screen.height - content.height * k) / 2 };
}

/** Zooms by `factor` keeping the point under the pixel `anchor` where it is. */
export function zoomAround(view: View, factor: number, anchor: { x: number; y: number }): View {
  const k = clampZoom(view.k * factor);
  const ratio = k / view.k;
  return { k, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx, y: view.y + dy });
