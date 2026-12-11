// The whole widget: the list, opening a conversation, resuming it in a new terminal, and what
// happens when the server or the clipboard fail. The network and the canvas store are mocks.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({ id: "p1" as string | null }));
const addWidget = vi.hoisted(() => vi.fn());
vi.mock("../../canvas/layout/store", () => ({
  useDesktopProjectId: () => project.id,
  useDesktopStore: (select: (s: { addWidget: typeof addWidget }) => unknown) => select({ addWidget }),
}));
vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchConversations: vi.fn() };
});

import * as api from "./api";
import * as historyApi from "../history/api";
import type { Conversation } from "./api";
import { deferred, entity } from "../history/fixtures";
import { advance, flush } from "../history/testing";
import { ConversationsWidget } from "./ConversationsWidget";

const fetchConversations = vi.mocked(api.fetchConversations);
const fetchConnections = vi.mocked(historyApi.fetchConnections);

const ID_A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const ID_B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

function conversation(id: string, over: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: "Arreglar el inicio de sesión",
    first_prompt: "El login falla con correos largos",
    last_prompt: "Ahora revisemos el cierre de sesión",
    started_at: "2026-11-20T14:00:00.000Z",
    last_activity: new Date(Date.now() - 3 * 3600_000).toISOString(),
    git_branch: "main",
    size_bytes: 1000,
    entity_id: null,
    linked: 0,
    ...over,
  };
}

const mount = () => render(<ConversationsWidget id="w1" config={{}} />);
const click = async (name: string | RegExp, index = 0) => {
  fireEvent.click(screen.getAllByRole("button", { name })[index]);
  await flush();
};
const rows = () => [...document.querySelectorAll(".cv-row")];

beforeEach(() => {
  vi.useFakeTimers();
  project.id = "p1";
  addWidget.mockReset();
  fetchConversations.mockReset();
  fetchConnections.mockReset();
  fetchConversations.mockResolvedValue({
    items: [conversation(ID_A), conversation(ID_B, { title: null, first_prompt: "Qué hacemos con los reembolsos", last_prompt: null, git_branch: null })],
  });
});
afterEach(() => vi.useRealTimers());

