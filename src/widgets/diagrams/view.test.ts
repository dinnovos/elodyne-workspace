import { describe, expect, it } from "vitest";
import { FIT_PADDING, MAX_FIT_ZOOM, MAX_ZOOM, MIN_ZOOM, fitView, panBy, zoomAround } from "./view";

describe("fitting", () => {
  it("shows a big picture whole and centred", () => {
    const v = fitView({ width: 2000, height: 1000 }, { width: 1000, height: 800 });
    expect(v.k).toBeCloseTo((1000 - 2 * FIT_PADDING) / 2000);
    expect(v.x).toBeCloseTo(FIT_PADDING);
    expect(v.y).toBeCloseTo((800 - 1000 * v.k) / 2);
  });

  it("does not blow a small picture up", () => {
    expect(fitView({ width: 100, height: 50 }, { width: 1000, height: 800 }).k).toBe(MAX_FIT_ZOOM);
  });

  it("copes with nothing to show or no room", () => {
    expect(fitView({ width: 0, height: 0 }, { width: 100, height: 100 })).toEqual({ x: 0, y: 0, k: 1 });
    expect(fitView({ width: 100, height: 100 }, { width: 0, height: 0 })).toEqual({ x: 0, y: 0, k: 1 });
  });
});

describe("zoom and pan", () => {
  it("keeps the point under the pointer where it is", () => {
    const view = { x: 30, y: 10, k: 1 };
    const anchor = { x: 200, y: 120 };
    const world = { x: (anchor.x - view.x) / view.k, y: (anchor.y - view.y) / view.k };
    const next = zoomAround(view, 2, anchor);
    expect(next.k).toBe(2);
    expect(world.x * next.k + next.x).toBeCloseTo(anchor.x);
    expect(world.y * next.k + next.y).toBeCloseTo(anchor.y);
  });

  it("stays between its limits", () => {
    expect(zoomAround({ x: 0, y: 0, k: 3.9 }, 10, { x: 0, y: 0 }).k).toBe(MAX_ZOOM);
    expect(zoomAround({ x: 0, y: 0, k: 0.11 }, 0.01, { x: 0, y: 0 }).k).toBe(MIN_ZOOM);
  });

  it("moves with the hand", () => {
    expect(panBy({ x: 1, y: 2, k: 3 }, 10, -5)).toEqual({ x: 11, y: -3, k: 3 });
  });
});
