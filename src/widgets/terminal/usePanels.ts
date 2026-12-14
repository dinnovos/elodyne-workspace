// The two side panels of the Agente widget (sessions list on the left, conversation on the right):
// their widths, dragged by the edge or moved with the arrow keys, and whether each is folded (a drag
// under the minimum, a double click on the edge, Enter on it, or the panel's own button). Both are
// remembered, per side, between sessions; the sizes themselves come from `panelLayout`.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import {
  KEY_BIG_STEP_PX, KEY_STEP_PX, LIMITS, dragOutcome, layoutPanels, maxWidth,
  type PanelLayout, type Side, type SideState,
} from "./panelLayout";

export const PANEL_STORAGE_KEYS: Record<Side, string> = {
  left: "elodyne.agentPanel.left",
  right: "elodyne.agentPanel.right",
};
/** Where the right panel's width was kept before it could fold. */
export const LEGACY_RIGHT_WIDTH_KEY = "elodyne.terminalPanelWidth";

function parseWidth(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function readSide(side: Side, storage: Pick<Storage, "getItem"> = window.localStorage): SideState {
  const fallback: SideState = { width: LIMITS[side].initial, folded: false };
  try {
    const raw = storage.getItem(PANEL_STORAGE_KEYS[side]);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        return { width: parseWidth(record.width, fallback.width), folded: record.folded === true };
      }
      return fallback;
    }
    if (side === "right") return { ...fallback, width: parseWidth(Number(storage.getItem(LEGACY_RIGHT_WIDTH_KEY)), fallback.width) };
  } catch { /* an unreadable value is the default */ }
  return fallback;
}

function writeSide(side: Side, state: SideState): void {
  try { window.localStorage.setItem(PANEL_STORAGE_KEYS[side], JSON.stringify(state)); } catch { /* not remembered */ }
}

export interface PanelEdge {
  side: Side;
  /** The width it has on screen (0 when closed). */
  width: number;
  max: number;
  min: number;
  dragging: boolean;
  /** Letting go now folds the panel. */
  foldOnRelease: boolean;
  /** The person's choice; false while the widget is too small even if this is false. */
  folded: boolean;
  toggle: () => void;
  separatorProps: {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLDivElement>) => void;
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
    onDoubleClick: () => void;
  };
}

export interface Panels {
  layout: PanelLayout;
  left: PanelEdge;
  right: PanelEdge;
}

interface Drag { side: Side; startX: number; startWidth: number }

/** `bodyRef` is the box holding the list, the terminal and the panel side by side. */
export function usePanels(bodyRef: RefObject<HTMLElement | null>, present: { left: boolean; right: boolean }): Panels {
  const [state, setState] = useState<Record<Side, SideState>>(() => ({ left: readSide("left"), right: readSide("right") }));
  const [bodyWidth, setBodyWidth] = useState(0);
  const [dragging, setDragging] = useState<{ side: Side; foldOnRelease: boolean } | null>(null);
  const drag = useRef<Drag | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    setBodyWidth(body.getBoundingClientRect().width);
    const observer = new ResizeObserver(entries => setBodyWidth(entries[0].contentRect.width));
    observer.observe(body);
    return () => observer.disconnect();
  }, [bodyRef]);

  // Until the widget has been measured nothing is laid out against a width of zero.
  const measured = bodyWidth > 0;
  const layout = measured
    ? layoutPanels(bodyWidth, { present: present.left, state: state.left }, { present: present.right, state: state.right })
    : layoutPanels(Number.MAX_SAFE_INTEGER / 4, { present: present.left, state: state.left }, { present: present.right, state: state.right });
  const shown: Record<Side, number> = { left: layout.left.mode === "open" ? layout.left.width : 0, right: layout.right.open ? layout.right.width : 0 };

  const update = useCallback((side: Side, next: SideState, persist: boolean) => {
    setState(prev => ({ ...prev, [side]: next }));
    if (persist) writeSide(side, next);
  }, []);

  const limitFor = (side: Side) => maxWidth(side, bodyWidth, shown[side === "left" ? "right" : "left"]);

  const edge = (side: Side): PanelEdge => {
    const current = stateRef.current[side];
    const sign = side === "left" ? 1 : -1;
    const max = measured ? limitFor(side) : LIMITS[side].initial;
    const toggle = () => update(side, { ...stateRef.current[side], folded: !stateRef.current[side].folded }, true);
    const choose = (width: number) => update(side, { width: dragOutcome(side, width, max).width, folded: false }, true);
    const width = shown[side];
    return {
      side,
      width,
      max,
      min: LIMITS[side].min,
      dragging: dragging?.side === side,
      foldOnRelease: dragging?.side === side && dragging.foldOnRelease,
      folded: current.folded,
      toggle,
      separatorProps: {
        onPointerDown: e => {
          // Folded or too small to hold the panel: nothing to drag, the button or a double click opens it.
          if (width === 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { side, startX: e.clientX, startWidth: width };
          setDragging({ side, foldOnRelease: false });
        },
        onPointerMove: e => {
          const d = drag.current;
          if (!d || d.side !== side) return;
          const outcome = dragOutcome(side, d.startWidth + sign * (e.clientX - d.startX), max);
          update(side, { width: outcome.width, folded: false }, false);
          setDragging({ side, foldOnRelease: outcome.foldOnRelease });
        },
        onPointerUp: e => {
          const d = drag.current;
          drag.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          if (!d || d.side !== side) { setDragging(null); return; }
          const fold = dragging?.side === side && dragging.foldOnRelease;
          update(side, { width: stateRef.current[side].width, folded: fold }, true);
          setDragging(null);
        },
        onPointerCancel: () => {
          drag.current = null;
          setDragging(null);
          update(side, stateRef.current[side], true);
        },
        onKeyDown: e => {
          if (e.key === "Enter") { toggle(); e.preventDefault(); return; }
          // Folded, only Enter opens it: an arrow has no width to move.
          if (width === 0) return;
          const step = e.shiftKey ? KEY_BIG_STEP_PX : KEY_STEP_PX;
          const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
          const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
          if (e.key === grow) choose(width + step);
          else if (e.key === shrink) choose(width - step);
          else if (e.key === "Home") choose(LIMITS[side].min);
          else if (e.key === "End") choose(max);
          else return;
          e.preventDefault();
        },
        onDoubleClick: toggle,
      },
    };
  };

  return { layout, left: edge("left"), right: edge("right") };
}
