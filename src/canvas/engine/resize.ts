/**
 * Pointer-capture resize handler for SE corner.
 * Updates el dimensions directly on the DOM — no React re-renders during drag.
 * Calls onEnd with the final size so the store can persist it.
 */
export function initResize(
  el: HTMLElement,
  handle: HTMLElement,
  minW: number,
  minH: number,
  getMaxW: () => number,
  getMaxH: () => number,
  onEnd: (size: { w: number; h: number }) => void,
): () => void {
  let startX = 0;
  let startY = 0;
  let startW = 0;
  let startH = 0;
  let active  = false;

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    active  = true;
    startX  = e.clientX;
    startY  = e.clientY;
    startW  = el.offsetWidth;
    startH  = el.offsetHeight;

    handle.setPointerCapture(e.pointerId);
    el.classList.add("is-resizing");
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!active) return;
    const dx   = e.clientX - startX;
    const dy   = e.clientY - startY;
    const newW = Math.round(Math.min(getMaxW(), Math.max(minW, startW + dx)));
    const newH = Math.round(Math.min(getMaxH(), Math.max(minH, startH + dy)));
    el.style.width  = `${newW}px`;
    el.style.height = `${newH}px`;
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!active) return;
    active = false;
    handle.releasePointerCapture(e.pointerId);
    el.classList.remove("is-resizing");
    onEnd({ w: el.offsetWidth, h: el.offsetHeight });
  };

  handle.addEventListener("pointerdown",  onPointerDown);
  handle.addEventListener("pointermove",  onPointerMove);
  handle.addEventListener("pointerup",    onPointerUp);
  handle.addEventListener("pointercancel", onPointerUp);

  return () => {
    handle.removeEventListener("pointerdown",  onPointerDown);
    handle.removeEventListener("pointermove",  onPointerMove);
    handle.removeEventListener("pointerup",    onPointerUp);
    handle.removeEventListener("pointercancel", onPointerUp);
  };
}
