// The viewer: it reads the spec, draws steps and arrows as SVG text, says what went wrong, and redraws when
// Claude changes the diagram. ELK is the real one (plain build); the network is a mock.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ELK from "elkjs/lib/elk.bundled.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./elkClient", () => ({ appElk: () => Promise.resolve(new ELK()), discardElk: () => Promise.resolve() }));
vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchContent: vi.fn() };
});

import * as historyApi from "../history/api";
import { entity } from "../history/fixtures";
import { emitChange } from "../history/testing";
import { DiagramViewer } from "./DiagramViewer";
import { MEMORY_REFRESH_MS } from "./useMemoryChange";

const fetchContent = vi.mocked(historyApi.fetchContent);
const diagram = entity("d1", "Registro", null, { kind: "diagram" });

const FLOW = JSON.stringify({
  lanes: [{ id: "u", label: "Persona" }, { id: "s", label: "Sistema" }],
  nodes: [
    { id: "a", lane: "u", label: "Pide cuenta", shape: "pill" },
    { id: "b", lane: "s", label: "¿Datos válidos?", shape: "diamond", detail: "formato y duplicados" },
    { id: "c", lane: "s", label: "Crea cuenta", shape: "database" },
  ],
  edges: [{ id: "1", from: "a", to: "b" }, { id: "2", from: "b", to: "c", label: "sí" }, { id: "3", from: "b", to: "a", label: "no", role: "error" }],
});

// ELK's plain build answers on timers (the first call also loads it), so real time is needed, not the fake clock:
// wait until the viewer stops saying it is drawing.
const SETTLE_LIMIT_MS = 8000;
const settle = () => waitFor(() => expect(document.body.textContent).not.toContain("Dibujando"), { timeout: SETTLE_LIMIT_MS });

beforeEach(() => { fetchContent.mockReset(); });
afterEach(() => vi.useRealTimers());

describe("the picture", () => {
  it("draws the steps, the detail, the lanes and the labels of the arrows as text", async () => {
    fetchContent.mockResolvedValue({ content: FLOW });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    const svg = screen.getByRole("img", { name: "Diagrama Registro" });
    const text = svg.textContent ?? "";
    for (const part of ["Pide cuenta", "¿Datos válidos?", "formato y duplicados", "Crea cuenta", "PERSONA", "SISTEMA", "sí", "no"]) {
      expect(text, part).toContain(part);
    }
    expect(svg.querySelectorAll(".dg-node")).toHaveLength(3);
    expect(svg.querySelectorAll(".dg-edge")).toHaveLength(3);
    expect(svg.querySelector(".dg-edge--error")).not.toBeNull();
  });

  it("never turns the text of a diagram into markup", async () => {
    fetchContent.mockResolvedValue({ content: JSON.stringify({
      lanes: [{ id: "l", label: "<b>carril</b>" }],
      nodes: [{ id: "a", lane: "l", label: "<img src=x onerror=alert(1)>", detail: "<script>alert(2)</script>" }, { id: "b", lane: "l", label: "B" }],
      edges: [{ id: "e", from: "a", to: "b", label: "<i>sí</i>" }],
    }) });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    const svg = screen.getByRole("img", { name: "Diagrama Registro" });
    expect(svg.querySelector("img, script, b, i")).toBeNull();
    for (const text of ["<img src=x", "<script>alert(2)", "<i>sí</i>", "<B>CARRIL</B>"]) expect(svg.textContent).toContain(text);
  });

  it("zooms with the buttons and the keys and fits again", async () => {
    fetchContent.mockResolvedValue({ content: FLOW });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    const scale = () => Number(/scale\(([\d.]+)\)/.exec(document.querySelector(".dg-svg > g")?.getAttribute("transform") ?? "")?.[1]);
    const before = scale();
    fireEvent.click(screen.getByLabelText("Acercar"));
    expect(scale()).toBeGreaterThan(before);
    fireEvent.keyDown(screen.getByRole("group"), { key: "-" });
    fireEvent.keyDown(screen.getByRole("group"), { key: "-" });
    expect(scale()).toBeLessThan(before);
    fireEvent.click(screen.getByLabelText("Ajustar a la ventana"));
    expect(scale()).toBeCloseTo(before);
  });
});

describe("what can go wrong", () => {
  it("says so when the content is not a diagram", async () => {
    fetchContent.mockResolvedValue({ content: "no es json" });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("No pude dibujar el diagrama");
  });

  it("says so when the content cannot be read", async () => {
    fetchContent.mockRejectedValue(new Error("sin conexión"));
    render(<DiagramViewer entity={diagram} />);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("sin conexión");
  });

  it("says a diagram without steps is empty instead of drawing nothing", async () => {
    fetchContent.mockResolvedValue({ content: JSON.stringify({ nodes: [] }) });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    screen.getByText(/no tiene pasos/);
  });
});

describe("keeping current", () => {
  const SOLO = JSON.stringify({ nodes: [{ id: "a", label: "Solo" }] });
  const changed = async (content: string) => {
    fetchContent.mockResolvedValue({ content });
    emitChange();
    await act(async () => { await new Promise(r => setTimeout(r, MEMORY_REFRESH_MS + 100)); });
  };

  it("redraws when Claude changes the diagram", async () => {
    fetchContent.mockResolvedValue({ content: FLOW });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    expect(document.querySelectorAll(".dg-node")).toHaveLength(3);
    await changed(SOLO);
    await waitFor(() => expect(document.querySelectorAll(".dg-node")).toHaveLength(1));
  });

  it("keeps the picture when a change is not a diagram, says so, and stops saying so once it is put right", async () => {
    fetchContent.mockResolvedValue({ content: FLOW });
    render(<DiagramViewer entity={diagram} />);
    await settle();
    await changed("no es json");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("No pude actualizar el diagrama"));
    expect(document.querySelectorAll(".dg-node")).toHaveLength(3);
    await changed(FLOW);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(document.querySelectorAll(".dg-node")).toHaveLength(3);
  });

  it("starts over with another diagram instead of showing the last one", async () => {
    fetchContent.mockResolvedValue({ content: FLOW });
    const { rerender } = render(<DiagramViewer entity={diagram} />);
    await settle();
    fetchContent.mockResolvedValue({ content: JSON.stringify({ nodes: [{ id: "x", label: "Otro" }] }) });
    rerender(<DiagramViewer entity={entity("d2", "Cobro", null, { kind: "diagram" })} />);
    await settle();
    expect(screen.getByRole("img", { name: "Diagrama Cobro" }).textContent).toContain("Otro");
    expect(document.body.textContent).not.toContain("Pide cuenta");
  });
});
