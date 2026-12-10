import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entity, graphOf } from "../fixtures";
import { indexGraph } from "./model";
import { GraphScene2D, RIPPLE_MS } from "./scene2d";
import type { Point3 } from "./layout";
import type { SceneCallbacks } from "./view";

const WIDTH = 600;
const HEIGHT = 400;

const center = entity("c", "Centro", null, { kind: "decision" });
const near = entity("n", "Cerca", null, { kind: "task" });
const open = entity("o", "Abierta", null, { kind: "idea", confirmation: "suggested" });
const far = entity("f", "Lejos", null, { kind: "person" });
const nodes = [center, near, far, open];
const graph = () => {
  const g = graphOf(nodes, [["c", "n"], ["n", "f"], ["c", "o"]]);
  g.edges[0].relation = "came_from";
  g.edges[2].confirmation = "suggested";
  return indexGraph(g);
};
const positions = new Map<string, Point3>([
  [center.id, [0, 0, 0]], [near.id, [20, 0, 0]], [far.id, [40, 10, 0]], [open.id, [-15, -10, 0]],
]);

let host: HTMLElement;
let callbacks: { onSelect: ReturnType<typeof vi.fn>; onOpen: ReturnType<typeof vi.fn>; onContextLost: ReturnType<typeof vi.fn> };

function make(over: { reducedMotion?: boolean } = {}) {
  const scene = new GraphScene2D(host, callbacks as unknown as SceneCallbacks, {
    edgeText: (edge, selected) => `${edge.relation}${edge.from === selected ? "→" : "←"}`,
    reducedMotion: over.reducedMotion ?? true,
  });
  scene.setGraph(graph(), positions);
  return scene;
}

const node = (id: string) => host.querySelector<SVGGElement>(`g.n[data-id="${id}"]`)!;
const nodeIds = () => [...host.querySelectorAll<SVGGElement>("g.n")].map(g => g.dataset.id);
const worldTransform = () => host.querySelector("g.world")!.getAttribute("transform")!;
const labels = () => [...host.querySelectorAll<HTMLElement>(".hw-g2d-labels .hw-g-label:not(.edge)")].filter(l => l.style.opacity === "1").map(l => l.textContent);
const edgeLabels = () => [...host.querySelectorAll(".hw-g-label.edge")].map(l => l.textContent);

/** jsdom has no pointer events with coordinates: a mouse event of that name carries the same fields. */
function pointer(type: string, target: Element, x = 0, y = 0, button = 0) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button }));
}
const click = (target: Element) => { pointer("pointerdown", target, 10, 10); pointer("pointerup", target, 10, 10); };

beforeEach(() => {
  host = document.createElement("div");
  Object.defineProperty(host, "clientWidth", { value: WIDTH, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: HEIGHT, configurable: true });
  document.body.append(host);
  callbacks = { onSelect: vi.fn(), onOpen: vi.fn(), onContextLost: vi.fn() };
});
afterEach(() => {
  host.remove();
  vi.useRealTimers();
});

