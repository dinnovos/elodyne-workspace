import { describe, expect, it } from "vitest";
import { barWidth, visibleButtons, BAR_MAX_WIDTH } from "./widgetBarFit";

describe("barWidth", () => {
  it("is capped on wide windows and leaves a margin on narrow ones", () => {
    expect(barWidth(2560)).toBe(BAR_MAX_WIDTH);
    expect(barWidth(600)).toBe(480);
  });

  it("never goes below zero", () => {
    expect(barWidth(50)).toBe(0);
  });
});

describe("visibleButtons", () => {
  it("shows every button when there is room", () => {
    expect(visibleButtons(8, 1440)).toBe(8);
    expect(visibleButtons(0, 1440)).toBe(0);
  });

  it("keeps a slot for the more button when they do not all fit", () => {
    // 700 px window: 580 px bar, 270 px free: seven slots, so eight buttons do not fit and one slot is for "⋯".
    expect(visibleButtons(8, 700)).toBe(6);
  });

  it("shows only the more button when there is no room at all", () => {
    expect(visibleButtons(6, 300)).toBe(0);
  });

  it("never shows more buttons than there are", () => {
    for (const width of [300, 500, 700, 900, 1440]) {
      expect(visibleButtons(3, width)).toBeLessThanOrEqual(3);
    }
  });

  it("shows more as the window grows, never fewer", () => {
    let last = -1;
    for (let width = 200; width <= 1600; width += 20) {
      const now = visibleButtons(8, width);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
  });
});
