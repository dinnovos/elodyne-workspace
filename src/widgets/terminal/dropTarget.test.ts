import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: { payload: unknown }) => void;
let handler: Handler | null = null;
const stop = vi.fn();

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (h: Handler) => { handler = h; return stop; },
  }),
}));

async function load() {
  vi.resetModules();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  return import("./dropTarget");
}
const settle = () => new Promise(r => setTimeout(r, 0));

describe("dropTarget (desktop app)", () => {
  let a: HTMLElement;
  let b: HTMLElement;

  beforeEach(() => {
    handler = null;
    stop.mockReset();
    document.body.innerHTML = "";
    a = document.createElement("div");
    b = document.createElement("div");
    a.setAttribute("data-terminal-key", "a");
    b.setAttribute("data-terminal-key", "b");
    document.body.append(a, b);
    // jsdom has no layout: the pointer is over `b` unless a test says otherwise.
    let over: Element = b;
    document.elementFromPoint = () => over;
    (document as unknown as { __over: (e: Element) => void }).__over = e => { over = e; };
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  });
  afterEach(() => { delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; });

  it("hands the paths to the terminal under the pointer, once", async () => {
    const { registerDropTarget } = await load();
    const onA = vi.fn();
    const onB = vi.fn();
    registerDropTarget("a", a, onA);
    registerDropTarget("b", b, onB);
    await settle();
    handler!({ payload: { type: "drop", position: { x: 200, y: 100 }, paths: ["C:\\f.png"] } });
    expect(onB).toHaveBeenCalledWith(["C:\\f.png"]);
    expect(onA).not.toHaveBeenCalled();
  });

  it("serves a zone that is not a terminal, by its own attribute, next to the terminals", async () => {
    const { registerDropTarget, DROP_KEY_ATTRIBUTE } = await load();
    const zone = document.createElement("button");
    zone.setAttribute(DROP_KEY_ATTRIBUTE, "sources:w1");
    const inside = document.createElement("span");
    zone.append(inside);
    document.body.append(zone);
    const onZone = vi.fn();
    const onB = vi.fn();
    registerDropTarget("sources:w1", zone, onZone);
    registerDropTarget("b", b, onB);
    await settle();
    (document as unknown as { __over: (e: Element) => void }).__over(inside);
    handler!({ payload: { type: "drop", position: { x: 2, y: 2 }, paths: ["C:\\acta.md"] } });
    expect(onZone).toHaveBeenCalledWith(["C:\\acta.md"]);
    expect(onB).not.toHaveBeenCalled();
    (document as unknown as { __over: (e: Element) => void }).__over(b);
    handler!({ payload: { type: "drop", position: { x: 2, y: 2 }, paths: ["C:\\f.png"] } });
    expect(onB).toHaveBeenCalledWith(["C:\\f.png"]);
    expect(onZone).toHaveBeenCalledTimes(1);
  });

  it("converts the physical position to page pixels", async () => {
    const { registerDropTarget } = await load();
    const spy = vi.fn(() => b);
    document.elementFromPoint = spy;
    registerDropTarget("b", b, vi.fn());
    await settle();
    handler!({ payload: { type: "over", position: { x: 200, y: 100 } } });
    expect(spy).toHaveBeenCalledWith(100, 50);
  });

  it("marks the terminal while files are over it and clears on leave", async () => {
    const { registerDropTarget, DROP_OVER_ATTRIBUTE } = await load();
    registerDropTarget("b", b, vi.fn());
    await settle();
    handler!({ payload: { type: "over", position: { x: 2, y: 2 } } });
    expect(b.hasAttribute(DROP_OVER_ATTRIBUTE)).toBe(true);
    handler!({ payload: { type: "leave" } });
    expect(b.hasAttribute(DROP_OVER_ATTRIBUTE)).toBe(false);
  });

  it("ignores a drop outside every terminal", async () => {
    const { registerDropTarget } = await load();
    const onB = vi.fn();
    registerDropTarget("b", b, onB);
    await settle();
    (document as unknown as { __over: (e: Element) => void }).__over(document.body);
    handler!({ payload: { type: "drop", position: { x: 2, y: 2 }, paths: ["C:\\f.png"] } });
    expect(onB).not.toHaveBeenCalled();
  });

  it("stops listening when the last terminal goes, even if it left before the listener was ready", async () => {
    const { registerDropTarget } = await load();
    const off = registerDropTarget("b", b, vi.fn());
    off();
    await settle();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("dropTarget (browser)", () => {
  it("does nothing outside the desktop app", async () => {
    vi.resetModules();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    handler = null;
    const { registerDropTarget } = await import("./dropTarget");
    registerDropTarget("x", document.createElement("div"), vi.fn());
    await settle();
    expect(handler).toBeNull();
  });
});
