import { describe, expect, it } from "vitest";
import { MAX_FLIGHT_DISTANCE, MIN_FIT_DISTANCE, MIN_FLIGHT_DISTANCE, MIN_REACH, fitDistance, flightDistance, radiusOf } from "./framing";

describe("flightDistance", () => {
  it("stands farther for neighbours that are farther, within limits", () => {
    expect(flightDistance(20)).toBeGreaterThan(flightDistance(10));
    expect(flightDistance(0)).toBeGreaterThanOrEqual(MIN_FLIGHT_DISTANCE);
    expect(flightDistance(1000)).toBe(MAX_FLIGHT_DISTANCE);
  });

  it("assumes a minimum reach for a node with no neighbours", () => {
    expect(flightDistance(0)).toBe(flightDistance(MIN_REACH));
    expect(flightDistance(MIN_REACH - 1)).toBe(flightDistance(MIN_REACH));
  });
});

describe("fitDistance", () => {
  it("grows with the radius and with a narrower screen", () => {
    expect(fitDistance(100, 55, 1.5)).toBeGreaterThan(fitDistance(50, 55, 1.5));
    expect(fitDistance(100, 55, 0.5)).toBeGreaterThan(fitDistance(100, 55, 1.5));
  });

  it("keeps the whole sphere inside the narrower field of view", () => {
    const radius = 60, fov = 55;
    const d = fitDistance(radius, fov, 2);
    expect(Math.asin(radius / d)).toBeLessThan((fov * Math.PI) / 360);
  });

  it("never comes closer than the minimum, and survives a zero-width screen", () => {
    expect(fitDistance(0, 55, 1)).toBe(MIN_FIT_DISTANCE);
    expect(Number.isFinite(fitDistance(10, 55, 0))).toBe(true);
  });
});

describe("radiusOf", () => {
  it("is the farthest point from the origin", () => {
    expect(radiusOf([[3, 4, 0], [0, 0, 1]])).toBe(5);
    expect(radiusOf([])).toBe(0);
  });
});
