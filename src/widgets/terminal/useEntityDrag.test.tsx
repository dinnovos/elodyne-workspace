import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entity } from "../history/fixtures";
import { DRAG_START_PX, useEntityDrag } from "./useEntityDrag";

// jsdom has no PointerEvent, and without it the coordinates of a fired event are lost.
class TestPointerEvent extends MouseEvent {
  readonly pointerType: string;
  constructor(type: string, init: MouseEventInit & { pointerType?: string } = {}) {
    super(type, { bubbles: true, cancelable: true, ...init });
    this.pointerType = init.pointerType ?? "mouse";
  }
}
vi.stubGlobal("PointerEvent", TestPointerEvent);

const item = entity("t1", "Revisar el modo claro", "2026-12-06T15:30:00Z", { kind: "task" });
const TARGET = { left: 300, right: 600, top: 0, bottom: 400 };

function Harness({ onDrop, onClick }: { onDrop: () => void; onClick: () => void }) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  const { drag, begin, ghostRef } = useEntityDrag(targetRef);
  return (
    <>
      <div ref={el => { targetRef.current = el; if (el) el.getBoundingClientRect = () => ({ ...TARGET, width: 300, height: 400, x: 300, y: 0, toJSON: () => ({}) }); }} data-testid="target" />
      <button type="button" onPointerDown={e => begin(item, e, onDrop)} onClick={onClick}>fila</button>
      {drag && <span ref={ghostRef} data-testid="ghost" data-over={String(drag.over)} />}
    </>
  );
}

function setup() {
  const onDrop = vi.fn();
  const onClick = vi.fn();
  render(<Harness onDrop={onDrop} onClick={onClick} />);
  const row = screen.getByRole("button", { name: "fila" });
  const press = (x = 50, y = 50) => fireEvent.pointerDown(row, { button: 0, pointerType: "mouse", clientX: x, clientY: y });
  const move = (x: number, y: number) => fireEvent.pointerMove(document, { clientX: x, clientY: y });
  const release = (x: number, y: number) => {
    fireEvent.pointerUp(document, { clientX: x, clientY: y });
    fireEvent.click(row); // the browser sends the click after the release
  };
  return { row, onDrop, onClick, press, move, release };
}

afterEach(() => { document.body.className = ""; });

describe("dragging an item onto the terminal", () => {
  it("is still a click when the pointer barely moves", () => {
    const { press, move, release, onDrop, onClick } = setup();
    press();
    move(50 + DRAG_START_PX - 2, 50);
    expect(screen.queryByTestId("ghost")).toBeNull();
    release(52, 50);
    expect(onDrop).not.toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("shows the ghost once it moves, knows when it is over the terminal, and drops there", () => {
    const { press, move, release, onDrop } = setup();
    press();
    move(120, 60);
    expect(screen.getByTestId("ghost").dataset.over).toBe("false");
    expect(document.body.classList.contains("sc-dragging")).toBe(true);
    move(400, 100);
    expect(screen.getByTestId("ghost").dataset.over).toBe("true");
    release(400, 100);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("ghost")).toBeNull();
    expect(document.body.classList.contains("sc-dragging")).toBe(false);
  });

  it("drops nothing when released outside, and the click after a drag does not open the item", () => {
    const { press, move, release, onDrop, onClick } = setup();
    press();
    move(400, 100);
    move(120, 60);
    release(120, 60);
    expect(onDrop).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("Esc cancels the drag even over the terminal, and still swallows the click", () => {
    const { press, move, release, onDrop, onClick } = setup();
    press();
    move(400, 100);
    act(() => { fireEvent.keyDown(document, { key: "Escape" }); });
    expect(screen.queryByTestId("ghost")).toBeNull();
    move(410, 110);
    release(410, 110);
    expect(onDrop).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not swallow a later click when no click followed the drag (released where none is sent)", () => {
    vi.useFakeTimers();
    const { press, move, row, onClick } = setup();
    press();
    move(120, 60);
    fireEvent.pointerUp(document, { clientX: 120, clientY: 60 });
    vi.runAllTimers();
    fireEvent.click(row);
    expect(onClick).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("a cancelled pointer (the system took it) ends the drag and drops nothing", () => {
    const { press, move, onDrop } = setup();
    press();
    move(400, 100);
    fireEvent.pointerCancel(document);
    expect(screen.queryByTestId("ghost")).toBeNull();
    expect(document.body.classList.contains("sc-dragging")).toBe(false);
    move(410, 110);
    fireEvent.pointerUp(document, { clientX: 410, clientY: 110 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("leaves nothing behind when the panel goes away in the middle of a drag", () => {
    const onDrop = vi.fn();
    const { unmount } = render(<Harness onDrop={onDrop} onClick={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "fila" }), { button: 0, pointerType: "mouse", clientX: 50, clientY: 50 });
    fireEvent.pointerMove(document, { clientX: 400, clientY: 100 });
    expect(document.body.classList.contains("sc-dragging")).toBe(true);
    unmount();
    expect(document.body.classList.contains("sc-dragging")).toBe(false);
    fireEvent.pointerUp(document, { clientX: 400, clientY: 100 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("ignores a finger and the other mouse buttons", () => {
    const { row, move, onDrop } = setup();
    fireEvent.pointerDown(row, { button: 0, pointerType: "touch", clientX: 50, clientY: 50 });
    fireEvent.pointerDown(row, { button: 2, pointerType: "mouse", clientX: 50, clientY: 50 });
    move(400, 100);
    expect(screen.queryByTestId("ghost")).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });
});
