import { detectSnapZone, computeSnapRect } from "./snap";
import type { SnapZone } from "./snap";

/**
 * Physics-based drag with momentum decay and edge snap zones.
 * Drag only activates after the pointer moves beyond DRAG_THRESHOLD pixels,
 * so single clicks and double-clicks are not intercepted.
 *
 * When the cursor approaches an edge during drag, onSnapZoneChange fires so the
 * caller can show a preview overlay. On pointer-up inside a snap zone the
 * momentum is cancelled and the widget is placed at the snap rect; onEnd
 * receives the snap size as a second argument so the caller can persist it.
 *
 * @param el                 - Element to move (position: absolute)
 * @param getZ               - Returns next z-index to bring el to front
 * @param handle             - If provided, drag only initiates from this element
 * @param onMove             - Called on every position update
 * @param onEnd              - Called when drag + momentum settle, with final pos.
 *                             snapSize is present only when a snap zone was applied.
 * @param onDragStart        - Called once when the drag threshold is exceeded
 * @param onSnapZoneChange   - Called when the active snap zone changes (null = none)
 * @returns cleanup function for useEffect
 */
export function initDrag(
  el: HTMLElement,
  getZ: () => number,
  handle?: HTMLElement,
  onMove?: () => void,
  onEnd?: (pos: { x: number; y: number }, snapSize?: { w: number; h: number; zone: SnapZone }) => void,
  onDragStart?: () => void,
  onSnapZoneChange?: (zone: SnapZone) => void,
): () => void {
  const INTERACTIVE    = "input, button, select, textarea, a, [contenteditable]";
  const DRAG_THRESHOLD = 4; // pixels before drag is committed

  let x = 0, y = 0, ox = 0, oy = 0;
  let vx = 0, vy = 0, prevMX = 0, prevMY = 0;
  let startMX = 0, startMY = 0;
  let pending  = false; // pointer down, waiting for threshold
  let dragging = false; // threshold exceeded, drag active
  let pointerId = -1;
  let rafId = 0;
  let currentSnapZone: SnapZone = null;

  const dragTrigger = handle ?? el;

  const clearSnapZone = (): void => {
    if (currentSnapZone !== null) {
      currentSnapZone = null;
      onSnapZoneChange?.(null);
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest(INTERACTIVE)) return;

    cancelAnimationFrame(rafId);
    pending  = true;
    dragging = false;
    vx = 0; vy = 0;
    pointerId = e.pointerId;

    x = parseFloat(el.style.left) || 0;
    y = parseFloat(el.style.top)  || 0;
    ox = e.clientX - x;
    oy = e.clientY - y;
    startMX = e.clientX;
    startMY = e.clientY;
    prevMX  = e.clientX;
    prevMY  = e.clientY;
  };

  const commitDrag = (e: PointerEvent): void => {
    pending  = false;
    dragging = true;
    el.setPointerCapture(pointerId);
    el.classList.add("is-dragging");
    el.style.zIndex = String(getZ());
    // Re-sync origin so the widget doesn't jump
    x  = parseFloat(el.style.left) || 0;
    y  = parseFloat(el.style.top)  || 0;
    ox = e.clientX - x;
    oy = e.clientY - y;
    onDragStart?.();
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!pending && !dragging) return;

    if (pending) {
      const dx = e.clientX - startMX;
      const dy = e.clientY - startMY;
      if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
      commitDrag(e);
    }

    vx = e.clientX - prevMX;
    vy = e.clientY - prevMY;
    prevMX = e.clientX;
    prevMY = e.clientY;

    const parent = (el.offsetParent as HTMLElement) ?? document.documentElement;
    const maxX = Math.max(0, parent.offsetWidth  - el.offsetWidth  - 4);
    const maxY = Math.max(0, parent.offsetHeight - el.offsetHeight - 4);

    x = Math.min(maxX, Math.max(0, Math.round(e.clientX - ox)));
    y = Math.min(maxY, Math.max(0, Math.round(e.clientY - oy)));
    el.style.left = `${x}px`;
    el.style.top  = `${y}px`;
    onMove?.();

    // Snap zone detection — only fires the callback when the zone changes
    if (onSnapZoneChange) {
      const zone = detectSnapZone(e.clientX, e.clientY, parent.offsetWidth, parent.offsetHeight);
      if (zone !== currentSnapZone) {
        currentSnapZone = zone;
        onSnapZoneChange(zone);
      }
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (pending) {
      // Released before threshold — was a click, not a drag
      pending = false;
      return;
    }
    if (!dragging) return;
    dragging = false;
    el.releasePointerCapture(e.pointerId);

    const snappedZone = currentSnapZone;
    clearSnapZone();

    // ── Snap branch ──────────────────────────────────────────────────────────
    if (snappedZone) {
      cancelAnimationFrame(rafId);
      el.classList.remove("is-dragging");

      const parent   = (el.offsetParent as HTMLElement) ?? document.documentElement;
      const snapRect = computeSnapRect(snappedZone, parent.offsetWidth, parent.offsetHeight);

      // Force a style recalc so the browser records the current drag position
      // as the CSS transition "from" state before we write the snap target.
      void el.getBoundingClientRect();

      el.style.left   = `${snapRect.pos[0]}px`;
      el.style.top    = `${snapRect.pos[1]}px`;
      el.style.width  = `${snapRect.size[0]}px`;
      el.style.height = `${snapRect.size[1]}px`;

      onEnd?.(
        { x: snapRect.pos[0], y: snapRect.pos[1] },
        { w: snapRect.size[0], h: snapRect.size[1], zone: snappedZone },
      );
      return;
    }

    // ── Normal momentum branch ───────────────────────────────────────────────
    el.classList.remove("is-dragging");

    const tick = (): void => {
      vx *= 0.84;
      vy *= 0.84;

      x += vx;
      y += vy;

      const parent = (el.offsetParent as HTMLElement) ?? document.documentElement;
      const maxX = Math.max(0, parent.offsetWidth  - el.offsetWidth  - 4);
      const maxY = Math.max(0, parent.offsetHeight - el.offsetHeight - 4);

      if (x < 0)    { x = 0;    vx *= -0.35; }
      if (y < 0)    { y = 0;    vy *= -0.35; }
      if (x > maxX) { x = maxX; vx *= -0.35; }
      if (y > maxY) { y = maxY; vy *= -0.35; }

      el.style.left = `${Math.round(x)}px`;
      el.style.top  = `${Math.round(y)}px`;
      onMove?.();

      if (Math.abs(vx) < 0.15 && Math.abs(vy) < 0.15) {
        onEnd?.({ x, y });
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  };

  // Cancel: abort gesture without applying snap or momentum
  const onPointerCancel = (): void => {
    if (!dragging && !pending) return;
    dragging = false;
    pending  = false;
    cancelAnimationFrame(rafId);
    try { el.releasePointerCapture(pointerId); } catch { /* already released */ }
    el.classList.remove("is-dragging");
    clearSnapZone();
  };

  dragTrigger.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointermove",   onPointerMove);
  el.addEventListener("pointerup",     onPointerUp);
  el.addEventListener("pointercancel", onPointerCancel);

  return () => {
    cancelAnimationFrame(rafId);
    clearSnapZone();
    dragTrigger.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove",   onPointerMove);
    el.removeEventListener("pointerup",     onPointerUp);
    el.removeEventListener("pointercancel", onPointerCancel);
  };
}
