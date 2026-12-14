import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOLD_SLACK_PX, KEY_BIG_STEP_PX, KEY_STEP_PX, LIMITS, STRIP_PX } from "./panelLayout";
import { LEGACY_RIGHT_WIDTH_KEY, PANEL_STORAGE_KEYS, readSide, usePanels } from "./usePanels";

const BODY_PX = 1200;
let resize: (width: number) => void;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    constructor(cb: ResizeObserverCallback) { resize = w => cb([{ contentRect: { width: w } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    observe() { /* the test drives it */ }
    disconnect() { /* nothing to release */ }
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: BODY_PX } as DOMRect);
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Harness({ left = true, right = true }: { left?: boolean; right?: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const p = usePanels(body, { left, right });
  return (
    <div ref={body}>
      <div role="separator" aria-label="left" tabIndex={0} {...p.left.separatorProps} />
      <div role="separator" aria-label="right" tabIndex={0} {...p.right.separatorProps} />
      <button onClick={p.right.toggle}>toggle-right</button>
      <span data-testid="lw">{p.left.width}</span>
      <span data-testid="rw">{p.right.width}</span>
      <span data-testid="mode">{p.layout.left.mode}</span>
      <span data-testid="auto">{String(p.layout.auto)}</span>
      <span data-testid="fold">{String(p.right.foldOnRelease)}</span>
    </div>
  );
}
const pointer = (el: Element, type: string, clientX: number) => fireEvent(el, new MouseEvent(type, { clientX, bubbles: true }));
const num = (id: string) => Number(screen.getByTestId(id).textContent);
const saved = (side: "left" | "right") => JSON.parse(window.localStorage.getItem(PANEL_STORAGE_KEYS[side]) ?? "null");

describe("dragging the edges", () => {
  it("the right edge grows to the left and the left edge to the right, each remembered on its own", () => {
    render(<Harness />);
    const right = screen.getByRole("separator", { name: "right" });
    const left = screen.getByRole("separator", { name: "left" });
    const r0 = num("rw");
    const l0 = num("lw");
    pointer(right, "pointerdown", 800);
    pointer(right, "pointermove", 700);
    expect(num("rw")).toBe(r0 + 100);
    pointer(right, "pointerup", 700);
    pointer(left, "pointerdown", 200);
    pointer(left, "pointermove", 240);
    pointer(left, "pointerup", 240);
    expect(num("lw")).toBe(l0 + 40);
    expect(saved("right")).toEqual({ width: r0 + 100, folded: false });
    expect(saved("left")).toEqual({ width: l0 + 40, folded: false });
  });

  it("does not remember the width until the pointer is released", () => {
    render(<Harness />);
    const right = screen.getByRole("separator", { name: "right" });
    pointer(right, "pointerdown", 800);
    pointer(right, "pointermove", 700);
    expect(saved("right")).toBeNull();
  });

  it("a little under the minimum keeps the minimum; far under says it will fold and folds on release", () => {
    render(<Harness />);
    const right = screen.getByRole("separator", { name: "right" });
    const start = num("rw");
    pointer(right, "pointerdown", 800);
    pointer(right, "pointermove", 800 + (start - LIMITS.right.min) + FOLD_SLACK_PX);
    expect(num("rw")).toBe(LIMITS.right.min);
    expect(screen.getByTestId("fold").textContent).toBe("false");
    pointer(right, "pointermove", 800 + (start - LIMITS.right.min) + FOLD_SLACK_PX + 5);
    expect(screen.getByTestId("fold").textContent).toBe("true");
    pointer(right, "pointerup", 1000);
    expect(num("rw")).toBe(0);
    expect(saved("right").folded).toBe(true);
  });

  it("unfolding brings back the width it had", () => {
    window.localStorage.setItem(PANEL_STORAGE_KEYS.right, JSON.stringify({ width: 420, folded: true }));
    render(<Harness />);
    expect(num("rw")).toBe(0);
    fireEvent.click(screen.getByText("toggle-right"));
    expect(num("rw")).toBe(420);
    expect(saved("right")).toEqual({ width: 420, folded: false });
  });

  it("a double click on the edge folds and unfolds", () => {
    render(<Harness />);
    const left = screen.getByRole("separator", { name: "left" });
    fireEvent.doubleClick(left);
    expect(screen.getByTestId("mode").textContent).toBe("strip");
    expect(num("lw")).toBe(0);
    fireEvent.doubleClick(left);
    expect(screen.getByTestId("mode").textContent).toBe("open");
  });

  it("a folded edge cannot be dragged", () => {
    window.localStorage.setItem(PANEL_STORAGE_KEYS.right, JSON.stringify({ width: 400, folded: true }));
    render(<Harness />);
    const right = screen.getByRole("separator", { name: "right" });
    pointer(right, "pointerdown", 800);
    pointer(right, "pointermove", 500);
    expect(num("rw")).toBe(0);
  });
});

describe("the keyboard on an edge", () => {
  it("arrows move it (the right edge's left arrow widens), Shift moves more, Home and End go to the ends", () => {
    render(<Harness />);
    const right = screen.getByRole("separator", { name: "right" });
    const start = num("rw");
    fireEvent.keyDown(right, { key: "ArrowLeft" });
    expect(num("rw")).toBe(start + KEY_STEP_PX);
    fireEvent.keyDown(right, { key: "ArrowRight", shiftKey: true });
    expect(num("rw")).toBe(start + KEY_STEP_PX - KEY_BIG_STEP_PX);
    fireEvent.keyDown(right, { key: "Home" });
    expect(num("rw")).toBe(LIMITS.right.min);
    fireEvent.keyDown(right, { key: "End" });
    expect(num("rw")).toBeGreaterThan(start);
  });

  it("the left edge widens with the right arrow", () => {
    render(<Harness />);
    const left = screen.getByRole("separator", { name: "left" });
    const start = num("lw");
    fireEvent.keyDown(left, { key: "ArrowRight" });
    expect(num("lw")).toBe(start + KEY_STEP_PX);
  });

  it("Enter folds, and while folded an arrow does nothing", () => {
    render(<Harness />);
    const right = screen.getByRole("separator", { name: "right" });
    fireEvent.keyDown(right, { key: "Enter" });
    expect(num("rw")).toBe(0);
    fireEvent.keyDown(right, { key: "ArrowLeft" });
    expect(num("rw")).toBe(0);
    fireEvent.keyDown(right, { key: "Enter" });
    expect(num("rw")).toBeGreaterThan(0);
  });
});

describe("a widget too small for the panels", () => {
  it("folds both by itself, saves nothing, and opens again when it grows", () => {
    render(<Harness />);
    act(() => resize(700));
    expect(screen.getByTestId("auto").textContent).toBe("true");
    expect(screen.getByTestId("mode").textContent).toBe("strip");
    expect(num("rw")).toBe(0);
    expect(saved("right")).toBeNull();
    act(() => resize(1200));
    expect(screen.getByTestId("auto").textContent).toBe("false");
    expect(num("rw")).toBeGreaterThan(0);
  });

  it("the strip is as wide as the layout says", () => {
    window.localStorage.setItem(PANEL_STORAGE_KEYS.left, JSON.stringify({ width: 220, folded: true }));
    render(<Harness />);
    expect(screen.getByTestId("mode").textContent).toBe("strip");
    expect(STRIP_PX).toBe(52);
  });
});

describe("what is remembered", () => {
  it("each side on its own, and a value that is not a width or not JSON is ignored", () => {
    window.localStorage.setItem(PANEL_STORAGE_KEYS.left, "not json");
    window.localStorage.setItem(PANEL_STORAGE_KEYS.right, JSON.stringify({ width: "wide", folded: true }));
    expect(readSide("left")).toEqual({ width: LIMITS.left.initial, folded: false });
    expect(readSide("right")).toEqual({ width: LIMITS.right.initial, folded: true });
  });

  it("the right panel keeps the width an earlier version saved", () => {
    window.localStorage.setItem(LEGACY_RIGHT_WIDTH_KEY, "410");
    expect(readSide("right")).toEqual({ width: 410, folded: false });
  });

  it("a widget without a list lays out no list", () => {
    render(<Harness left={false} />);
    expect(screen.getByTestId("mode").textContent).toBe("none");
  });
});
