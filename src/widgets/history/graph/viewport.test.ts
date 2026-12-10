import { describe, expect, it } from "vitest";
import {
  MAX_FIT_ZOOM, MAX_ZOOM, MIN_ZOOM, clampZoom, fitCamera, flightCamera, lerpCamera, panCamera, screenToWorld, worldToScreen, zoomAround,
  type Camera2D,
} from "./viewport";

const size = { width: 600, height: 400 };

describe("fitCamera", () => {
  it("centres on the points and shows all of them, whichever side is tighter", () => {
    const wide = fitCamera([[-100, 0, 0], [100, 0, 0]], size);
    expect(wide.x).toBe(0);
    for (const x of [-100, 100]) {
      const [px] = worldToScreen(wide, size, [x, 0]);
      expect(px).toBeGreaterThanOrEqual(0);
      expect(px).toBeLessThanOrEqual(size.width);
    }
    const tall = fitCamera([[0, -100, 0], [0, 100, 0]], size);
    for (const y of [-100, 100]) {
      const [, py] = worldToScreen(tall, size, [0, y]);
      expect(py).toBeGreaterThanOrEqual(0);
      expect(py).toBeLessThanOrEqual(size.height);
    }
  });

  it("centres on the middle of the points, not on the origin", () => {
    const camera = fitCamera([[10, 20, 0], [30, 40, 0]], size);
    expect([camera.x, camera.y]).toEqual([20, 30]);
  });

  it("does not blow up a graph of one node, and copes with none", () => {
    expect(fitCamera([[0, 0, 0]], size).zoom).toBe(MAX_FIT_ZOOM);
    expect(fitCamera([], size)).toEqual({ x: 0, y: 0, zoom: MAX_FIT_ZOOM });
  });

  it("never goes beyond the zoom limits, however large the graph", () => {
    expect(fitCamera([[-5000, 0, 0], [5000, 0, 0]], size).zoom).toBe(MIN_ZOOM);
  });
});

describe("flightCamera", () => {
  it("looks at the node and keeps its farthest neighbour in view", () => {
    const camera = flightCamera([5, 6, 0], 30, size);
    expect([camera.x, camera.y]).toEqual([5, 6]);
    const [px, py] = worldToScreen(camera, size, [5 + 30, 6]);
    expect(px).toBeLessThanOrEqual(size.width);
    expect(py).toBeGreaterThanOrEqual(0);
  });

  it("comes closer for a node with few and near neighbours than for one with far ones", () => {
    expect(flightCamera([0, 0, 0], 10, size).zoom).toBeGreaterThan(flightCamera([0, 0, 0], 40, size).zoom);
  });

  it("assumes some reach for a node with no neighbours, and stays within the limits", () => {
    const alone = flightCamera([0, 0, 0], 0, size);
    expect(alone.zoom).toBeLessThanOrEqual(MAX_ZOOM);
    expect(alone.zoom).toBe(flightCamera([0, 0, 0], 1, size).zoom);
    expect(flightCamera([0, 0, 0], 100000, size).zoom).toBe(MIN_ZOOM);
  });
});

describe("panning and zooming", () => {
  const camera: Camera2D = { x: 10, y: -4, zoom: 5 };

  it("a drag moves what is under the pointer by as many pixels as the pointer moved", () => {
    const moved = panCamera(camera, 50, -20);
    const before = worldToScreen(camera, size, [12, 3]);
    const after = worldToScreen(moved, size, [12, 3]);
    expect(after[0] - before[0]).toBeCloseTo(50);
    expect(after[1] - before[1]).toBeCloseTo(-20);
  });

  it("zooming keeps the point under the pointer where it was", () => {
    const anchor = { x: 450, y: 120 };
    const world = screenToWorld(camera, size, [anchor.x, anchor.y]);
    const zoomed = zoomAround(camera, 1.8, anchor, size);
    expect(zoomed.zoom).toBeCloseTo(9);
    const back = worldToScreen(zoomed, size, world);
    expect(back[0]).toBeCloseTo(anchor.x);
    expect(back[1]).toBeCloseTo(anchor.y);
  });

  it("zooming at the middle of the screen does not move the camera", () => {
    const zoomed = zoomAround(camera, 2, { x: 300, y: 200 }, size);
    expect([zoomed.x, zoomed.y]).toEqual([10, -4]);
  });

  it("stops at the limits and does not drift when it cannot zoom any further", () => {
    const anchor = { x: 100, y: 50 };
    const out = zoomAround({ x: 0, y: 0, zoom: MIN_ZOOM }, 0.1, anchor, size);
    expect(out).toEqual({ x: 0, y: 0, zoom: MIN_ZOOM });
    expect(zoomAround({ x: 0, y: 0, zoom: MAX_ZOOM }, 10, anchor, size).zoom).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
  });
});

describe("lerpCamera", () => {
  const a: Camera2D = { x: 0, y: 0, zoom: 2 };
  const b: Camera2D = { x: 10, y: -20, zoom: 8 };

  it("starts at one and ends at the other", () => {
    expect(lerpCamera(a, b, 0)).toEqual(a);
    expect(lerpCamera(a, b, 1)).toEqual(b);
  });

  it("zooms by ratio: halfway between 2 and 8 is 4, not 5", () => {
    const middle = lerpCamera(a, b, 0.5);
    expect(middle.zoom).toBeCloseTo(4);
    expect([middle.x, middle.y]).toEqual([5, -10]);
  });
});

describe("worldToScreen and screenToWorld", () => {
  it("undo each other, and the camera's point is the middle of the screen", () => {
    const camera: Camera2D = { x: 3, y: 4, zoom: 7 };
    expect(worldToScreen(camera, size, [3, 4])).toEqual([300, 200]);
    const [wx, wy] = screenToWorld(camera, size, worldToScreen(camera, size, [-8, 12.5]));
    expect(wx).toBeCloseTo(-8);
    expect(wy).toBeCloseTo(12.5);
  });
});