describe("the list", () => {
  it("asks for a project when the desktop has none", async () => {
    project.id = null;
    mount();
    await flush();
    screen.getByText(/Las conversaciones son de un proyecto/);
    expect(fetchConversations).not.toHaveBeenCalled();
  });

  it("lists the conversations with their title, when they happened and the branch, and how many", async () => {
    mount();
    await flush();
    expect(fetchConversations).toHaveBeenCalledWith("p1");
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toContain("Arreglar el inicio de sesión");
    expect(rows()[0].textContent).toContain("hace 3 horas");
    expect(rows()[0].textContent).toContain("main");
    expect(document.querySelector(".cv-count")?.textContent).toBe("2");
  });

  it("falls back to the first message when Claude gave it no title", async () => {
    mount();
    await flush();
    expect(rows()[1].querySelector(".cv-title")?.textContent).toBe("Qué hacemos con los reembolsos");
  });

  it("says there is nothing yet, not that it failed", async () => {
    fetchConversations.mockResolvedValue({ items: [] });
    mount();
    await flush();
    screen.getByText("Todavía no hay conversaciones.");
    expect(document.querySelector(".cv-count")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says it is loading, then why it could not read, and offers to try again", async () => {
    const pending = deferred<api.ConversationList>();
    fetchConversations.mockReturnValueOnce(pending.promise);
    mount();
    await flush();
    screen.getByText("Cargando…");
    await act(async () => { pending.reject(new Error("server down")); });
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("No pude leer las conversaciones: server down");
    expect(screen.queryByText("Todavía no hay conversaciones.")).toBeNull();

    fetchConversations.mockResolvedValue({ items: [conversation(ID_A)] });
    await click("Reintentar");
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows what was typed as text, never as markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    fetchConversations.mockResolvedValue({ items: [conversation(ID_A, { title: hostile, first_prompt: hostile, last_prompt: hostile })] });
    mount();
    await flush();
    await click(/img src/);
    expect(document.querySelector(".cv-widget img, .cv-widget script")).toBeNull();
    expect(document.querySelector(".cv-panel")?.textContent).toContain(hostile);
  });
});

describe("the order", () => {
  const old = conversation(ID_A, { title: "Vieja pero activa", started_at: "2026-11-01T10:00:00.000Z", last_activity: new Date(Date.now() - 1 * 3600_000).toISOString() });
  const fresh = conversation(ID_B, { title: "Nueva pero quieta", started_at: "2026-12-01T10:00:00.000Z", last_activity: new Date(Date.now() - 48 * 3600_000).toISOString() });
  const titles = () => rows().map(r => r.querySelector(".cv-title")?.textContent);

  beforeEach(() => {
    window.localStorage.clear();
    fetchConversations.mockResolvedValue({ items: [fresh, old] });
  });

  it("starts by the last message, and offers the creation date too", async () => {
    mount();
    await flush();
    expect(titles()).toEqual(["Vieja pero activa", "Nueva pero quieta"]);
    expect(screen.getByRole("button", { name: "Último mensaje" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Creación" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("reorders by creation and says when each one was created", async () => {
    mount();
    await flush();
    await click("Creación");
    expect(titles()).toEqual(["Nueva pero quieta", "Vieja pero activa"]);
    expect(screen.getByRole("button", { name: "Creación" }).getAttribute("aria-pressed")).toBe("true");
    expect(rows()[0].querySelector(".cv-meta")?.textContent).toMatch(/^creada /);
    await click("Último mensaje");
    expect(titles()).toEqual(["Vieja pero activa", "Nueva pero quieta"]);
    expect(rows()[0].querySelector(".cv-meta")?.textContent).toContain("hace 1 hora");
  });

  it("keeps open what was open when the order changes", async () => {
    mount();
    await flush();
    await click(/Vieja pero activa/);
    await click("Creación");
    expect(document.querySelectorAll(".cv-panel")).toHaveLength(1);
    expect(document.querySelector(".cv-row--open .cv-title")?.textContent).toBe("Vieja pero activa");
  });

  it("remembers the choice the next time the widget opens", async () => {
    const first = mount();
    await flush();
    await click("Creación");
    first.unmount();
    mount();
    await flush();
    expect(titles()).toEqual(["Nueva pero quieta", "Vieja pero activa"]);
    expect(screen.getByRole("button", { name: "Creación" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("is not offered when there is nothing to order", async () => {
    fetchConversations.mockResolvedValue({ items: [old] });
    mount();
    await flush();
    expect(screen.queryByRole("button", { name: "Creación" })).toBeNull();
  });
});

describe("opening one", () => {
  it("unfolds the first and the last message of that conversation only", async () => {
    mount();
    await flush();
    expect(document.querySelector(".cv-panel")).toBeNull();
    await click(/Arreglar el inicio/);
    expect(document.querySelectorAll(".cv-panel")).toHaveLength(1);
    expect(document.querySelector(".cv-panel")?.textContent).toContain("El login falla con correos largos");
    expect(document.querySelector(".cv-panel")?.textContent).toContain("Ahora revisemos el cierre de sesión");
    expect(screen.getByRole("button", { name: /Arreglar el inicio/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("opening another one closes the first, and clicking the open one closes it", async () => {
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    await click(/Qué hacemos con los reembolsos/);
    expect(document.querySelectorAll(".cv-panel")).toHaveLength(1);
    expect(document.querySelector(".cv-panel")?.textContent).toContain("Qué hacemos con los reembolsos");
    // A conversation with one message has no "last" to show.
    expect(document.querySelector(".cv-panel")?.textContent).not.toContain("Último mensaje");
    await click(/Qué hacemos con los reembolsos/);
    expect(document.querySelector(".cv-panel")).toBeNull();
  });
});

describe("resuming", () => {
  it("opens a new terminal that continues that conversation", async () => {
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    await click("Retomar");
    expect(addWidget).toHaveBeenCalledOnce();
    const [type, , , config] = addWidget.mock.calls[0];
    expect(type).toBe("terminal");
    expect(config).toEqual({ resumeSessionId: ID_A, resumeFork: false });
  });

  it("can continue a copy instead", async () => {
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    await click("Retomar como copia");
    expect(addWidget.mock.calls[0][3]).toEqual({ resumeSessionId: ID_A, resumeFork: true });
  });

  it("opens each terminal a little apart from the last, so none hides another", async () => {
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    await click("Retomar");
    await click("Retomar");
    const [first, second] = addWidget.mock.calls.map(c => c[1] as [number, number]);
    expect(second[0]).toBeGreaterThan(first[0]);
    expect(second[1]).toBeGreaterThan(first[1]);
  });
});

describe("copying the id", () => {
  it("copies it and says so for a moment", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    await click("Copiar id");
    expect(writeText).toHaveBeenCalledWith(ID_A);
    screen.getByText("Copiado");
    await advance(2_500);
    expect(screen.queryByText("Copiado")).toBeNull();
  });

  it("says when it could not copy", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    await click("Copiar id");
    screen.getByText("No pude copiar");
    expect(screen.queryByText("Copiado")).toBeNull();
  });
});

describe("staying current", () => {
  it("reads again by itself while it is visible, and never shows an answer to an older read", async () => {
    mount();
    await flush();
    expect(fetchConversations).toHaveBeenCalledTimes(1);

    fetchConversations.mockResolvedValue({ items: [conversation(ID_A), conversation(ID_B), conversation("cccccccc-3333-4333-8333-cccccccccccc")] });
    await advance(31_000);
    expect(fetchConversations).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(3);

    const slow = deferred<api.ConversationList>();
    fetchConversations.mockReturnValueOnce(slow.promise);
    await advance(30_000);
    fetchConversations.mockResolvedValueOnce({ items: [conversation(ID_A)] });
    await advance(30_000);
    await act(async () => { slow.resolve({ items: [conversation(ID_A), conversation(ID_B)] }); });
    await flush();
    expect(rows()).toHaveLength(1);
  });

  it("does not read while the app is hidden, and reads again as soon as it is shown", async () => {
    mount();
    await flush();
    let visibility: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    try {
      fetchConversations.mockClear();
      await advance(95_000);
      expect(fetchConversations).not.toHaveBeenCalled();
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
      expect(fetchConversations).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it("starts from nothing when the project changes, and drops what the old project was still going to say", async () => {
    const late = deferred<api.ConversationList>();
    fetchConversations.mockReturnValueOnce(late.promise);
    const view = mount();
    await flush();
    project.id = "p2";
    fetchConversations.mockResolvedValue({ items: [conversation(ID_B, { title: "Del proyecto nuevo" })] });
    view.rerender(<ConversationsWidget id="w1" config={{}} />);
    await flush();
    await act(async () => { late.resolve({ items: [conversation(ID_A, { title: "Del proyecto viejo" })] }); });
    await flush();
    expect(fetchConversations).toHaveBeenLastCalledWith("p2");
    screen.getByText("Del proyecto nuevo");
    expect(screen.queryByText("Del proyecto viejo")).toBeNull();
  });

  it("closes what was open when the project changes", async () => {
    const view = mount();
    await flush();
    await click(/Arreglar el inicio/);
    expect(document.querySelector(".cv-panel")).not.toBeNull();
    project.id = "p2";
    view.rerender(<ConversationsWidget id="w1" config={{}} />);
    await flush();
    expect(document.querySelector(".cv-panel")).toBeNull();
  });
});

describe("what came out of a conversation", () => {
  const decision = entity("d1", "Usar puntaje ponderado", null, { kind: "decision" });
  const task = entity("t1", "Escribir la migración", null, { kind: "task" });
  const other = entity("t2", "Probar en staging", null, { kind: "task" });
  const link = (relation: string, direction: "incoming" | "outgoing", item: ReturnType<typeof entity>) => ({
    relation, direction, confirmation: "confirmed", ref: item.id, other: item, commit: null,
  });

  it("counts them on the row and lists them, grouped by kind, when it is opened", async () => {
    fetchConversations.mockResolvedValue({ items: [conversation(ID_A, { entity_id: "entity:a", linked: 3 })] });
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null),
      truncated: false,
      connections: [link("came_from", "incoming", decision), link("came_from", "incoming", task), link("came_from", "incoming", other)],
    });
    mount();
    await flush();
    expect(rows()[0].querySelector(".cv-meta")?.textContent).toContain("3 cosas");
    expect(fetchConnections).not.toHaveBeenCalled();

    await click(/Arreglar el inicio/);
    expect(fetchConnections).toHaveBeenCalledWith("entity:a", false, "came_from");
    const tree = document.querySelector(".cv-tree")?.textContent ?? "";
    expect(tree).toContain("Decisión (1)");
    expect(tree).toContain("Tarea (2)");
    expect(tree).toContain("Escribir la migración");
    expect(tree).toContain("Probar en staging");
  });

  it("ignores what is only related, and says so when nothing came out of it", async () => {
    fetchConversations.mockResolvedValue({ items: [conversation(ID_A, { entity_id: "entity:a", linked: 0 })] });
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false, connections: [link("related_to", "incoming", decision), link("came_from", "outgoing", task)],
    });
    mount();
    await flush();
    expect(rows()[0].querySelector(".cv-meta")?.textContent).not.toContain("cosa");
    await click(/Arreglar el inicio/);
    screen.getByText(/Todavía no se ha guardado nada que venga de esta conversación/);
    expect(document.querySelector(".cv-tree")).toBeNull();
  });

  it("says why it could not read them, and says '1 cosa' in the singular", async () => {
    fetchConversations.mockResolvedValue({ items: [conversation(ID_A, { entity_id: "entity:a", linked: 1 })] });
    fetchConnections.mockRejectedValue(new Error("sin red"));
    mount();
    await flush();
    expect(rows()[0].querySelector(".cv-meta")?.textContent).toContain("1 cosa");
    expect(rows()[0].querySelector(".cv-meta")?.textContent).not.toContain("1 cosas");
    await click(/Arreglar el inicio/);
    screen.getByText(/No pude leer lo que salió de esta conversación: sin red/);
  });

  it("shows no tree for a conversation the memory does not know", async () => {
    mount();
    await flush();
    await click(/Arreglar el inicio/);
    expect(fetchConnections).not.toHaveBeenCalled();
    expect(screen.queryByText("Salió de aquí")).toBeNull();
  });
});
