// The canvas on a layout made by hand (no ELK needed): highlighting the path through a step on hover and on click,
// letting go of it, and not mistaking a drag for a click.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DiagramCanvas } from "./DiagramCanvas";
import type { DiagramLayout, NodeBox } from "./layout";

const box = (id: string, x: number): NodeBox => ({ id, shape: "rounded", x, y: 0, w: 100, h: 40, lines: [`Paso ${id}`], detailLines: [] });
const edge = (id: string, from: string, to: string) => ({
  id, from, to, role: "normal" as const, label: null,
  points: [{ x: 0, y: 20 }, { x: 10, y: 20 }],
});

// a → b → c,  a → d  (d is a branch off b's path),  x apart
const LAYOUT: DiagramLayout = {
  width: 800, height: 200, lanes: [],
  nodes: [box("a", 0), box("b", 120), box("c", 240), box("d", 360), box("x", 480)],
  edges: [edge("1", "a", "b"), edge("2", "b", "c"), edge("3", "a", "d")],
};

const node = (id: string) => screen.getByText(`Paso ${id}`).closest(".dg-node") as SVGGElement;
const edgeEl = (n: number) => document.querySelectorAll(".dg-edge")[n - 1] as SVGGElement;
const canvas = () => screen.getByRole("group");
const mount = (layout = LAYOUT) => render(<DiagramCanvas layout={layout} label="Flujo" />);
const dimmed = () => [...document.querySelectorAll(".dg-node--dim")].map(n => n.textContent);

describe("highlighting a path", () => {
  it("shows nothing different until a step is pointed at", () => {
    mount();
    expect(document.querySelectorAll(".dg-node--dim, .dg-node--on, .dg-node--focus, .dg-edge--dim, .dg-edge--on")).toHaveLength(0);
  });

  it("on hover keeps the path of the step and dims the rest, and gives it back on leaving", () => {
    mount();
    fireEvent.pointerEnter(node("b"));
    expect(node("b").classList.contains("dg-node--focus")).toBe(true);
    expect(node("a").classList.contains("dg-node--on")).toBe(true);
    expect(node("c").classList.contains("dg-node--on")).toBe(true);
    expect(dimmed()).toEqual(["Paso d", "Paso x"]);
    expect(edgeEl(1).classList.contains("dg-edge--on")).toBe(true);
    expect(edgeEl(2).classList.contains("dg-edge--on")).toBe(true);
    expect(edgeEl(3).classList.contains("dg-edge--dim")).toBe(true);
    fireEvent.pointerLeave(node("b"));
    expect(document.querySelectorAll(".dg-node--dim, .dg-edge--dim")).toHaveLength(0);
  });

  it("on click holds the path, says whose it is, and hovering elsewhere does not change it", () => {
    mount();
    fireEvent.click(node("b"));
    expect(screen.getByRole("status").textContent).toContain("Camino de «Paso b»");
    fireEvent.pointerEnter(node("x"));
    expect(node("b").classList.contains("dg-node--focus")).toBe(true);
    expect(node("x").classList.contains("dg-node--dim")).toBe(true);
  });

  it("is let go with a second click on the step, a click on the background, Esc, or the button", () => {
    mount();
    const pinned = () => screen.queryByRole("status");
    fireEvent.click(node("b"));
    fireEvent.click(node("b"));
    expect(pinned()).toBeNull();
    fireEvent.click(node("b"));
    fireEvent.click(canvas());
    expect(pinned()).toBeNull();
    fireEvent.click(node("b"));
    fireEvent.keyDown(canvas(), { key: "Escape" });
    expect(pinned()).toBeNull();
    fireEvent.click(node("b"));
    fireEvent.click(screen.getByLabelText("Quitar el resaltado"));
    expect(pinned()).toBeNull();
    expect(document.querySelectorAll(".dg-node--dim")).toHaveLength(0);
  });

  it("is kept when a zoom button is pressed", () => {
    mount();
    fireEvent.click(node("b"));
    fireEvent.click(screen.getByLabelText("Acercar"));
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("is dropped when a refresh takes the step away", () => {
    const { rerender } = mount();
    fireEvent.click(node("b"));
    rerender(<DiagramCanvas layout={{ ...LAYOUT, nodes: LAYOUT.nodes.filter(n => n.id !== "b"), edges: [edge("3", "a", "d")] }} label="Flujo" />);
    expect(document.querySelectorAll(".dg-node--dim, .dg-node--on, .dg-node--focus")).toHaveLength(0);
  });
});

// jsdom has no PointerEvent, so the pointer events are mouse events with a pointer's name (React reads the same fields).
const pointer = (type: "pointerdown" | "pointermove" | "pointerup", target: Element, clientX: number) =>
  fireEvent(target, new MouseEvent(type, { bubbles: true, clientX, clientY: 100, button: 0 }));

describe("a drag is not a click", () => {
  it("does not pick the step it started on nor let go of what was picked", () => {
    mount();
    fireEvent.click(node("b"));
    pointer("pointerdown", canvas(), 100);
    pointer("pointermove", canvas(), 140);
    pointer("pointerup", canvas(), 140);
    fireEvent.click(canvas());
    expect(screen.getByRole("status").textContent).toContain("Paso b");
  });

  it("that began on a step does not pick it", () => {
    mount();
    pointer("pointerdown", node("c"), 100);
    pointer("pointermove", node("c"), 150);
    pointer("pointerup", node("c"), 150);
    fireEvent.click(node("c"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is still a click when the press barely moves", () => {
    mount();
    pointer("pointerdown", node("c"), 100);
    pointer("pointermove", node("c"), 101);
    pointer("pointerup", node("c"), 101);
    fireEvent.click(node("c"));
    expect(screen.getByRole("status").textContent).toContain("Paso c");
  });
});
