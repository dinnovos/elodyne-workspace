// The hub: projects, their conversations, opening a terminal bound to a project, and not opening a
// conversation twice. The network and the canvas store are mocks.

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasTab } from "../../canvas/layout/types";

const addWidget = vi.hoisted(() => vi.fn());
const switchCanvas = vi.hoisted(() => vi.fn());
const bringToFront = vi.hoisted(() => vi.fn());
const setMinimized = vi.hoisted(() => vi.fn());
const openProjectDesktop = vi.hoisted(() => vi.fn());
const desktop = vi.hoisted(() => ({ canvases: [] as unknown[], activeCanvasId: "c1" }));
vi.mock("../../canvas/layout/store", () => ({
  useDesktopStore: (select: (s: unknown) => unknown) =>
    select({ ...desktop, addWidget, switchCanvas, bringToFront, setMinimized, openProjectDesktop }),
}));
vi.mock("../../lib/api/client", async importOriginal => {
  const real = await importOriginal<typeof import("../../lib/api/client")>();
  return { ...real, apiGet: vi.fn() };
});
vi.mock("../terminal/conversationsApi", async importOriginal => {
  const real = await importOriginal<typeof import("../terminal/conversationsApi")>();
  return { ...real, fetchConversations: vi.fn() };
});

import * as client from "../../lib/api/client";
import * as conversationsApi from "../terminal/conversationsApi";
import type { Conversation } from "../terminal/conversationsApi";
import { flush } from "../history/testing";
import { ProjectsWidget } from "./ProjectsWidget";

const apiGet = vi.mocked(client.apiGet);
const fetchConversations = vi.mocked(conversationsApi.fetchConversations);
const SESSION = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

const projects = [
  { id: "p1", name: "Albi", color: "#ff0000", path: "D:/albi" },
  { id: "p2", name: "Elodyne", color: "#00ff00", path: "D:/elodyne" },
];

function conversation(id: string): Conversation {
  return {
    id, title: "Arreglar el login", first_prompt: "El login falla", last_prompt: null,
    started_at: null, last_activity: new Date(Date.now() - 3600_000).toISOString(),
    git_branch: null, size_bytes: 1, entity_id: null, linked: 0,
  };
}
function canvasWith(id: string, label: string, terminalConfig: Record<string, unknown> | null): CanvasTab {
  const widgets = terminalConfig
    ? [{ id: `t-${id}`, type: "terminal", pos: [0, 0], size: [1, 1], zIndex: 1, minimized: true, maximized: false, savedRect: null, config: terminalConfig }]
    : [];
  return { id, label, widgets, viewport: { x: 0, y: 0, zoom: 1 }, maxZ: 1 } as CanvasTab;
}

beforeEach(() => {
  vi.useFakeTimers();
  desktop.canvases = [canvasWith("c1", "Principal", null)];
  desktop.activeCanvasId = "c1";
  apiGet.mockResolvedValue(projects);
  fetchConversations.mockResolvedValue({ items: [conversation(SESSION)] });
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const mount = async () => { render(<ProjectsWidget id="w1" config={{}} />); await flush(); };
const click = async (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await flush(); };

describe("ProjectsWidget", () => {
  it("lists every project and reads conversations only for the ones opened", async () => {
    await mount();
    expect(screen.getByText("Albi")).toBeTruthy();
    expect(screen.getByText("Elodyne")).toBeTruthy();
    expect(fetchConversations).not.toHaveBeenCalled();
    await click("Albi");
    expect(fetchConversations).toHaveBeenCalledTimes(1);
    expect(fetchConversations).toHaveBeenCalledWith("p1");
  });

  it("starts a new session bound to the project it was asked in", async () => {
    await mount();
    await click("Nueva sesión en Elodyne");
    expect(addWidget).toHaveBeenCalledWith("terminal", expect.any(Array), expect.any(Array), { projectId: "p2" });
  });

  it("continues a conversation in a terminal of that project, or as a copy", async () => {
    await mount();
    await click("Albi");
    await click("Retomar");
    expect(addWidget).toHaveBeenLastCalledWith("terminal", expect.any(Array), expect.any(Array),
      { projectId: "p1", resumeSessionId: SESSION, resumeFork: false });
    await click("Como copia");
    expect(addWidget).toHaveBeenLastCalledWith("terminal", expect.any(Array), expect.any(Array),
      { projectId: "p1", resumeSessionId: SESSION, resumeFork: true });
  });

  it("does not open a conversation that already has a terminal: it says where and goes there", async () => {
    desktop.canvases = [canvasWith("c1", "Principal", null), canvasWith("c2", "Albi", { projectId: "p1", resumeSessionId: SESSION })];
    await mount();
    await click("Albi");
    expect(screen.getByText("en uso en el escritorio de Albi")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retomar" })).toBeNull();
    await click("Ir al terminal");
    expect(switchCanvas).toHaveBeenCalledWith("c2");
    expect(setMinimized).toHaveBeenCalledWith("t-c2", false);
    expect(bringToFront).toHaveBeenCalledWith("t-c2");
    expect(addWidget).not.toHaveBeenCalled();
  });

  it("says 'abierta aquí' and does not switch desktops when the terminal is on this one", async () => {
    desktop.canvases = [canvasWith("c1", "Principal", { projectId: "p1", resumeSessionId: SESSION })];
    await mount();
    await click("Albi");
    expect(screen.getByText("abierta aquí")).toBeTruthy();
    await click("Ir al terminal");
    expect(switchCanvas).not.toHaveBeenCalled();
    expect(bringToFront).toHaveBeenCalledWith("t-c1");
  });

  it("brings back the tab of a project desktop that was closed, instead of switching to one with no tab", async () => {
    desktop.canvases = [
      canvasWith("c1", "Principal", null),
      { ...canvasWith("c2", "Albi", { projectId: "p1", resumeSessionId: SESSION }), projectId: "p1", hidden: true } as CanvasTab,
    ];
    await mount();
    await click("Albi");
    await click("Ir al terminal");
    expect(openProjectDesktop).toHaveBeenCalledWith("p1", "Albi");
    expect(switchCanvas).not.toHaveBeenCalled();
    expect(bringToFront).toHaveBeenCalledWith("t-c2");
    vi.useRealTimers();
  });
});