describe("what it draws", () => {
  it("a shape for every node, with the colour of its kind, and a line and an arrow for every relation", () => {
    make();
    expect(nodeIds().sort()).toEqual([center.id, far.id, near.id, open.id].sort());
    expect(node(center.id).style.getPropertyValue("--k")).toBe("var(--hw-decision)");
    expect(node(far.id).style.getPropertyValue("--k")).toBe("var(--hw-person)");
    expect(host.querySelectorAll("line.edge")).toHaveLength(3);
    expect(host.querySelectorAll("path.arrow")).toHaveLength(3);
    expect(host.querySelectorAll("line.edge.doubtful")).toHaveLength(1);
  });

  it("puts each node where the layout said, and a different shape for a different kind", () => {
    make();
    expect(node(near.id).getAttribute("transform")).toBe("translate(20 0)");
    const shapes = new Set([center, near, far].map(e => node(e.id).querySelector("path.shape")!.getAttribute("d")));
    expect(shapes.size).toBe(3);
  });

  it("rings only what waits for someone", () => {
    make();
    expect(node(open.id).querySelector(".ring")).not.toBeNull();
    expect(node(far.id).querySelector(".ring")).toBeNull();
  });

  it("is hidden from assistive technology: the screen around it speaks for it", () => {
    make();
    expect(host.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows everything in view when it is first drawn", () => {
    make();
    const match = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(worldTransform())!;
    const [tx, ty, zoom] = [Number(match[1]), Number(match[2]), Number(match[3])];
    for (const [x, y] of positions.values()) {
      const px = x * zoom + tx;
      const py = y * zoom + ty;
      expect(px).toBeGreaterThanOrEqual(0);
      expect(px).toBeLessThanOrEqual(WIDTH);
      expect(py).toBeGreaterThanOrEqual(0);
      expect(py).toBeLessThanOrEqual(HEIGHT);
    }
  });

  it("copes with a host that has no size yet, and fits when it gets one", () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() {} });
    const empty = document.createElement("div");
    document.body.append(empty);
    const scene = new GraphScene2D(empty, callbacks as unknown as SceneCallbacks, { edgeText: () => "", reducedMotion: true });
    expect(() => scene.setGraph(graph(), positions)).not.toThrow();
    Object.defineProperty(empty, "clientWidth", { value: WIDTH });
    Object.defineProperty(empty, "clientHeight", { value: HEIGHT });
    observers.forEach(cb => cb());
    expect(empty.querySelector("g.world")!.getAttribute("transform")).not.toMatch(/NaN/);
    vi.unstubAllGlobals();
    empty.remove();
  });
});

