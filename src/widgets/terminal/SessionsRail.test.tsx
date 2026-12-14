// The sessions list: what each live session shows, how it is opened, renamed and closed, and the
// earlier conversations that continue in a new session. The network is a mock.

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api/client", () => ({ apiGet: vi.fn() }));
vi.mock("../../hooks/useConfirm", () => ({ confirm: vi.fn() }));

import { apiGet } from "../../lib/api/client";
import { confirm } from "../../hooks/useConfirm";
import { flush } from "../history/testing";
import { SessionsRail } from "./SessionsRail";
import { useConversations } from "../conversations/useConversations";
import { MAX_LIVE_SESSIONS, type AgentSession } from "./sessionModel";
import type { SessionStatus } from "./sessionState";

const get = vi.mocked(apiGet);
const ask = vi.mocked(confirm);

const conversation = (id: string, title: string | null, first = "primer mensaje") => ({
  id, title, first_prompt: first, last_prompt: null, started_at: null, last_activity: new Date().toISOString(),
  git_branch: null, size_bytes: 1, entity_id: null, linked: 0,
});

interface World {
  terminal: Record<string, { session_id: string; entity_id: string; title: string }[]>;
  previous: ReturnType<typeof conversation>[];
  previousFails: boolean;
  items: Record<string, unknown[]>;
}
let world: World;

