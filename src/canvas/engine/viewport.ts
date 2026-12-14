import type { ViewportState } from "./types";

// Set to true to re-enable infinite canvas pan and zoom.
export const PAN_ENABLED = false;

const MIN_ZOOM  = 0.2;
const MAX_ZOOM  = 3.0;
const ZOOM_STEP = 0.1;

/** Programmatic controls exposed by initViewport via a ref. */
export interface ViewportHandle {
  zoomIn:    () => void;
  zoomOut:   () => void;
  resetZoom: () => void;
}

/**
 * Attaches pan and zoom to a stage element, transforming the world element.
 *
 * Pan triggers:
 *   - Left-click drag on empty canvas (not on a widget)
 *   - Middle-click drag (anywhere)
 *   - Space + left-click drag (anywhere)
 *
 * Zoom: mouse wheel, or via the returned ViewportHandle.
 * Double-click on empty canvas: reset zoom to 100%.
 */
export function initViewport(
  stage: HTMLElement,
  world: HTMLElement,
  initial: ViewportState,
  onUpdate: (state: ViewportState) => void,
  handleRef?: { current: ViewportHandle | null },
): () => void {
  // When PAN_ENABLED is false the canvas is fixed; just apply identity transform.
  if (!PAN_ENABLED) {
    world.style.transform = "translate(0px, 0px) scale(1)";
    onUpdate({ x: 0, y: 0, zoom: 1 });
    return () => { if (handleRef) handleRef.current = null; };
  }

  let { x, y, zoom } = initial;
  let panning   = false;
  let spaceDown = false;
  let startX = 0, startY = 0, originX = 0, originY = 0;

  const apply = (): void => {
    world.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) scale(${zoom})`;
    onUpdate({ x, y, zoom });
  };

  apply();

  // ── Zoom helpers ────────────────────────────────────────────────────────────
  const zoomAround = (cx: number, cy: number, next: number): void => {
    next       = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    const ratio = next / zoom;
    x    = cx - ratio * (cx - x);
    y    = cy - ratio * (cy - y);
    zoom = next;
    apply();
  };

  const centerX = (): number => stage.offsetWidth  / 2;
  const centerY = (): number => stage.offsetHeight / 2;

  // ── Programmatic handle ──────────────────────────────────────────────────────
  if (handleRef) {
    handleRef.current = {
      zoomIn:    () => zoomAround(centerX(), centerY(), zoom + ZOOM_STEP),
      zoomOut:   () => zoomAround(centerX(), centerY(), zoom - ZOOM_STEP),
      resetZoom: () => zoomAround(centerX(), centerY(), 1 / zoom * zoom), // keeps center
    };
    // Override resetZoom with correct formula
    handleRef.current.resetZoom = () => {
      const cx = centerX();
      const cy = centerY();
      x    = cx - (cx - x) / zoom;
      y    = cy - (cy - y) / zoom;
      zoom = 1;
      apply();
    };
  }

  // ── Zoom via wheel ──────────────────────────────────────────────────────────
  const onWheel = (e: WheelEvent): void => {
    if ((e.target as Element).closest(".ed-widget")) return;
    e.preventDefault();
    const rect  = stage.getBoundingClientRect();
    zoomAround(
      e.clientX - rect.left,
      e.clientY - rect.top,
      zoom + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP),
    );
  };

  // ── Pan ─────────────────────────────────────────────────────────────────────
  const onPointerDown = (e: PointerEvent): void => {
    const target   = e.target as Element;
    const onWidget = !!target.closest(".ed-widget");
    const onUI     = !!target.closest(".quickbar, .canvas-controls, .app-titlebar");
    const shouldPan =
      e.button === 1 ||
      (e.button === 0 && spaceDown) ||
      (e.button === 0 && !onWidget && !onUI);

    if (!shouldPan) return;
    e.preventDefault();

    panning = true;
    startX  = e.clientX;
    startY  = e.clientY;
    originX = x;
    originY = y;
    stage.setPointerCapture(e.pointerId);
    stage.style.cursor = "grabbing";
    world.classList.add("is-panning");
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!panning) return;
    x = originX + (e.clientX - startX);
    y = originY + (e.clientY - startY);
    apply();
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!panning) return;
    panning = false;
    stage.releasePointerCapture(e.pointerId);
    world.classList.remove("is-panning");
    stage.style.cursor = spaceDown ? "grab" : "";
  };

  // ── Double-click → reset zoom to 100% ──────────────────────────────────────
  const onDblClick = (e: MouseEvent): void => {
    const target   = e.target as Element;
    const onWidget = !!target.closest(".ed-widget");
    const onUI     = !!target.closest(".quickbar, .canvas-controls, .app-titlebar");
    if (onWidget || onUI || zoom === 1) return;
    const rect = stage.getBoundingClientRect();
    x    = (e.clientX - rect.left) - (e.clientX - rect.left - x) / zoom;
    y    = (e.clientY - rect.top)  - (e.clientY - rect.top  - y) / zoom;
    zoom = 1;
    apply();
  };

  // ── Space key ───────────────────────────────────────────────────────────────
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "Space" && !e.repeat) {
      spaceDown = true;
      if (!panning) stage.style.cursor = "grab";
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === "Space") {
      spaceDown = false;
      if (!panning) stage.style.cursor = "";
    }
  };

  stage.addEventListener("wheel",         onWheel,       { passive: false });
  stage.addEventListener("pointerdown",   onPointerDown);
  stage.addEventListener("pointermove",   onPointerMove);
  stage.addEventListener("pointerup",     onPointerUp);
  stage.addEventListener("pointercancel", onPointerUp);
  stage.addEventListener("dblclick",      onDblClick);
  window.addEventListener("keydown",      onKeyDown);
  window.addEventListener("keyup",        onKeyUp);

  return () => {
    if (handleRef) handleRef.current = null;
    stage.removeEventListener("wheel",         onWheel);
    stage.removeEventListener("pointerdown",   onPointerDown);
    stage.removeEventListener("pointermove",   onPointerMove);
    stage.removeEventListener("pointerup",     onPointerUp);
    stage.removeEventListener("pointercancel", onPointerUp);
    stage.removeEventListener("dblclick",      onDblClick);
    window.removeEventListener("keydown",      onKeyDown);
    window.removeEventListener("keyup",        onKeyUp);
  };
}
