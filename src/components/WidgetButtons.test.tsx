// The bottom bar's widget buttons against the real canvas store and registry; only saving, sound and
// the terminal (xterm needs a canvas, jsdom has none) are replaced.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../canvas/layout/persistence", () => ({ saveLayout: vi.fn().mockResolvedValue(undefined), loadLayout: vi.fn() }));
vi.mock("../widgets/terminal/sessions", () => ({ endTerminalSessions: vi.fn() }));
vi.mock("../widgets/terminal/TerminalWidget", () => ({ TerminalWidget: () => null }));
vi.mock("../hooks/sfx", () => ({ sfx: { open: vi.fn() } }));

import "../widgets";
import { useDesktopStore } from "../canvas/layout/store";
import { emptyCanvas, MAIN_CANVAS_ID } from "../canvas/layout/desktopKind";
import type { CanvasTab } from "../canvas/layout/types";
import { buttonTitle, WidgetButtons } from "./WidgetButtons";

const viewport = { x: 0, y: 0, zoom: 1 };
const PROJECT_ID = "c-project";

function setDesktops(active: string, extra: Partial<CanvasTab> = {}) {
  const project: CanvasTab = { ...emptyCanvas(PROJECT_ID, "Albi"), projectId: "p1", ...extra };
  useDesktopStore.setState({
    canvases: [emptyCanvas(MAIN_CANVAS_ID, "Principal"), project],
    activeCanvasId: active, widgets: [], viewport, maxZ: 10,
  });
}

function setWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  act(() => { window.dispatchEvent(new Event("resize")); });
}

const labels = () => within(screen.getByRole("toolbar", { name: "Widgets" }))
  .getAllByRole("button").map(b => b.getAttribute("aria-label"));
const widgetTypes = () => useDesktopStore.getState().widgets.map(w => w.type);

beforeEach(() => { setWidth(1440); });
afterEach(() => { vi.clearAllMocks(); });

describe("which buttons each desktop shows", () => {
  it("the main desktop: the hub first, then the general widgets, none of the project's", () => {
    setDesktops(MAIN_CANVAS_ID);
    render(<WidgetButtons />);
    expect(labels()).toEqual(["Proyectos", "Agente", "Terminal", "Nota", "Ajustes"]);
  });

  it("a project desktop: the project's widgets and no hub, no settings", () => {
    setDesktops(PROJECT_ID);
    render(<WidgetButtons />);
    const shown = labels();
    expect(shown).not.toContain("Proyectos");
    expect(shown).not.toContain("Ajustes");
    expect(shown).toEqual(expect.arrayContaining(["Agente", "Terminal", "Nota"]));
    expect(shown).toHaveLength(7);
  });

  it("a free desktop: only the general ones", () => {
    useDesktopStore.setState({
      canvases: [emptyCanvas(MAIN_CANVAS_ID, "Principal"), emptyCanvas("c-free", "Casa")],
      activeCanvasId: "c-free", widgets: [], viewport, maxZ: 10,
    });
    render(<WidgetButtons />);
    expect(labels()).toEqual(["Terminal", "Nota", "Ajustes"]);
  });

  it("changes when the desktop changes", () => {
    setDesktops(MAIN_CANVAS_ID);
    render(<WidgetButtons />);
    expect(labels()).toContain("Proyectos");
    act(() => useDesktopStore.getState().switchCanvas(PROJECT_ID));
    expect(labels()).not.toContain("Proyectos");
  });
});

describe("launching", () => {
  it("one click creates the widget", () => {
    setDesktops(PROJECT_ID);
    render(<WidgetButtons />);
    fireEvent.click(screen.getByRole("button", { name: "Nota" }));
    expect(widgetTypes()).toEqual(["note"]);
  });

  it("a widget that can be repeated opens another one each time", () => {
    setDesktops(PROJECT_ID);
    render(<WidgetButtons />);
    fireEvent.click(screen.getByRole("button", { name: "Agente" }));
    fireEvent.click(screen.getByRole("button", { name: "Agente" }));
    expect(widgetTypes()).toEqual(["terminal", "terminal"]);
  });

  it("a singleton that is open is brought forward and restored, not created again", () => {
    setDesktops(MAIN_CANVAS_ID);
    render(<WidgetButtons />);
    fireEvent.click(screen.getByRole("button", { name: "Proyectos" }));
    const first = useDesktopStore.getState().widgets[0];
    act(() => useDesktopStore.getState().setMinimized(first.id, true));
    fireEvent.click(screen.getByRole("button", { name: "Proyectos" }));
    const after = useDesktopStore.getState().widgets;
    expect(after).toHaveLength(1);
    expect(after[0].minimized).toBe(false);
  });

  it("a widget that is the desktop's background cannot be launched", () => {
    setDesktops(PROJECT_ID, { backgroundWidget: { type: "history", config: {} } });
    render(<WidgetButtons />);
    const button = screen.getByRole("button", { name: "Historia" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(widgetTypes()).toEqual([]);
  });
});

describe("what is open", () => {
  it("marks the buttons whose widget is open on this desktop, and only those", () => {
    setDesktops(PROJECT_ID);
    render(<WidgetButtons />);
    fireEvent.click(screen.getByRole("button", { name: "Nota" }));
    expect(screen.getByRole("button", { name: "Nota" }).className).toContain("wb-btn--open");
    expect(screen.getByRole("button", { name: "Terminal" }).className).not.toContain("wb-btn--open");
  });

  it("the tooltip says what a click will do", () => {
    expect(buttonTitle("Nota", 0, false, false)).toBe("Nota");
    expect(buttonTitle("Terminal", 1, false, false)).toBe("Terminal · 1 abierto, un clic abre otro");
    expect(buttonTitle("Terminal", 2, false, false)).toBe("Terminal · 2 abiertos, un clic abre otro");
    expect(buttonTitle("Proyectos", 1, true, false)).toBe("Proyectos · abierto, un clic va a él");
    expect(buttonTitle("Historia", 0, false, true)).toContain("fondo");
  });
});

describe("when they do not fit", () => {
  it("the rest go behind a more button that lists them and launches from there", () => {
    setDesktops(PROJECT_ID);
    setWidth(500);
    render(<WidgetButtons />);
    const direct = labels();
    expect(direct).toContain("Más widgets");
    expect(direct.length).toBeLessThan(8);

    fireEvent.click(screen.getByRole("button", { name: "Más widgets" }));
    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.length + direct.length - 1).toBe(7);

    fireEvent.click(items[0]);
    expect(useDesktopStore.getState().widgets).toHaveLength(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("the more button closes its menu when pressed again and with Escape", () => {
    setDesktops(PROJECT_ID);
    setWidth(500);
    render(<WidgetButtons />);
    const more = screen.getByRole("button", { name: "Más widgets" });
    fireEvent.click(more);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.mouseDown(more);
    fireEvent.click(more);
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(more);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows no more button when everything fits", () => {
    setDesktops(PROJECT_ID);
    render(<WidgetButtons />);
    expect(screen.queryByRole("button", { name: "Más widgets" })).toBeNull();
  });

  it("brings the buttons back when the window grows", () => {
    setDesktops(PROJECT_ID);
    setWidth(500);
    render(<WidgetButtons />);
    expect(screen.getByRole("button", { name: "Más widgets" })).toBeTruthy();
    setWidth(1440);
    expect(screen.queryByRole("button", { name: "Más widgets" })).toBeNull();
  });
});
