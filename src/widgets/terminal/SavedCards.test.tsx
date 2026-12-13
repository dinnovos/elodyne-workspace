import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn(), fetchDetail: vi.fn(), fetchContent: vi.fn(), updateEntity: vi.fn(), deleteEntity: vi.fn() };
});

vi.mock("./transcriptApi", async importOriginal => {
  const real = await importOriginal<typeof import("./transcriptApi")>();
  return {
    ...real,
    fetchMessages: vi.fn().mockResolvedValue({ items: [], total: 0, page: 0, pages: 1, page_size: 40, copy: { state: "ready" } }),
    searchMessages: vi.fn(),
  };
});

import * as api from "../history/api";
import { entity } from "../history/fixtures";
import { advance, flush } from "../history/testing";
import { shortWhen } from "./SavedCards";
import { ConversationPanel } from "./ConversationPanel";
import type { Retake } from "./retake";
import { UNDO_MS } from "./useItemActions";

const fetchConnections = vi.mocked(api.fetchConnections);
const fetchDetail = vi.mocked(api.fetchDetail);
const fetchContent = vi.mocked(api.fetchContent);
const updateEntity = vi.mocked(api.updateEntity);
const deleteEntity = vi.mocked(api.deleteEntity);

/** The cards as the person meets them: inside the panel, which owns their data, actions and modal. */
function Cards({ entityId, retake, withProject = false }: { entityId: string; retake?: Retake; withProject?: boolean }) {
  return (
    <ConversationPanel width={360} projectId={withProject ? "p1" : null} retake={retake}
      conversation={{ session_id: "s", entity_id: entityId, title: "Conversación" }} />
  );
}

const saved = entity("d1", "Usar puntaje ponderado", "2026-12-06T15:30:00Z", {
  kind: "decision", summary: "Priorizar por urgencia", fields: { rationale: "Es más justo" },
});

function detailOf(e: typeof saved, chars = 0) {
  return {
    entity: { ...e, created_by: "user", created_by_name: null }, project_name: "Albi",
    fields: e.fields, person: null, anchors: null, commits: [], content_chars: chars,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchConnections.mockReset().mockResolvedValue({
    entity: entity("entity:a", "x", null), truncated: false,
    connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "r", other: saved, commit: null }],
  });
  fetchDetail.mockReset().mockResolvedValue(detailOf(saved, 20));
  fetchContent.mockReset().mockResolvedValue({ content: "## Detalle\n\nTexto **largo**" });
  updateEntity.mockReset().mockResolvedValue(saved);
  deleteEntity.mockReset().mockResolvedValue(undefined);
});

async function openCard() {
  render(<Cards entityId="entity:a" />);
  await flush();
  const card = screen.getByRole("button", { name: /^Usar puntaje ponderado/ });
  card.focus();
  fireEvent.click(card);
  await flush();
  return card;
}

