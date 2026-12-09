import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ widgets: [] as { id: string; type: string; config: Record<string, unknown> }[] }));
vi.mock("../../canvas/layout/store", () => ({
  useDesktopStore: (select: (s: unknown) => unknown) =>
    select({ widgets: store.widgets, canvases: [{ id: "c1", projectId: "p1" }], activeCanvasId: "c1" }),
}));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchConnections: vi.fn(), fetchDetail: vi.fn(), fetchContent: vi.fn(), updateEntity: vi.fn(), deleteEntity: vi.fn() };
});

import * as api from "./api";
import { detail, entity } from "./fixtures";
import { EntityOpener, groupConnections } from "./EntityOpener";
import { registerTerminalTyper } from "../terminal/terminalTypers";
import type { ItemActions } from "../terminal/useItemActions";
import { flush } from "./testing";

const fetchConnections = vi.mocked(api.fetchConnections);
const fetchDetail = vi.mocked(api.fetchDetail);

const DECISION = entity("a", "Asignación por zona", "2026-11-10T16:15:00+00:00");
const MEETING = entity("m", "Reunión con operaciones", "2026-11-10T15:00:00+00:00", { kind: "source", subtype: "meeting" });
const link = (relation: string, direction: "outgoing" | "incoming", other: api.Entity | null, commitSha?: string): api.Connection => ({
  relation, direction, confirmation: "confirmed", ref: other?.id ?? `commit:${commitSha}`, other,
  commit: commitSha ? { sha: commitSha, title: "Fix zones", author: "Ana", occurred_at: "2026-11-11T10:00:00+00:00" } : null,
});

function makeActions(over: Partial<ItemActions> = {}): ItemActions {
  return {
    statusOf: e => e.status, isHidden: () => false, setStatus: vi.fn(), remove: vi.fn(), notify: vi.fn(),
    toast: null, dismiss: vi.fn(), ...over,
  };
}

function show(over: { actions?: ItemActions } = {}) {
  const actions = over.actions ?? makeActions();
  const handlers = { onThread: vi.fn(), onOpenRelations: vi.fn(), onClose: vi.fn() };
  render(<EntityOpener entity={DECISION} projectId="p1" actions={actions} {...handlers} />);
  return { actions, ...handlers };
}

beforeEach(() => {
  vi.useFakeTimers();
  store.widgets = [];
  fetchDetail.mockReset().mockResolvedValue(detail());
  fetchConnections.mockReset().mockResolvedValue({ entity: DECISION, connections: [link("came_from", "outgoing", MEETING)], truncated: false });
});
afterEach(() => vi.useRealTimers());

describe("grouping the connections", () => {
  it("reads each relation as it goes from the item, and keeps the order they came in", () => {
    const groups = groupConnections([link("came_from", "outgoing", MEETING), link("affects", "outgoing", MEETING), link("came_from", "incoming", MEETING)]);
    expect(groups.map(g => g.label)).toEqual(["Salió de", "Afecta a", "Generó"]);
  });
});