describe("focus and names", () => {
  it("names the selected node and its neighbours, dims what is farther, and says how each relation reads", () => {
    const scene = make();
    scene.setSelection(near.id, false);
    expect(labels().sort()).toEqual(["Cerca", "Centro", "Lejos"].sort());
    expect(node(near.id).classList.contains("sel")).toBe(true);
    expect(node(open.id).classList.contains("dim")).toBe(true);
    expect(node(center.id).classList.contains("dim")).toBe(false);
    expect(edgeLabels().sort()).toEqual(["came_from←", "related_to→"].sort());
  });

  it("draws the selected node's relations apart from the rest", () => {
    const scene = make();
    scene.setSelection(near.id, false);
    expect(host.querySelectorAll("line.edge.touch")).toHaveLength(2);
    expect(host.querySelectorAll("line.edge.away")).toHaveLength(1);
    scene.setSelection(null, false);
    expect(host.querySelectorAll("line.edge.touch")).toHaveLength(0);
    expect(labels()).toEqual([]);
    expect(edgeLabels()).toEqual([]);
  });

  it("hides what the filters leave out, with the lines that reach it", () => {
    const scene = make();
    scene.setVisible(new Set([center.id, near.id]));
    expect(node(far.id).classList.contains("hidden")).toBe(true);
    expect(node(near.id).classList.contains("hidden")).toBe(false);
    const hidden = [...host.querySelectorAll("line.edge")].filter(l => l.classList.contains("hidden"));
    expect(hidden).toHaveLength(2);
  });

  it("does not name what is hidden, nor label a relation that leads to it", () => {
    const scene = make();
    scene.setVisible(new Set([center.id, near.id]));
    scene.setSelection(center.id, false);
    expect(labels().sort()).toEqual(["Centro", "Cerca"].sort());
    expect(edgeLabels()).toEqual(["came_from→"]);
  });

  it("puts a label above its node on the screen", () => {
    const scene = make();
    scene.setSelection(center.id, false);
    const label = [...host.querySelectorAll<HTMLElement>(".hw-g-label")].find(l => l.textContent === "Centro")!;
    expect(label.style.transform).toMatch(/^translate\(-?\d+(\.\d+)?px, -?\d+(\.\d+)?px\) translate\(-50%, -100%\)$/);
  });

  it("keeps the labels out of the text of the graph itself: titles are text, never markup", () => {
    const g = graphOf([entity("x", "<img src=x onerror=alert(1)>", null)], []);
    const scene = new GraphScene2D(host, callbacks as unknown as SceneCallbacks, { edgeText: () => "", reducedMotion: true });
    scene.setGraph(indexGraph(g), new Map([["entity:x", [0, 0, 0]]]));
    scene.setSelection("entity:x", false);
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".hw-g-label")!.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("the camera", () => {
  it("flies to the selected node, centred on it (a jump when motion is reduced)", () => {
    const scene = make();
    scene.setSelection(far.id, true);
    const match = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(worldTransform())!;
    const [tx, ty, zoom] = [Number(match[1]), Number(match[2]), Number(match[3])];
    expect(40 * zoom + tx).toBeCloseTo(WIDTH / 2);
    expect(10 * zoom + ty).toBeCloseTo(HEIGHT / 2);
  });

  it("does not move for a selection that is not a flight", () => {
    const scene = make();
    const before = worldTransform();
    scene.setSelection(far.id, false);
    expect(worldTransform()).toBe(before);
  });

  it("shows everything again with fit", () => {
    const scene = make();
    const whole = worldTransform();
    scene.setSelection(far.id, true);
    expect(worldTransform()).not.toBe(whole);
    scene.fit(false);
    expect(worldTransform()).toBe(whole);
  });

  it("really flies when motion is not reduced, and arrives", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    const scene = make({ reducedMotion: false });
    const whole = worldTransform();
    scene.setSelection(far.id, true);
    expect(worldTransform()).toBe(whole);
    vi.advanceTimersByTime(2000);
    expect(worldTransform()).not.toBe(whole);
    const match = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(worldTransform())!;
    expect(40 * Number(match[3]) + Number(match[1])).toBeCloseTo(WIDTH / 2, 0);
  });

  it("drags the picture, and a drag does not pick anything", () => {
    make();
    const before = worldTransform();
    const target = node(near.id).querySelector(".hit")!;
    pointer("pointerdown", target, 100, 100);
    pointer("pointermove", target, 160, 130);
    pointer("pointerup", target, 160, 130);
    expect(worldTransform()).not.toBe(before);
    expect(callbacks.onSelect).not.toHaveBeenCalled();
  });

  it("zooms with the wheel", () => {
    make();
    const svg = host.querySelector("svg")!;
    const zoomOf = () => Number(/scale\(([-\d.e]+)\)/.exec(worldTransform())![1]);
    const before = zoomOf();
    svg.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, clientX: 100, clientY: 100 }));
    expect(zoomOf()).toBeGreaterThan(before);
    svg.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 600, clientX: 100, clientY: 100 }));
    expect(zoomOf()).toBeLessThan(before * 1.3);
  });

  it("keeps the picture through a redraw of the same graph", () => {
    const scene = make();
    scene.setSelection(far.id, true);
    const flown = worldTransform();
    scene.setGraph(graph(), positions);
    expect(worldTransform()).toBe(flown);
  });
});