describe("the saved items as cards", () => {
  it("puts decisions first, folds a group away and marks what is not confirmed", async () => {
    const question = entity("q1", "¿Cuenta el supervisor?", "2026-12-05T15:00:00Z", { kind: "question", confirmation: "suggested" });
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [question, saved].map((other, i) => ({ relation: "came_from", direction: "incoming" as const, confirmation: "confirmed", ref: `r${i}`, other, commit: null })),
    });
    render(<Cards entityId="entity:a" />);
    await flush();
    const heads = screen.getAllByRole("button", { expanded: true });
    expect(heads.map(h => h.textContent)).toEqual(["Decisión1", "Pregunta1"]);
    expect(screen.getByRole("button", { name: /^¿Cuenta el supervisor/ }).textContent).toContain("sin confirmar");
    fireEvent.click(heads[1]);
    expect(heads[1].getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /^¿Cuenta el supervisor/ })).toBeNull();
    screen.getByRole("button", { name: /^Usar puntaje ponderado/ });
    vi.useRealTimers();
  });

  it("says when in few characters: the time today, the day otherwise, nothing without a date", () => {
    expect(shortWhen(entity("a", "x", "2026-12-06T15:30:00Z"), "2026-12-06")).toBe("10:30");
    expect(shortWhen(entity("a", "x", "2026-12-04T15:30:00Z"), "2026-12-06")).toBe("4 dic");
    expect(shortWhen(entity("a", "x", null), "2026-12-06")).toBe("");
  });

  it("shows a card with its title, summary and date, and opens the whole item in a modal", async () => {
    render(<Cards entityId="entity:a" />);
    await flush();
    const card = screen.getByRole("button", { name: /^Usar puntaje ponderado/ });
    expect(card.textContent).toContain("Priorizar por urgencia");
    fireEvent.click(card);
    await flush();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Texto");
    expect(screen.getByText("largo").tagName).toBe("STRONG");
    expect(dialog.textContent).toContain("Es más justo");
    vi.useRealTimers();
  });

  it("keeps its keys from reaching the widget it opened from", async () => {
    const outer = vi.fn();
    render(<div onKeyDown={outer}><Cards entityId="entity:a" /></div>);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }));
    await flush();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "x" });
    expect(outer).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("closes with Esc and gives the focus back to the card", async () => {
    const card = await openCard();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(card);
    vi.useRealTimers();
  });

  it("edits the title where it is: a double click, Enter saves only it, Esc cancels without saving", async () => {
    await openCard();
    fireEvent.doubleClick(screen.getByRole("heading", { name: "Usar puntaje ponderado" }));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Otra cosa" } });
    fireEvent.keyDown(screen.getByLabelText("Título"), { key: "Escape" });
    expect(screen.queryByLabelText("Título")).toBeNull();
    screen.getByRole("dialog");
    expect(updateEntity).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Editar el título" }));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Puntaje con pesos" } });
    fireEvent.keyDown(screen.getByLabelText("Título"), { key: "Enter" });
    await flush();
    expect(updateEntity).toHaveBeenCalledTimes(1);
    expect(updateEntity).toHaveBeenCalledWith("entity:d1", { title: "Puntaje con pesos" });
    expect(screen.queryByLabelText("Título")).toBeNull();
    // The focus is still inside, so Esc closes it.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.useRealTimers();
  });

  it("clears the text with Ctrl+Enter, saves when the field is left, and adds a missing summary", async () => {
    await openCard();
    fireEvent.click(screen.getByRole("button", { name: "Editar el texto" }));
    const text = screen.getByLabelText(/Texto completo/);
    fireEvent.change(text, { target: { value: "" } });
    fireEvent.keyDown(text, { key: "Enter" });
    expect(updateEntity).not.toHaveBeenCalled();
    fireEvent.keyDown(text, { key: "Enter", ctrlKey: true });
    await flush();
    expect(updateEntity).toHaveBeenLastCalledWith("entity:d1", { content: null });

    fireEvent.click(screen.getByRole("button", { name: "Editar el resumen" }));
    fireEvent.change(screen.getByLabelText("Resumen"), { target: { value: "Más corto" } });
    fireEvent.blur(screen.getByLabelText("Resumen"));
    await flush();
    expect(updateEntity).toHaveBeenLastCalledWith("entity:d1", { summary: "Más corto" });
    expect(updateEntity).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does not save an empty title and shows what the server refuses", async () => {
    await openCard();
    fireEvent.doubleClick(screen.getByRole("heading", { name: "Usar puntaje ponderado" }));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "   " } });
    fireEvent.keyDown(screen.getByLabelText("Título"), { key: "Enter" });
    expect(updateEntity).not.toHaveBeenCalled();
    screen.getByText("El título no puede quedar vacío.");

    updateEntity.mockRejectedValueOnce(new Error("title is too long"));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Otro" } });
    fireEvent.keyDown(screen.getByLabelText("Título"), { key: "Enter" });
    await flush();
    screen.getByText("title is too long");
    screen.getByLabelText("Título");
    vi.useRealTimers();
  });
});

