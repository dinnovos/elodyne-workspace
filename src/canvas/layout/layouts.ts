import type { Vec2 } from "../engine/types";
import type { WidgetRecord } from "./types";

export interface LayoutSlot {
  col:     number;
  row:     number;
  colSpan: number;
  rowSpan: number;
}

export interface LayoutTemplate {
  id:    string;
  label: string;
  cols:  number;
  rows:  number;
  slots: LayoutSlot[];
}

// Pixels between widgets
const GAP = 8;

// Canvas insets in ed-world space (it already starts below the 32px titlebar): QuickBar bottom (its top edge is 72px up: 28 + 44), small margins
const INSET = { top: 8, bottom: 80, left: 8, right: 8 };

export const LAYOUT_TEMPLATES: LayoutTemplate[] = [
  {
    id: "cols-2",
    label: "2 columnas",
    cols: 2,
    rows: 1,
    slots: [
      { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 0, colSpan: 1, rowSpan: 1 },
    ],
  },
  {
    id: "cols-3",
    label: "3 columnas",
    cols: 3,
    rows: 1,
    slots: [
      { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 2, row: 0, colSpan: 1, rowSpan: 1 },
    ],
  },
  {
    id: "grid-2x2",
    label: "Grid 2×2",
    cols: 2,
    rows: 2,
    slots: [
      { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 0, row: 1, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 1, colSpan: 1, rowSpan: 1 },
    ],
  },
  {
    id: "grid-3x3",
    label: "Grid 3×3",
    cols: 3,
    rows: 3,
    slots: [
      { col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 2, row: 0, colSpan: 1, rowSpan: 1 },
      { col: 0, row: 1, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 1, colSpan: 1, rowSpan: 1 },
      { col: 2, row: 1, colSpan: 1, rowSpan: 1 },
      { col: 0, row: 2, colSpan: 1, rowSpan: 1 },
      { col: 1, row: 2, colSpan: 1, rowSpan: 1 },
      { col: 2, row: 2, colSpan: 1, rowSpan: 1 },
    ],
  },
  {
    // Uses 6 logical columns (LCM of 2 and 3) so both rows divide evenly
    id: "rows-2-3",
    label: "2 arriba · 3 abajo",
    cols: 6,
    rows: 2,
    slots: [
      { col: 0, row: 0, colSpan: 3, rowSpan: 1 },
      { col: 3, row: 0, colSpan: 3, rowSpan: 1 },
      { col: 0, row: 1, colSpan: 2, rowSpan: 1 },
      { col: 2, row: 1, colSpan: 2, rowSpan: 1 },
      { col: 4, row: 1, colSpan: 2, rowSpan: 1 },
    ],
  },
];

/**
 * Distributes visible widgets across the template slots.
 * Widgets are sorted by zIndex descending (most recently focused first).
 * Widgets beyond the number of slots are left untouched.
 */
export function computeLayout(
  template: LayoutTemplate,
  widgets: WidgetRecord[],
): Array<{ id: string; pos: Vec2; size: Vec2 }> {
  const visible = [...widgets]
    .filter(w => !w.minimized)
    .sort((a, b) => b.zIndex - a.zIndex);

  const canvasW = window.innerWidth;
  const canvasH = window.innerHeight;
  const usableW = canvasW - INSET.left - INSET.right;
  const usableH = canvasH - INSET.top  - INSET.bottom;

  // Unit cell size for a 1×1 slot
  const cellW = (usableW - GAP * (template.cols - 1)) / template.cols;
  const cellH = (usableH - GAP * (template.rows - 1)) / template.rows;

  return template.slots.slice(0, visible.length).map((slot, i) => ({
    id:  visible[i].id,
    pos: [
      Math.round(INSET.left + slot.col * (cellW + GAP)),
      Math.round(INSET.top  + slot.row * (cellH + GAP)),
    ] as Vec2,
    size: [
      Math.round(cellW * slot.colSpan + GAP * (slot.colSpan - 1)),
      Math.round(cellH * slot.rowSpan + GAP * (slot.rowSpan - 1)),
    ] as Vec2,
  }));
}
