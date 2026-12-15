import { describe, expect, it } from "vitest";
import { computeSnapRect, detectSnapZone } from "./snap";

const STAGE_W = 1200;
const STAGE_H = 800;
const SIDE_MARGIN = 8;

// The QuickBar floats 28px above the bottom and is 44px tall.
const QUICKBAR_TOP_FROM_BOTTOM = 72;

describe("maximize rect", () => {
  it("ends just above the QuickBar, with the same margin as the sides", () => {
    const { pos, size } = computeSnapRect("maximize", STAGE_W, STAGE_H);
    expect(STAGE_H - (pos[1] + size[1])).toBe(QUICKBAR_TOP_FROM_BOTTOM + SIDE_MARGIN);
  });

  it("sits as close to the top of the world as to its sides", () => {
    const { pos } = computeSnapRect("maximize", STAGE_W, STAGE_H);
    expect(pos[1]).toBe(SIDE_MARGIN);
    expect(pos[0]).toBe(SIDE_MARGIN);
  });

  it("starts at the same height as the half-screen zones", () => {
    const top = computeSnapRect("maximize", STAGE_W, STAGE_H).pos[1];
    expect(computeSnapRect("left", STAGE_W, STAGE_H).pos[1]).toBe(top);
    expect(computeSnapRect("top-right", STAGE_W, STAGE_H).pos[1]).toBe(top);
  });
});

describe("detectSnapZone", () => {
  it("still maximizes from a band at the very top, wider than the margin", () => {
    expect(detectSnapZone(600, 30, STAGE_W, STAGE_H)).toBe("maximize");
    expect(detectSnapZone(600, 60, STAGE_W, STAGE_H)).toBeNull();
  });
});
