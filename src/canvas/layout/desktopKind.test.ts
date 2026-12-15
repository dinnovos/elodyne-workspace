// The three kinds of desktop and the rule that the main one always exists. The store is the real one;
// only saving is replaced.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./persistence", () => ({ saveLayout: vi.fn().mockResolvedValue(undefined), loadLayout: vi.fn() }));
vi.mock("../../widgets/terminal/sessions", () => ({ endTerminalSessions: vi.fn() }));
// Registering the widgets must not start a real terminal (xterm needs a canvas, jsdom has none).
vi.mock("../../widgets/terminal/TerminalWidget", () => ({ TerminalWidget: () => null }));

import { desktopKind, MAIN_CANVAS_ID, withMainDesktop, emptyCanvas } from "./desktopKind";
import { useDesktopStore } from "./store";
import type { CanvasTab } from "./types";
import { registry } from "../registry/registry";
import "../../widgets";

const viewport = { x: 0, y: 0, zoom: 1 };

function desktop(id: string, extra: Partial<CanvasTab> = {}): CanvasTab {
  return { id, label: id, widgets: [], viewport, maxZ: 10, ...extra };
}

describe("desktopKind", () => {
  it("tells the three kinds apart", () => {
    expect(desktopKind({ id: "main" })).toBe("main");
    expect(desktopKind({ id: "c-1" })).toBe("free");
    expect(desktopKind({ id: "c-2", projectId: "p1" })).toBe("project");
  });

  it("is the id that decides the main one, not the project", () => {
    expect(desktopKind({ id: MAIN_CANVAS_ID, projectId: "p1" })).toBe("main");
  });
});

describe("withMainDesktop", () => {
  it("turns an older layout's canvas-1 into main, keeping what it had", () => {
    const old = desktop("canvas-1", { label: "Mi trabajo", backgroundWidget: { type: "note", config: {} } });
    const { canvases, activeCanvasId } = withMainDesktop([old, desktop("c-9")], "canvas-1");
    expect(canvases.map(c => c.id)).toEqual(["main", "c-9"]);
    expect(canvases[0].label).toBe("Mi trabajo");
    expect(canvases[0].backgroundWidget?.type).toBe("note");
    expect(activeCanvasId).toBe("main");
  });

  it("leaves the active desktop alone when it was another one", () => {
    const { activeCanvasId } = withMainDesktop([desktop("canvas-1"), desktop("c-9")], "c-9");
    expect(activeCanvasId).toBe("c-9");
  });

  it("creates an empty main desktop when there is none, first in the list", () => {
    const { canvases } = withMainDesktop([desktop("c-9"), desktop("c-8", { projectId: "p1" })], "c-9");
    expect(canvases.map(c => c.id)).toEqual(["main", "c-9", "c-8"]);
    expect(canvases[0].widgets).toEqual([]);
  });

  it("brings a main desktop that was not first to the front and shows it", () => {
    const { canvases } = withMainDesktop([desktop("c-9"), desktop("main", { hidden: true })], "c-9");
    expect(canvases[0].id).toBe("main");
    expect(canvases[0].hidden).toBe(false);
  });

  it("is idempotent", () => {
    const once = withMainDesktop([desktop("canvas-1"), desktop("c-9")], "canvas-1");
    const twice = withMainDesktop(once.canvases, once.activeCanvasId);
    expect(twice).toEqual(once);
  });

  it("keeps main and leaves an old canvas-1 as an ordinary free desktop when both exist", () => {
    const { canvases } = withMainDesktop([desktop("canvas-1"), desktop("main")], "main");
    expect(canvases.map(c => c.id)).toEqual(["main", "canvas-1"]);
    expect(desktopKind(canvases[1])).toBe("free");
  });
});

