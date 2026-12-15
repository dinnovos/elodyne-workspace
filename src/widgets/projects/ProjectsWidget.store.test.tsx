// "Ir al terminal" against the real canvas store (the component test mocks it): what has to hold is
// that the right desktop is showing, with its tab back, and the terminal restored and on top.

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../canvas/layout/persistence", () => ({ saveLayout: vi.fn().mockResolvedValue(undefined), loadLayout: vi.fn() }));
vi.mock("../../lib/api/client", async importOriginal => {
  const real = await importOriginal<typeof import("../../lib/api/client")>();
  return { ...real, apiGet: vi.fn() };
});
vi.mock("../terminal/conversationsApi", async importOriginal => {
  const real = await importOriginal<typeof import("../terminal/conversationsApi")>();
  return { ...real, fetchConversations: vi.fn() };
});

import { useDesktopStore } from "../../canvas/layout/store";
import type { CanvasTab, WidgetRecord } from "../../canvas/layout/types";
import * as client from "../../lib/api/client";
import * as conversationsApi from "../terminal/conversationsApi";
import { flush } from "../history/testing";
import { ProjectsWidget } from "./ProjectsWidget";

const SESSION = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

const terminal: WidgetRecord = {
  id: "t1", type: "terminal", pos: [0, 0], size: [400, 300], zIndex: 1, minimized: true, maximized: false, savedRect: null,
  config: { projectId: "p1", resumeSessionId: SESSION },
};
const other: WidgetRecord = { ...terminal, id: "w2", type: "note", minimized: false, zIndex: 9, config: {} };
const viewport = { x: 0, y: 0, zoom: 1 };

function desktops(hidden: boolean): CanvasTab[] {
  return [
    { id: "c1", label: "Principal", widgets: [], viewport, maxZ: 10 },
    { id: "c2", label: "Albi", projectId: "p1", hidden, widgets: [terminal, other], viewport, maxZ: 9 },
  ];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(client.apiGet).mockResolvedValue([{ id: "p1", name: "Albi", color: "#ff0000", path: "D:/albi" }]);
  vi.mocked(conversationsApi.fetchConversations).mockResolvedValue({
    items: [{
      id: SESSION, title: "Arreglar el login", first_prompt: "x", last_prompt: null, started_at: null,
      last_activity: new Date().toISOString(), git_branch: null, size_bytes: 1, entity_id: null, linked: 0,
    }],
  });
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

async function goToTerminal(hidden: boolean) {
  const canvases = desktops(hidden);
  useDesktopStore.setState({ canvases, activeCanvasId: "c1", widgets: [], viewport, maxZ: 10 });
  render(<ProjectsWidget id="w1" config={{}} />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Albi" }));
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Ir al terminal" }));
}

describe("Ir al terminal, with the real store", () => {
  it("shows the desktop that has it, restores the minimized terminal and puts it on top", async () => {
    await goToTerminal(false);
    const state = useDesktopStore.getState();
    expect(state.activeCanvasId).toBe("c2");
    const shown = state.widgets.find(w => w.id === "t1");
    expect(shown?.minimized).toBe(false);
    expect(shown?.zIndex).toBeGreaterThan(state.widgets.find(w => w.id === "w2")?.zIndex ?? 0);
    vi.useRealTimers();
  });

  it("puts the tab of a closed project desktop back, so the person is not left on a desktop with no tab", async () => {
    await goToTerminal(true);
    const state = useDesktopStore.getState();
    expect(state.activeCanvasId).toBe("c2");
    expect(state.canvases.find(c => c.id === "c2")?.hidden).toBe(false);
    expect(state.widgets.find(w => w.id === "t1")?.minimized).toBe(false);
    vi.useRealTimers();
  });
});