describe("when the host changes size", () => {
  let resize: () => void;
  const resizeTo = (width: number, height: number) => {
    Object.defineProperty(host, "clientWidth", { value: width, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: height, configurable: true });
    resize();
  };
  const zoomNow = () => Number(/scale\(([-\d.e]+)\)/.exec(worldTransform())![1]);
  const place = (id: string) => {
    const match = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(worldTransform())!;
    const [x, y] = positions.get(id)!;
    return { x: x * Number(match[3]) + Number(match[1]), y: y * Number(match[3]) + Number(match[2]) };
  };
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { resize = cb; } observe() {} disconnect() {} });
    Object.defineProperty(host, "clientWidth", { value: WIDTH, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: HEIGHT, configurable: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps showing everything when it was showing everything", () => {
    make();
    const before = zoomNow();
    resizeTo(1200, 800);
    const { x, y } = place(far.id);
    expect(x).toBeLessThanOrEqual(1200);
    expect(y).toBeLessThanOrEqual(800);
    // It uses the room it was given.
    expect(zoomNow()).toBeGreaterThan(before);
  });

  it("keeps the selected node in the middle when it was looking at it", () => {
    const scene = make();
    scene.setSelection(far.id, true);
    const before = zoomNow();
    resizeTo(1200, 800);
    expect(zoomNow()).toBeGreaterThan(before);
    const { x, y } = place(far.id);
    expect(x).toBeCloseTo(600);
    expect(y).toBeCloseTo(400);
  });

  it("leaves the picture where the person put it", () => {
    make();
    const target = node(near.id).querySelector(".hit")!;
    pointer("pointerdown", target, 100, 100);
    pointer("pointermove", target, 160, 130);
    pointer("pointerup", target, 160, 130);
    const moved = place(near.id);
    resizeTo(1200, 800);
    // Only the middle of the host moved, with the picture hanging from it.
    expect(place(near.id).x - moved.x).toBeCloseTo(300);
    expect(place(near.id).y - moved.y).toBeCloseTo(200);
  });
});

describe("input", () => {
  it("a click on a node picks it, on the empty space picks nothing", () => {
    make();
    click(node(near.id).querySelector(".shape")!);
    expect(callbacks.onSelect).toHaveBeenLastCalledWith(near.id);
    click(host.querySelector("svg")!);
    expect(callbacks.onSelect).toHaveBeenLastCalledWith(null);
  });

  it("ignores the other buttons of the mouse", () => {
    make();
    pointer("pointerdown", node(near.id), 10, 10, 2);
    pointer("pointerup", node(near.id), 10, 10, 2);
    expect(callbacks.onSelect).not.toHaveBeenCalled();
  });

  it("a double click on a node opens it", () => {
    make();
    node(near.id).querySelector(".hit")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(callbacks.onOpen).toHaveBeenCalledWith(near.id);
  });

  it("names the node under the pointer while it is there", () => {
    make();
    pointer("pointermove", node(far.id).querySelector(".hit")!, 5, 5);
    expect(labels()).toEqual(["Lejos"]);
    expect(node(far.id).classList.contains("hov")).toBe(true);
    pointer("pointerleave", host.querySelector("svg")!);
    expect(labels()).toEqual([]);
  });
});

describe("pointer details", () => {
  it("opens the node that was pressed when the browser aims the double click at the picture (the pointer is captured)", () => {
    make();
    pointer("pointerdown", node(near.id).querySelector(".hit")!, 10, 10);
    pointer("pointerup", node(near.id).querySelector(".hit")!, 10, 10);
    host.querySelector("svg")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(callbacks.onOpen).toHaveBeenCalledWith(near.id);
  });

  it("opens nothing when the double click lands on empty space", () => {
    make();
    pointer("pointerdown", host.querySelector("svg")!, 10, 10);
    pointer("pointerup", host.querySelector("svg")!, 10, 10);
    host.querySelector("svg")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(callbacks.onOpen).not.toHaveBeenCalled();
  });

  it("starts a drag from where the picture is, not from where it was when the button went down", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    const scene = make({ reducedMotion: false });
    const svg = host.querySelector("svg")!;
    const originOf = () => {
      const m = /translate\(([-\d.e]+) ([-\d.e]+)\)/.exec(worldTransform())!;
      return { x: Number(m[1]), y: Number(m[2]) };
    };
    scene.setSelection(far.id, true);
    vi.advanceTimersByTime(300);
    pointer("pointerdown", svg, 100, 100);
    vi.advanceTimersByTime(200);
    const mid = originOf();
    pointer("pointermove", svg, 130, 100);
    // The first move that counts as a drag shifts what is on screen by what the hand moved, from where it was.
    expect(originOf().x - mid.x).toBeCloseTo(30, 0);
  });
});

