// How many widget buttons the bottom bar can show before the rest go behind "⋯". Pure, so it can be
// tested without a layout engine (jsdom has none): it works from the window's width, which also
// bounds the bar in CSS (`.quickbar-inner`: BAR_MAX_WIDTH and BAR_SIDE_MARGIN mirror its max-width).

export const BUTTON_SIZE = 30;
export const BUTTON_GAP = 4;
export const BAR_MAX_WIDTH = 760;
export const BAR_SIDE_MARGIN = 120;
/** Padding, border, the settings and layout buttons and the separators: what is not widgets or tabs. */
const BAR_RESERVED = 140;
/** What the desktop tabs keep for themselves; they scroll when they need more. */
const TABS_MIN_WIDTH = 170;

const SLOT = BUTTON_SIZE + BUTTON_GAP;

export function barWidth(viewportWidth: number): number {
  return Math.max(0, Math.min(BAR_MAX_WIDTH, viewportWidth - BAR_SIDE_MARGIN));
}

/**
 * How many of `total` widget buttons are drawn in the bar. When they do not all fit, one slot is
 * kept for the "⋯" button and the rest are reached through it; with no room at all only "⋯" shows.
 */
export function visibleButtons(total: number, viewportWidth: number): number {
  const available = barWidth(viewportWidth) - BAR_RESERVED - TABS_MIN_WIDTH;
  const fitAll = Math.floor(available / SLOT);
  if (total <= fitAll) return total;
  return Math.max(0, Math.floor((available - SLOT) / SLOT));
}