describe("the item's modal", () => {
  it("shows what the item is connected to, and opens one in the same modal with a way back", async () => {
    show();
    await flush();
    screen.getByRole("heading", { name: "Conectado con" });
    expect(screen.queryByRole("button", { name: "Atrás" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Reunión con operaciones/ }));
    await flush();
    expect(fetchConnections).toHaveBeenLastCalledWith("entity:m");
    fireEvent.click(screen.getByRole("button", { name: /Atrás/ }));
    await flush();
    expect(fetchConnections).toHaveBeenLastCalledWith("entity:a");
    expect(screen.queryByRole("button", { name: /Atrás/ })).toBeNull();
  });

  it("lists a commit it is connected to without making it a button, and says when there is nothing", async () => {
    fetchConnections.mockResolvedValue({ entity: DECISION, connections: [link("related_to", "outgoing", null, "abc1234def5678")], truncated: false });
    show();
    await flush();
    screen.getByText(/abc1234/);
    expect(screen.queryByRole("button", { name: /Fix zones/ })).toBeNull();
  });

  it("says when there are more connections than fit", async () => {
    fetchConnections.mockResolvedValue({ entity: DECISION, connections: [link("came_from", "outgoing", MEETING)], truncated: true });
    show();
    await flush();
    screen.getByText(/Hay más conexiones de las que caben/);
  });

  it("tells a connection that could not be read, without hiding the item", async () => {
    fetchConnections.mockRejectedValue(new Error("server down"));
    show();
    await flush();
    screen.getByText(/No pude leer las conexiones: server down/);
    screen.getByRole("dialog");
  });

  it("closes first and then lights the thread or opens the relations", async () => {
    const { onThread, onOpenRelations, onClose } = show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Resaltar hilo/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onThread).toHaveBeenCalledWith(DECISION);
    fireEvent.click(screen.getByRole("button", { name: /Ver relaciones/ }));
    expect(onOpenRelations).toHaveBeenCalledWith("entity:a");
  });

  it("marks it attended to through the shared actions and closes", async () => {
    const { actions, onClose } = show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Atendido/ }));
    expect(actions.setStatus).toHaveBeenCalledWith(DECISION, "done");
    expect(onClose).toHaveBeenCalled();
  });

  it("closes also when it reopens an item, so the notice with 'Deshacer' is not left behind the modal", async () => {
    const actions = makeActions({ statusOf: () => "done" });
    const { onClose } = show({ actions });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Reabrir/ }));
    expect(actions.setStatus).toHaveBeenCalledWith(DECISION, "active");
    expect(onClose).toHaveBeenCalled();
  });

  it("deletes through the shared actions, which keep the way to undo it", async () => {
    const { actions, onClose } = show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Eliminar/ }));
    expect(actions.remove).toHaveBeenCalledWith(DECISION);
    expect(onClose).toHaveBeenCalled();
  });
});

describe("taking an item up in a terminal", () => {
  const terminal = (id: string, config: Record<string, unknown> = {}) => ({ id, type: "terminal", config });

  it("offers nothing when the desktop has no terminal on screen", async () => {
    store.widgets = [terminal("w-t")];
    show();
    await flush();
    expect(screen.queryByRole("button", { name: /Retomar en Claude/ })).toBeNull();
  });

  it("types the pointer in the only terminal, never Enter, and says what to do next", async () => {
    const typer = vi.fn(() => true);
    const off = registerTerminalTyper("w-one", typer);
    store.widgets = [terminal("w-one")];
    const { actions, onClose } = show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Retomar en Claude/ }));
    expect(typer).toHaveBeenCalledTimes(1);
    const typed = (typer.mock.calls[0] as unknown as [string])[0];
    expect(typed).toContain("entity:a");
    expect(typed).not.toContain("Asignación por zona");
    expect(typed).not.toContain("\r");
    expect(actions.notify).toHaveBeenCalledWith(expect.stringContaining("Pulsa Enter"));
    expect(onClose).toHaveBeenCalled();
    off();
  });

  it("lets the person choose among several terminals, and leaves out those of another project", async () => {
    const one = vi.fn(() => true);
    const two = vi.fn(() => true);
    const other = vi.fn(() => true);
    const offs = [registerTerminalTyper("w-1", one), registerTerminalTyper("w-2", two), registerTerminalTyper("w-3", other)];
    store.widgets = [terminal("w-1"), terminal("w-2"), terminal("w-3", { projectId: "p2" })];
    show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Retomar en Claude/ }));
    expect(one).not.toHaveBeenCalled();
    screen.getByRole("group", { name: "Elegir terminal" });
    expect(screen.queryByRole("button", { name: "Terminal 3" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Terminal 2" }));
    expect(two).toHaveBeenCalledTimes(1);
    expect(one).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    offs.forEach(off => off());
  });

  it("closes the choice of terminal when 'Retomar' is pressed again", async () => {
    const offs = [registerTerminalTyper("w-x", () => true), registerTerminalTyper("w-y", () => true)];
    store.widgets = [terminal("w-x"), terminal("w-y")];
    show();
    await flush();
    const retake = screen.getByRole("button", { name: /Retomar en Claude/ });
    fireEvent.click(retake);
    screen.getByRole("group", { name: "Elegir terminal" });
    fireEvent.click(retake);
    expect(screen.queryByRole("group", { name: "Elegir terminal" })).toBeNull();
    offs.forEach(off => off());
  });

  it("says so, and stays open, when the terminal is not connected", async () => {
    const off = registerTerminalTyper("w-down", () => false);
    store.widgets = [terminal("w-down")];
    const { actions, onClose } = show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Retomar en Claude/ }));
    screen.getByText(/La terminal no está conectada/);
    expect(onClose).not.toHaveBeenCalled();
    expect(actions.notify).not.toHaveBeenCalled();
    off();
  });
});