describe("closing what was saved", () => {
  it("marks a row attended to in one click, moves it struck through to its group, and undoes it", async () => {
    render(<Cards entityId="entity:a" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Marcar «Usar puntaje ponderado» como atendido" }));
    expect(updateEntity).toHaveBeenCalledWith("entity:d1", { status: "done" });
    screen.getByText("No queda nada abierto en esta conversación.");
    const done = screen.getByRole("button", { name: /^Atendido/ });
    expect(done.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(done);
    expect(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }).closest(".sc-closed")).not.toBeNull();
    screen.getByText("Marcado como atendido");

    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await flush();
    expect(updateEntity).toHaveBeenLastCalledWith("entity:d1", { status: "active" });
    expect(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }).closest(".sc-closed")).toBeNull();
    vi.useRealTimers();
  });

  it("puts a status back and says so when the server refuses it", async () => {
    updateEntity.mockRejectedValueOnce(new Error("sin red"));
    render(<Cards entityId="entity:a" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Archivar «Usar puntaje ponderado»" }));
    await flush();
    screen.getByText(/No pude cambiar «Usar puntaje ponderado»: sin red/);
    expect(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }).closest(".sc-archived")).toBeNull();
    vi.useRealTimers();
  });

  it("deletes only once the undo time is over, and not at all when undone", async () => {
    render(<Cards entityId="entity:a" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar «Usar puntaje ponderado»" }));
    expect(screen.queryByRole("button", { name: /^Usar puntaje ponderado/ })).toBeNull();
    await advance(UNDO_MS - 1000);
    expect(deleteEntity).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    screen.getByRole("button", { name: /^Usar puntaje ponderado/ });
    await advance(UNDO_MS);
    expect(deleteEntity).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }), { key: "Delete" });
    await advance(UNDO_MS + 100);
    expect(deleteEntity).toHaveBeenCalledWith("entity:d1");
    vi.useRealTimers();
  });

  it("sends a waiting delete when the panel closes", async () => {
    const { unmount } = render(<Cards entityId="entity:a" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar «Usar puntaje ponderado»" }));
    unmount();
    expect(deleteEntity).toHaveBeenCalledWith("entity:d1");
    vi.useRealTimers();
  });

  it("closes from the modal with a key: D attended to, Supr deleted", async () => {
    await openCard();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "d" });
    expect(updateEntity).toHaveBeenCalledWith("entity:d1", { status: "done" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Atendido/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }));
    await flush();
    screen.getByRole("button", { name: "Reabrir" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Delete" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Usar puntaje ponderado/ })).toBeNull();
    vi.useRealTimers();
  });

  it("says so when the server left older items out, and says nothing otherwise", async () => {
    render(<Cards entityId="entity:a" />);
    await flush();
    expect(screen.queryByText(/Hay más elementos/)).toBeNull();
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: true,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "r", other: saved, commit: null }],
    });
    window.dispatchEvent(new CustomEvent("elodyne:data-changed", { detail: { resource: "memory" } }));
    await advance(1000);
    screen.getByText(/Hay más elementos de los que caben aquí/);
    vi.useRealTimers();
  });

  it("keeps archived items out of sight until asked", async () => {
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "r", other: { ...saved, status: "archived" }, commit: null }],
    });
    render(<Cards entityId="entity:a" />);
    await flush();
    expect(screen.queryByRole("button", { name: /^Usar puntaje ponderado/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mostrar archivados (1)" }));
    screen.getByRole("button", { name: "Desarchivar «Usar puntaje ponderado»" });
    vi.useRealTimers();
  });
});

