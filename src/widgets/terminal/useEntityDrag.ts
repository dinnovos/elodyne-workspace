// Dragging a saved item onto the terminal. Done with pointer events and not the browser's own
// drag and drop: the desktop shell (Tauri on Windows) takes that one over, and its ghost image
// cannot be styled. The ghost follows the pointer by moving one element directly (no render per
// movement), and only the changes that matter reach React: the drag starting, the pointer entering
// or leaving the terminal, and the drag ending.

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { Entity } from "../history/api";

/** How far the pointer must move before a press becomes a drag, so a plain click is still a click. */
export const DRAG_START_PX = 6;
/** Keeps the ghost off the pointer so it never hides what is under it. */
const GHOST_OFFSET_PX = 14;
const DRAGGING_BODY_CLASS = "sc-dragging";

export interface EntityDragState {
  entity: Entity;
  /** The pointer is over the drop target. */
  over: boolean;
}

export interface EntityDrag {
  drag: EntityDragState | null;
  /** Start tracking a press on an item; `onDrop` runs if the drag ends over the target. */
  begin: (entity: Entity, event: ReactPointerEvent, onDrop: () => void) => void;
  /** Ref for the ghost element: it is placed at the pointer as soon as it exists. */
  ghostRef: (element: HTMLElement | null) => void;
}

function inside(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function useEntityDrag(targetRef: RefObject<HTMLElement | null>): EntityDrag {
  const [drag, setDrag] = useState<EntityDragState | null>(null);
  const ghost = useRef<HTMLElement | null>(null);
  const point = useRef({ x: 0, y: 0 });
  const stop = useRef<(() => void) | null>(null);

  const place = useCallback(() => {
    ghost.current?.style.setProperty("transform", `translate(${point.current.x + GHOST_OFFSET_PX}px, ${point.current.y + GHOST_OFFSET_PX}px)`);
  }, []);

  const ghostRef = useCallback((element: HTMLElement | null) => {
    ghost.current = element;
    if (element) place();
  }, [place]);

  const begin = useCallback((entity: Entity, event: ReactPointerEvent, onDrop: () => void) => {
    // The mouse's main button or a pen; a finger scrolls the list instead.
    if (event.button !== 0 || event.pointerType === "touch") return;
    stop.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let over = false;
    /** Esc during the drag: nothing is dropped, but the click that follows the release is still swallowed. */
    let cancelled = false;

    const finish = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", cancel);
      document.body.classList.remove(DRAGGING_BODY_CLASS);
      setDrag(null);
      stop.current = null;
    };
    const cancel = () => finish();

    const onMove = (e: PointerEvent) => {
      if (cancelled) return;
      point.current = { x: e.clientX, y: e.clientY };
      if (!active) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_START_PX) return;
        active = true;
        document.body.classList.add(DRAGGING_BODY_CLASS);
        window.getSelection()?.removeAllRanges();
        setDrag({ entity, over: false });
      }
      place();
      const target = targetRef.current;
      const nowOver = target !== null && inside(target.getBoundingClientRect(), e.clientX, e.clientY);
      if (nowOver !== over) {
        over = nowOver;
        setDrag({ entity, over });
      }
    };

    const onUp = () => {
      const dropped = active && over && !cancelled;
      if (active) {
        // The click that follows a drag must not open the item that was dragged.
        const swallow = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      }
      finish();
      if (dropped) onDrop();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !active || cancelled) return;
      e.stopPropagation();
      cancelled = true;
      over = false;
      document.body.classList.remove(DRAGGING_BODY_CLASS);
      setDrag(null);
    };

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", cancel);
    stop.current = finish;
  }, [place, targetRef]);

  useEffect(() => () => stop.current?.(), []);

  return { drag, begin, ghostRef };
}
