import { describe, expect, it } from "vitest";
import { dragOutcome, FOLD_SLACK_PX, layoutPanels, LIMITS, maxWidth, STRIP_PX, TERMINAL_MIN_PX, type SideState } from "./panelLayout";

const open = (width: number): SideState => ({ width, folded: false });
const folded = (width: number): SideState => ({ width, folded: true });

function layout(body: number, left: SideState, right: SideState, present = { left: true, right: true }) {
  return layoutPanels(body, { present: present.left, state: left }, { present: present.right, state: right });
}

describe("layoutPanels", () => {
  it("gives each panel the width chosen when there is room", () => {
    const l = layout(1200, open(220), open(380));
    expect(l.left).toEqual({ mode: "open", width: 220 });
    expect(l.right).toEqual({ open: true, width: 380 });
    expect(l.auto).toBe(false);
  });

  it("keeps a folded list as a strip and a folded right panel closed, remembering nothing here", () => {
    const l = layout(1200, folded(220), folded(380));
    expect(l.left).toEqual({ mode: "strip", width: STRIP_PX });
    expect(l.right).toEqual({ open: false, width: 0 });
    expect(l.auto).toBe(false);
  });

  it("has no list at all for a widget without one", () => {
    expect(layout(1200, open(220), open(380), { left: false, right: true }).left).toEqual({ mode: "none", width: 0 });
  });

  it("never takes more than its share of the widget", () => {
    const l = layout(1000, open(900), open(900));
    expect(l.left.width).toBeLessThanOrEqual(1000 * LIMITS.left.share);
    expect(l.right.width).toBeLessThanOrEqual(1000 * LIMITS.right.share);
  });

  it("never goes under its minimum while it is open", () => {
    const l = layout(1200, open(10), open(10));
    expect(l.left.width).toBe(LIMITS.left.min);
    expect(l.right.width).toBe(LIMITS.right.min);
  });

  it("keeps the terminal at its minimum: the right panel gives way first, then the list", () => {
    const body = 900;
    const l = layout(body, open(300), open(500));
    expect(body - l.left.width - l.right.width).toBeGreaterThanOrEqual(TERMINAL_MIN_PX);
    expect(l.right.width).toBe(LIMITS.right.min);
    expect(l.left.width).toBeGreaterThanOrEqual(LIMITS.left.min);
    expect(l.auto).toBe(false);
  });

  it("folds both by itself when even the minimums leave the terminal too small", () => {
    const l = layout(700, open(220), open(360));
    expect(l.left).toEqual({ mode: "strip", width: STRIP_PX });
    expect(l.right.open).toBe(false);
    expect(l.auto).toBe(true);
  });

  it("is not 'auto' when nothing was open to fold", () => {
    expect(layout(420, folded(220), folded(360)).auto).toBe(false);
  });

  it("a panel that was folded by the person takes no room from the terminal", () => {
    const l = layout(800, open(220), folded(360));
    expect(l.left.width).toBe(220);
    expect(l.right.open).toBe(false);
  });
});

describe("maxWidth", () => {
  it("leaves the terminal its minimum and the other panel its width", () => {
    expect(maxWidth("right", 1200, 220)).toBe(Math.min(1200 * LIMITS.right.share, 1200 - TERMINAL_MIN_PX - 220));
  });

  it("is never under the minimum, even in a tiny widget", () => {
    expect(maxWidth("left", 300, 0)).toBe(LIMITS.left.min);
  });
});

describe("dragOutcome", () => {
  const max = 500;
  it("clamps to the minimum and the maximum", () => {
    expect(dragOutcome("right", 270, max)).toEqual({ width: 270, foldOnRelease: false });
    expect(dragOutcome("right", 900, max).width).toBe(max);
  });

  it("a little under the minimum still keeps the minimum", () => {
    const o = dragOutcome("right", LIMITS.right.min - FOLD_SLACK_PX, max);
    expect(o).toEqual({ width: LIMITS.right.min, foldOnRelease: false });
  });

  it("further under the minimum folds on release", () => {
    const o = dragOutcome("left", LIMITS.left.min - FOLD_SLACK_PX - 1, max);
    expect(o.foldOnRelease).toBe(true);
    expect(o.width).toBe(LIMITS.left.min);
  });
});