describe("taking an item up in Claude", () => {
  function retakeOf(typed = true) {
    return { send: vi.fn().mockReturnValue(typed), sendDocument: vi.fn().mockReturnValue(typed), beginDrag: vi.fn() };
  }
  async function show(retake: ReturnType<typeof retakeOf> | undefined) {
    render(<Cards entityId="entity:a" retake={retake as Retake | undefined} />);
    await flush();
  }

  it("types it at the terminal's prompt with a button, and says Enter is what sends it", async () => {
    const retake = retakeOf();
    await show(retake);
    fireEvent.click(screen.getByRole("button", { name: "Retomar «Usar puntaje ponderado» en Claude" }));
    expect(retake.send).toHaveBeenCalledWith(expect.objectContaining({ id: "entity:d1" }));
    expect(screen.getByRole("status").textContent).toContain("Pulsa Enter");
    vi.useRealTimers();
  });

  it("says so when the terminal is not connected, and types nothing", async () => {
    await show(retakeOf(false));
    fireEvent.click(screen.getByRole("button", { name: "Retomar «Usar puntaje ponderado» en Claude" }));
    expect(screen.getByRole("alert").textContent).toContain("no está conectada");
    vi.useRealTimers();
  });

  it("works with R on the focused row, but not when the key is held down", async () => {
    const retake = retakeOf();
    await show(retake);
    const row = screen.getByRole("button", { name: /^Usar puntaje ponderado/ });
    fireEvent.keyDown(row, { key: "r" });
    fireEvent.keyDown(row, { key: "r", repeat: true });
    fireEvent.keyDown(row, { key: "r", repeat: true });
    expect(retake.send).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("has no button without a terminal to type in", async () => {
    await show(undefined);
    expect(screen.queryByRole("button", { name: /en Claude/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }), { key: "r" });
    expect(screen.queryByRole("status")).toBeNull();
    vi.useRealTimers();
  });

  it("starts a drag on a press, and dropping on the terminal does the same as the button", async () => {
    const retake = retakeOf();
    await show(retake);
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }), { button: 0 });
    expect(retake.beginDrag).toHaveBeenCalledTimes(1);
    const [dragged, , onDrop] = retake.beginDrag.mock.calls[0];
    expect(dragged.id).toBe("entity:d1");
    onDrop();
    expect(retake.send).toHaveBeenCalledWith(expect.objectContaining({ id: "entity:d1" }));
    vi.useRealTimers();
  });

  async function openModal(retake: ReturnType<typeof retakeOf> | undefined) {
    render(<Cards entityId="entity:a" retake={retake as Retake | undefined} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }));
    await flush();
  }

  it("from the modal: types it and closes, so the terminal is in view", async () => {
    const retake = retakeOf();
    await openModal(retake);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "r", repeat: true });
    expect(retake.send).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "r" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(retake.send).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("Pulsa Enter");
    vi.useRealTimers();
  });

  it("from the modal when the terminal is not connected: closes too, so the error is not hidden behind it", async () => {
    await openModal(retakeOf(false));
    fireEvent.click(screen.getByRole("button", { name: "Retomar en Claude" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("no está conectada");
    vi.useRealTimers();
  });

  it("the modal offers nothing about Claude without a terminal, and makes Atendido the main action", async () => {
    await openModal(undefined);
    expect(screen.queryByRole("button", { name: "Retomar en Claude" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "r" });
    screen.getByRole("dialog");
    expect(screen.getByRole("button", { name: /Atendido/ }).className).toContain("em-tool-main");
    vi.useRealTimers();
  });
});

describe("going back to where an item was said", () => {
  const said = { ...saved, origin: { kind: "conversation", seq: 7 } };
  beforeEach(() => {
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "r", other: said, commit: null }],
    });
    fetchDetail.mockResolvedValue(detailOf(said, 20));
  });

  async function show(onSeeOrigin: ((target: unknown) => void) | undefined) {
    render(<Cards entityId="entity:a" withProject={onSeeOrigin !== undefined} />);
    await flush();
  }

  const conversationTab = () => screen.getByRole("tab", { name: "Conversación" });

  it("offers it with a button and with V, and opens the conversation", async () => {
    await show(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Ver dónde se dijo «Usar puntaje ponderado»" }));
    await flush();
    expect(conversationTab().getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: /^Lo guardado/ }));
    expect(conversationTab().getAttribute("aria-selected")).toBe("false");
    fireEvent.keyDown(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }), { key: "v" });
    await flush();
    expect(conversationTab().getAttribute("aria-selected")).toBe("true");
    vi.useRealTimers();
  });

  it("is also in the modal, and closes it on the way", async () => {
    await show(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Ver dónde se dijo$/ }));
    await flush();
    expect(conversationTab().getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.useRealTimers();
  });

  it("is not offered for an item that does not know where it was said", async () => {
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "r", other: saved, commit: null }],
    });
    await show(vi.fn());
    expect(screen.queryByRole("button", { name: /Ver dónde se dijo/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }), { key: "v" });
    await flush();
    expect(conversationTab().getAttribute("aria-selected")).toBe("false");
    vi.useRealTimers();
  });

  it("is not offered when the panel has no reader to take the person to", async () => {
    await show(undefined);
    expect(screen.queryByRole("button", { name: /Ver dónde se dijo/ })).toBeNull();
    vi.useRealTimers();
  });
});