beforeEach(() => {
  vi.useFakeTimers();
  world = { terminal: {}, previous: [], previousFails: false, items: {} };
  get.mockReset();
  ask.mockReset();
  get.mockImplementation(async (path: string) => {
    const terminal = path.match(/^\/api\/v1\/terminal\/sessions\/([^/]+)\/conversations$/);
    if (terminal) return { items: world.terminal[decodeURIComponent(terminal[1])] ?? [] };
    if (/\/projects\/[^/]+\/conversations$/.test(path)) {
      if (world.previousFails) throw new Error("sin conexión");
      return { items: world.previous };
    }
    const connections = path.match(/^\/api\/v1\/entities\/([^/]+)\/connections/);
    if (connections) return { connections: world.items[decodeURIComponent(connections[1])] ?? [] };
    return { items: [] };
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const field = () => screen.getByRole("textbox", { name: "Nombre de la sesión" });
const typeName = (value: string) => fireEvent.change(field(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(field(), { key });

const alive = (key: string, output_ago_ms: number | null): SessionStatus => ({ key, alive: output_ago_ms !== null, output_ago_ms });

function setup(over: Partial<Omit<React.ComponentProps<typeof SessionsRail>, "conversations">> = {}) {
  const props = {
    sessions: [{ key: "s1" }, { key: "s2", name: "Migración" }] as AgentSession[],
    active: "s1",
    projectId: "p1" as string | null,
    connection: "connected" as const,
    statuses: { s1: alive("s1", 100), s2: alive("s2", 60_000) },
    onSelect: vi.fn(), onNew: vi.fn(), onResume: vi.fn(), onRename: vi.fn(), onClose: vi.fn(), onReports: vi.fn(), mode: "open" as "open" | "strip", width: 210, onToggleFold: vi.fn(),
    ...over,
  };
  function Harness() {
    const conversations = useConversations(props.projectId);
    return <SessionsRail {...props} conversations={conversations} />;
  }
  render(<Harness />);
  return props;
}

describe("the sessions list", () => {
  it("shows each live session with its name and what it is doing", async () => {
    setup();
    await flush();
    expect(screen.getByRole("button", { name: /Nueva sesión/ })).not.toBeNull();
    expect(screen.getByText("Sesión nueva")).not.toBeNull();
    expect(screen.getByText("Migración")).not.toBeNull();
    expect(screen.getByRole("img", { name: "Trabajando" })).not.toBeNull();
    expect(screen.getByRole("img", { name: "En reposo" })).not.toBeNull();
    expect(screen.getByText("2 de 6 sesiones")).not.toBeNull();
  });

  it("uses the title Claude gave the conversation when the person set no name", async () => {
    world.terminal.s1 = [{ session_id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", entity_id: "e1", title: "Arreglar el login" }];
    setup();
    await flush();
    expect(screen.getByText("Arreglar el login")).not.toBeNull();
  });

  it("selects a session with a click", async () => {
    const props = setup();
    await flush();
    fireEvent.click(screen.getByText("Migración"));
    expect(props.onSelect).toHaveBeenCalledWith("s2");
  });

  it("opens a new session, and cannot at the limit", async () => {
    const props = setup();
    fireEvent.click(screen.getByRole("button", { name: /Nueva sesión/ }));
    expect(props.onNew).toHaveBeenCalledTimes(1);
  });

  it("disables the new-session button when the widget holds the most it may", async () => {
    const sessions = Array.from({ length: MAX_LIVE_SESSIONS }, (_, i) => ({ key: `k${i}` }));
    const props = setup({ sessions, active: "k0", statuses: {} });
    const button = screen.getByRole("button", { name: /Nueva sesión/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(props.onNew).not.toHaveBeenCalled();
  });
});

describe("renaming", () => {
  it("renames with a double click and Enter", async () => {
    const props = setup();
    await flush();
    fireEvent.doubleClick(screen.getByText("Migración"));
    typeName("Auth");
    press("Enter");
    expect(props.onRename).toHaveBeenCalledWith("s2", "Auth");
  });

  it("renames with F2", async () => {
    const props = setup();
    await flush();
    fireEvent.keyDown(screen.getByText("Migración").closest("button")!, { key: "F2" });
    typeName("Migración 2");
    press("Enter");
    expect(props.onRename).toHaveBeenCalledWith("s2", "Migración 2");
  });

  it("Esc cancels the rename", async () => {
    const props = setup();
    await flush();
    fireEvent.doubleClick(screen.getByText("Migración"));
    typeName("xyz");
    press("Escape");
    expect(props.onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Nombre de la sesión" })).toBeNull();
  });

  it("an empty name is sent so the model brings back Claude's title", async () => {
    const props = setup();
    await flush();
    fireEvent.doubleClick(screen.getByText("Migración"));
    typeName("");
    press("Enter");
    expect(props.onRename).toHaveBeenCalledWith("s2", "");
  });

  it("does not rename when nothing changed", async () => {
    const props = setup();
    await flush();
    fireEvent.doubleClick(screen.getByText("Migración"));
    press("Enter");
    expect(props.onRename).not.toHaveBeenCalled();
  });
});

describe("closing a session", () => {
  it("closes one at once when nothing waits in it", async () => {
    const props = setup();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar Migración" }));
    expect(props.onClose).toHaveBeenCalledWith("s2");
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks first when its conversation left something waiting", async () => {
    world.terminal.s2 = [{ session_id: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb", entity_id: "e2", title: "Migración de datos" }];
    world.items.e2 = [{
      relation: "came_from", direction: "incoming",
      other: { id: "t1", kind: "task", title: "Migrar", status: "open", confirmation: "confirmed" },
    }];
    const props = setup({ sessions: [{ key: "s1" }, { key: "s2", name: "Migración" }] });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar Migración" }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
    ask.mock.calls[0][0].onConfirm();
    expect(props.onClose).toHaveBeenCalledWith("s2");
  });

  it("offers no close button on the only session: closing the widget does that", async () => {
    setup({ sessions: [{ key: "s1" }], statuses: {} });
    await flush();
    expect(screen.queryByRole("button", { name: /^Cerrar/ })).toBeNull();
  });
});

describe("earlier conversations", () => {
  it("continues one in a new session, or as a copy", async () => {
    world.previous = [conversation("11111111-1111-4111-8111-111111111111", "Revisar el esquema")];
    const props = setup();
    await flush();
    fireEvent.click(screen.getByText("Revisar el esquema"));
    expect(props.onResume).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", false);
    fireEvent.click(screen.getByRole("button", { name: /como copia/ }));
    expect(props.onResume).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", true);
  });

  it("does not list a conversation that is already running in one of the sessions", async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    world.previous = [conversation(id, "Ya abierta"), conversation("33333333-3333-4333-8333-333333333333", "Otra")];
    world.terminal.s1 = [{ session_id: id, entity_id: "e1", title: "Ya abierta" }];
    setup();
    await flush();
    const group = screen.getAllByRole("list")[1];
    expect(within(group).queryByText("Ya abierta")).toBeNull();
    expect(within(group).getByText("Otra")).not.toBeNull();
  });

  it("says so when the project has none yet", async () => {
    setup();
    await flush();
    expect(screen.getByText(/Aún no hay conversaciones anteriores/)).not.toBeNull();
  });

  it("says it could not read them and offers to try again", async () => {
    world.previousFails = true;
    setup();
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("No se pudieron leer las conversaciones");
    expect(screen.getByRole("button", { name: "Reintentar" })).not.toBeNull();
  });

  it("has no earlier conversations without a project", async () => {
    setup({ projectId: null });
    await flush();
    expect(screen.queryByRole("heading", { name: "Anteriores" })).toBeNull();
  });

  it("cannot continue one while the widget holds the most sessions it may", async () => {
    world.previous = [conversation("44444444-4444-4444-8444-444444444444", "Pendiente")];
    const sessions = Array.from({ length: MAX_LIVE_SESSIONS }, (_, i) => ({ key: `k${i}` }));
    const props = setup({ sessions, active: "k0", statuses: {} });
    await flush();
    fireEvent.click(screen.getByText("Pendiente"));
    expect(props.onResume).not.toHaveBeenCalled();
  });
});

describe("searching", () => {
  it("hides the live sessions and earlier conversations that do not match", async () => {
    world.previous = [conversation("55555555-5555-4555-8555-555555555555", "Revisar el esquema")];
    setup();
    await flush();
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar sesiones" }), { target: { value: "esquema" } });
    expect(screen.getByText("Revisar el esquema")).not.toBeNull();
    expect(screen.getByText("Migración").closest("li")!.hasAttribute("hidden")).toBe(true);
    expect(screen.getByText("Ninguna sesión en curso coincide.")).not.toBeNull();
  });
});

describe("folded to a strip", () => {
  it("shows a dot per session with its state and what waits, and selects with a click", async () => {
    world.terminal.s2 = [{ session_id: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb", entity_id: "e2", title: "Migración de datos" }];
    world.items.e2 = [{
      relation: "came_from", direction: "incoming",
      other: { id: "t1", kind: "task", title: "Migrar", status: "open", confirmation: "confirmed" },
    }];
    const props = setup({ mode: "strip", width: 52 });
    await flush();
    const strip = document.querySelector(".sr-strip") as HTMLElement;
    expect(strip.hasAttribute("hidden")).toBe(false);
    expect(document.querySelector(".sr-full")!.hasAttribute("hidden")).toBe(true);
    const dot = within(strip).getByRole("button", { name: /Migración: En reposo, 1 pendientes|Migración: Espera algo de ti, 1 pendientes/ });
    fireEvent.click(dot);
    expect(props.onSelect).toHaveBeenCalledWith("s2");
  });

  it("opens the list again and starts a session from the strip", async () => {
    const props = setup({ mode: "strip", width: 52 });
    await flush();
    const strip = document.querySelector(".sr-strip") as HTMLElement;
    fireEvent.click(within(strip).getByRole("button", { name: "Mostrar la lista de sesiones" }));
    expect(props.onToggleFold).toHaveBeenCalledTimes(1);
    fireEvent.click(within(strip).getByRole("button", { name: "Nueva sesión" }));
    expect(props.onNew).toHaveBeenCalledTimes(1);
  });

  it("the open list has a button to fold it", async () => {
    const props = setup();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Plegar la lista de sesiones" }));
    expect(props.onToggleFold).toHaveBeenCalledTimes(1);
  });
});