describe("a refresh of the same graph", () => {
  it("leaves the picture where the person put it when nothing is selected", () => {
    const scene = make();
    const svg = host.querySelector("svg")!;
    pointer("pointerdown", svg, 100, 100);
    pointer("pointermove", svg, 180, 140);
    pointer("pointerup", svg, 180, 140);
    const moved = worldTransform();
    scene.setGraph(graph(), positions);
    expect(worldTransform()).toBe(moved);
  });

  it("shows everything again when it was showing everything", () => {
    const scene = make();
    const whole = worldTransform();
    scene.setGraph(graph(), positions);
    expect(worldTransform()).toBe(whole);
  });
});

describe("what arrives", () => {
  it("ripples around a new node, and takes the ripple away when it is over", () => {
    vi.useFakeTimers();
    const scene = make();
    scene.pulse([near.id, "entity:ghost"]);
    expect(node(near.id).querySelectorAll(".ripple")).toHaveLength(1);
    expect(node(far.id).querySelector(".ripple")).toBeNull();
    vi.advanceTimersByTime(RIPPLE_MS + 10);
    expect(node(near.id).querySelector(".ripple")).toBeNull();
  });

  it("goes on through a redraw, from where it was and not from the start", () => {
    vi.useFakeTimers();
    const scene = make();
    scene.pulse([near.id]);
    vi.advanceTimersByTime(1000);
    scene.setGraph(graph(), positions);
    const ripple = node(near.id).querySelector<SVGCircleElement>(".ripple")!;
    expect(ripple).not.toBeNull();
    expect(parseFloat(ripple.style.animationDelay)).toBeLessThanOrEqual(-900);
    vi.advanceTimersByTime(RIPPLE_MS - 900);
    expect(node(near.id).querySelector(".ripple")).toBeNull();
  });

  it("is forgotten when the centre is another graph", () => {
    vi.useFakeTimers();
    const scene = make();
    scene.pulse([near.id]);
    const other = graphOf([near, center], [["n", "c"]]);
    scene.setGraph(indexGraph(other), positions);
    expect(host.querySelector(".ripple")).toBeNull();
  });
});

describe("keeping state", () => {
  it("keeps the selection through a redraw of the same graph and drops it for another centre", () => {
    const scene = make();
    scene.setSelection(near.id, false);
    scene.setGraph(graph(), positions);
    expect(node(near.id).classList.contains("sel")).toBe(true);
    scene.setGraph(indexGraph(graphOf([near, center], [["n", "c"]])), positions);
    expect(host.querySelector("g.n.sel")).toBeNull();
  });

  it("stops flying while it is redrawn, and no old nodes are left behind", () => {
    const scene = make();
    scene.setGraph(indexGraph(graphOf([center, near], [["c", "n"]])), positions);
    expect(nodeIds().sort()).toEqual([center.id, near.id].sort());
    expect(host.querySelectorAll("line.edge")).toHaveLength(1);
  });

  it("is told how motion is wanted", () => {
    const scene = make({ reducedMotion: false });
    expect(host.querySelector("svg")!.classList.contains("reduced")).toBe(false);
    scene.setOptions({ reducedMotion: true });
    expect(host.querySelector("svg")!.classList.contains("reduced")).toBe(true);
  });
});

describe("dispose", () => {
  it("leaves nothing in the host, and an event afterwards does nothing", () => {
    const scene = make();
    const svg = host.querySelector("svg")!;
    scene.dispose();
    expect(host.children).toHaveLength(0);
    pointer("pointerdown", svg, 1, 1);
    pointer("pointerup", svg, 1, 1);
    expect(callbacks.onSelect).not.toHaveBeenCalled();
    expect(() => scene.dispose()).not.toThrow();
  });

  it("cancels the ripples that were running", () => {
    vi.useFakeTimers();
    const scene = make();
    scene.pulse([near.id]);
    scene.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
