import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PANEL_KEY_BIG_STEP_PX, PANEL_KEY_STEP_PX, PANEL_MIN_PX, PANEL_STORAGE_KEY, clampPanelWidth, usePanelWidth,
} from "./usePanelWidth";

const BODY_PX = 1000;
let resize: (width: number) => void;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    constructor(cb: ResizeObserverCallback) { resize = w => cb([{ contentRect: { width: w } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    observe() { /* the test drives it */ }
    disconnect() { /* nothing to release */ }
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: BODY_PX } as DOMRect);
  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Harness() {
  const body = useRef<HTMLDivElement>(null);
  const r = usePanelWidth(body);
  return (
    <div ref={body}>
      <div role="separator" tabIndex={0} aria-valuenow={r.width} aria-valuemax={r.max} {...r.separatorProps} />
      <span data-testid="w">{r.width}</span>
    </div>
  );
}
// jsdom has no PointerEvent, so a mouse event carries the position under a pointer event's name.
const pointer = (el: Element, type: string, clientX: number) =>
  fireEvent(el, new MouseEvent(type, { clientX, bubbles: true }));
const width = () => Number(screen.getByTestId("w").textContent);

describe("the width of the side panel", () => {
  it("never goes under the minimum or over its share of the widget", () => {
    expect(clampPanelWidth(10, BODY_PX)).toBe(PANEL_MIN_PX);
    expect(clampPanelWidth(5000, BODY_PX)).toBe(600);
    expect(clampPanelWidth(5000, 400)).toBe(PANEL_MIN_PX);
  });

  it("grows when dragged to the left and is remembered", () => {
    render(<Harness />);
    const sep = screen.getByRole("separator");
    const start = width();
    pointer(sep, "pointerdown", 700);
    pointer(sep, "pointermove", 600);
    expect(width()).toBe(start + 100);
    pointer(sep, "pointerup", 600);
    pointer(sep, "pointermove", 100);
    expect(width()).toBe(start + 100);
    expect(window.localStorage.getItem(PANEL_STORAGE_KEY)).toBe(String(start + 100));
  });

  it("moves with the arrow keys, bigger with Shift, and stops at the ends", () => {
    render(<Harness />);
    const sep = screen.getByRole("separator");
    const start = width();
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    expect(width()).toBe(start + PANEL_KEY_STEP_PX);
    fireEvent.keyDown(sep, { key: "ArrowRight", shiftKey: true });
    expect(width()).toBe(start + PANEL_KEY_STEP_PX - PANEL_KEY_BIG_STEP_PX);
    fireEvent.keyDown(sep, { key: "Home" });
    expect(width()).toBe(PANEL_MIN_PX);
    fireEvent.keyDown(sep, { key: "End" });
    expect(width()).toBe(600);
  });

  it("starts from the remembered width and follows the widget when it shrinks", () => {
    window.localStorage.setItem(PANEL_STORAGE_KEY, "550");
    render(<Harness />);
    expect(width()).toBe(550);
    act(() => resize(700));
    expect(width()).toBe(420);
  });

  it("ignores a stored value that is not a width", () => {
    window.localStorage.setItem(PANEL_STORAGE_KEY, "abc");
    render(<Harness />);
    expect(width()).toBe(360);
  });
});
