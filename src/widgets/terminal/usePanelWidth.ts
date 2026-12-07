// The width of the terminal's side panel: dragged by its edge or moved with the arrow keys, kept
// between a minimum and a share of the widget, and remembered between sessions.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

export const PANEL_STORAGE_KEY = "elodyne.terminalPanelWidth";
export const PANEL_MIN_PX = 260;
export const PANEL_DEFAULT_PX = 360;
/** The panel never takes more than this share of the widget. */
export const PANEL_MAX_SHARE = 0.6;
/** The terminal always keeps at least this much. */
export const TERMINAL_MIN_PX = 240;
export const PANEL_KEY_STEP_PX = 16;
export const PANEL_KEY_BIG_STEP_PX = 64;

export function clampPanelWidth(width: number, bodyWidth: number): number {
  const max = Math.max(PANEL_MIN_PX, Math.min(bodyWidth * PANEL_MAX_SHARE, bodyWidth - TERMINAL_MIN_PX));
  return Math.round(Math.min(Math.max(width, PANEL_MIN_PX), max));
}

function stored(): number {
  try {
    const value = Number(window.localStorage.getItem(PANEL_STORAGE_KEY));
    return Number.isFinite(value) && value > 0 ? value : PANEL_DEFAULT_PX;
  } catch {
    return PANEL_DEFAULT_PX;
  }
}

export interface PanelResizer {
  width: number;
  max: number;
  dragging: boolean;
  separatorProps: {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLDivElement>) => void;
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  };
}

/** `bodyRef` is the box holding the terminal and the panel side by side. */
export function usePanelWidth(bodyRef: RefObject<HTMLElement | null>): PanelResizer {
  const [wanted, setWanted] = useState(stored);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    setBodyWidth(body.getBoundingClientRect().width);
    const observer = new ResizeObserver(entries => setBodyWidth(entries[0].contentRect.width));
    observer.observe(body);
    return () => observer.disconnect();
  }, [bodyRef]);

  const width = bodyWidth > 0 ? clampPanelWidth(wanted, bodyWidth) : wanted;
  const max = bodyWidth > 0 ? clampPanelWidth(Number.MAX_SAFE_INTEGER, bodyWidth) : PANEL_DEFAULT_PX;

  const choose = useCallback((next: number) => {
    const clamped = bodyWidth > 0 ? clampPanelWidth(next, bodyWidth) : next;
    setWanted(clamped);
    try { window.localStorage.setItem(PANEL_STORAGE_KEY, String(clamped)); } catch { /* not remembered */ }
  }, [bodyWidth]);

  const separatorProps: PanelResizer["separatorProps"] = {
    onPointerDown: e => {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startWidth: width };
      setDragging(true);
    },
    // The panel is on the right: moving left makes it wider.
    onPointerMove: e => {
      if (drag.current) choose(drag.current.startWidth + (drag.current.startX - e.clientX));
    },
    onPointerUp: e => {
      drag.current = null;
      setDragging(false);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    },
    onPointerCancel: () => { drag.current = null; setDragging(false); },
    onKeyDown: e => {
      const step = e.shiftKey ? PANEL_KEY_BIG_STEP_PX : PANEL_KEY_STEP_PX;
      if (e.key === "ArrowLeft") choose(width + step);
      else if (e.key === "ArrowRight") choose(width - step);
      else if (e.key === "Home") choose(PANEL_MIN_PX);
      else if (e.key === "End") choose(max);
      else return;
      e.preventDefault();
    },
  };

  return { width, max, dragging, separatorProps };
}
