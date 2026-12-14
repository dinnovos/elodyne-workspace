// How the two side panels of the Agente widget share its width with the terminal: the sessions list on
// the left, the conversation panel on the right. Each has a minimum, a share it may not pass, and a
// folded form (the list becomes a strip of dots, the right panel disappears). The terminal never gets
// narrower than TERMINAL_MIN_PX: when the widget is too small the panels give way first. All pure.

export type Side = "left" | "right";

/** The terminal always keeps at least this much. */
export const TERMINAL_MIN_PX = 360;
/** The folded sessions list: a strip with a dot per session. */
export const STRIP_PX = 52;
/** Dragging this far under the minimum (or more) means "fold on release". */
export const FOLD_SLACK_PX = 30;
export const KEY_STEP_PX = 16;
export const KEY_BIG_STEP_PX = 64;

export interface SideLimits {
  min: number;
  initial: number;
  /** The panel never takes more than this share of the widget. */
  share: number;
}

export const LIMITS: Record<Side, SideLimits> = {
  left: { min: 180, initial: 210, share: 0.35 },
  right: { min: 260, initial: 360, share: 0.6 },
};

export interface SideState {
  /** The width the person chose (kept while folded, so unfolding brings it back). */
  width: number;
  folded: boolean;
}

export interface PanelLayout {
  /** `strip`: folded to the dots; `none`: this widget has no list. */
  left: { mode: "open" | "strip" | "none"; width: number };
  right: { open: boolean; width: number };
  /** True when the widget was too small and the panels folded by themselves (nothing is saved). */
  auto: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
}

/** The widest a panel may be: its share of the widget, and what the terminal and the other panel leave. */
export function maxWidth(side: Side, body: number, otherWidth: number): number {
  const limits = LIMITS[side];
  return Math.max(limits.min, Math.min(body * limits.share, body - TERMINAL_MIN_PX - otherWidth));
}

export function layoutPanels(
  body: number,
  left: { present: boolean; state: SideState },
  right: { present: boolean; state: SideState },
): PanelLayout {
  const leftOpen = left.present && !left.state.folded;
  const rightOpen = right.present && !right.state.folded;
  let leftWidth = leftOpen ? clamp(left.state.width, LIMITS.left.min, body * LIMITS.left.share) : 0;
  let rightWidth = rightOpen ? clamp(right.state.width, LIMITS.right.min, body * LIMITS.right.share) : 0;
  const stripWidth = left.present && !leftOpen ? STRIP_PX : 0;
  const room = body - TERMINAL_MIN_PX;

  // Too wide for the terminal: the right panel gives way first, then the list, down to their minimums.
  let excess = leftWidth + rightWidth + stripWidth - room;
  if (excess > 0 && rightOpen) {
    const give = Math.min(excess, rightWidth - LIMITS.right.min);
    rightWidth -= give;
    excess -= give;
  }
  if (excess > 0 && leftOpen) {
    const give = Math.min(excess, leftWidth - LIMITS.left.min);
    leftWidth -= give;
    excess -= give;
  }
  if (excess > 0) {
    // Not even the minimums fit: both fold, and the person's choice is left as it was.
    return {
      left: { mode: left.present ? "strip" : "none", width: left.present ? STRIP_PX : 0 },
      right: { open: false, width: 0 },
      auto: leftOpen || rightOpen,
    };
  }
  return {
    left: { mode: !left.present ? "none" : leftOpen ? "open" : "strip", width: leftOpen ? leftWidth : stripWidth },
    right: { open: rightOpen, width: rightWidth },
    auto: false,
  };
}

export interface DragOutcome {
  /** The width the panel takes while the pointer is here. */
  width: number;
  /** Letting go here folds the panel. */
  foldOnRelease: boolean;
}

/** `raw`: the width the pointer asks for; `max`: from `maxWidth`. */
export function dragOutcome(side: Side, raw: number, max: number): DragOutcome {
  const { min } = LIMITS[side];
  return { width: clamp(raw, min, max), foldOnRelease: raw < min - FOLD_SLACK_PX };
}