describe("the store and the main desktop", () => {
  beforeEach(() => {
    useDesktopStore.setState({
      canvases: [emptyCanvas(MAIN_CANVAS_ID, "Principal"), desktop("c-1")],
      activeCanvasId: MAIN_CANVAS_ID, widgets: [], viewport, maxZ: 10,
    });
  });

  it("starts with the main desktop", () => {
    expect(useDesktopStore.getState().canvases[0].id).toBe(MAIN_CANVAS_ID);
  });

  it("cannot be closed or removed", () => {
    useDesktopStore.getState().closeCanvas(MAIN_CANVAS_ID);
    useDesktopStore.getState().removeCanvas(MAIN_CANVAS_ID);
    expect(useDesktopStore.getState().canvases.map(c => c.id)).toEqual(["main", "c-1"]);
  });

  it("a free desktop can still be removed", () => {
    useDesktopStore.getState().removeCanvas("c-1");
    expect(useDesktopStore.getState().canvases.map(c => c.id)).toEqual(["main"]);
  });

  it("a new free desktop is free, never main", () => {
    const id = useDesktopStore.getState().addCanvas();
    const created = useDesktopStore.getState().canvases.find(c => c.id === id)!;
    expect(desktopKind(created)).toBe("free");
  });

  it("loading an older layout gives the main desktop its new id and keeps the active one", () => {
    useDesktopStore.getState().loadLayout({
      version: "1.1",
      canvases: [desktop("canvas-1", { label: "Principal" }), desktop("c-5", { projectId: "p1" })],
      activeCanvasId: "canvas-1",
    });
    const s = useDesktopStore.getState();
    expect(s.canvases.map(c => c.id)).toEqual(["main", "c-5"]);
    expect(s.activeCanvasId).toBe("main");
  });

  it("loading a layout drops the widget types that no longer exist and keeps the rest", () => {
    const record = (id: string, type: string) => ({ id, type, pos: [40, 40] as [number, number], size: [300, 200] as [number, number], zIndex: 10, minimized: false, maximized: false, savedRect: null, config: {} });
    useDesktopStore.getState().loadLayout({
      version: "1.1",
      canvases: [desktop("main", { widgets: [record("w1", "conversations"), record("w2", "note")] })],
      activeCanvasId: "main",
    });
    expect(useDesktopStore.getState().widgets.map(w => w.type)).toEqual(["note"]);
  });

  it("loading a layout without a main desktop makes one", () => {
    useDesktopStore.getState().loadLayout({ version: "1.1", canvases: [desktop("c-5")], activeCanvasId: "c-5" });
    const s = useDesktopStore.getState();
    expect(s.canvases[0].id).toBe("main");
    expect(s.activeCanvasId).toBe("c-5");
  });

  it("deleting the only open project desktop falls back to the main one", () => {
    useDesktopStore.setState({
      canvases: [desktop("c-5", { projectId: "p1" })], activeCanvasId: "c-5", widgets: [], viewport, maxZ: 10,
    });
    useDesktopStore.getState().syncProjectDesktops([]);
    const s = useDesktopStore.getState();
    expect(s.canvases.map(c => c.id)).toEqual(["main"]);
    expect(s.activeCanvasId).toBe("main");
  });
});

describe("where each widget is offered", () => {
  const offeredOn = (kind: "main" | "free" | "project") =>
    registry.list().filter(d => d.desktops.includes(kind)).map(d => d.type).sort();

  it("the Projects hub is only for the main desktop", () => {
    expect(offeredOn("main")).toContain("projects");
    expect(offeredOn("free")).not.toContain("projects");
    expect(offeredOn("project")).not.toContain("projects");
  });

  it("a project desktop gets the project's widgets and none of the hub's", () => {
    expect(offeredOn("project")).toEqual(
      ["diagrams", "history", "note", "review", "shell", "sources", "terminal"],
    );
  });

  it("the main and free desktops do not offer the project's widgets", () => {
    for (const kind of ["main", "free"] as const) {
      const types = offeredOn(kind);
      for (const projectOnly of ["diagrams", "history", "review", "sources"]) {
        expect(types).not.toContain(projectOnly);
      }
    }
  });

  it("the free desktop offers the general ones", () => {
    expect(offeredOn("free")).toEqual(["note", "settings", "shell"]);
  });

  it("the agent widget is not for the free desktop: it works on a project", () => {
    expect(offeredOn("free")).not.toContain("terminal");
  });
});
