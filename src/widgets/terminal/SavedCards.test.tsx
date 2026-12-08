import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn(), fetchDetail: vi.fn(), fetchContent: vi.fn(), updateEntity: vi.fn(), deleteEntity: vi.fn() };
});

import * as api from "../history/api";
import { entity } from "../history/fixtures";
import { advance, flush } from "../history/testing";
import { SavedCards, shortWhen } from "./SavedCards";
import { UNDO_MS } from "./useItemActions";

const fetchConnections = vi.mocked(api.fetchConnections);
const fetchDetail = vi.mocked(api.fetchDetail);
const fetchContent = vi.mocked(api.fetchContent);
const updateEntity = vi.mocked(api.updateEntity);
const deleteEntity = vi.mocked(api.deleteEntity);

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
  render(<SavedCards entityId="entity:a" />);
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
    render(<SavedCards entityId="entity:a" />);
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
    render(<SavedCards entityId="entity:a" />);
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
    render(<div onKeyDown={outer}><SavedCards entityId="entity:a" /></div>);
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
    render(<SavedCards entityId="entity:a" />);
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
    render(<SavedCards entityId="entity:a" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Archivar «Usar puntaje ponderado»" }));
    await flush();
    screen.getByText(/No pude cambiar «Usar puntaje ponderado»: sin red/);
    expect(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }).closest(".sc-archived")).toBeNull();
    vi.useRealTimers();
  });

  it("deletes only once the undo time is over, and not at all when undone", async () => {
    render(<SavedCards entityId="entity:a" />);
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
    const { unmount } = render(<SavedCards entityId="entity:a" />);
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

  it("keeps archived items out of sight until asked", async () => {
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "r", other: { ...saved, status: "archived" }, commit: null }],
    });
    render(<SavedCards entityId="entity:a" />);
    await flush();
    expect(screen.queryByRole("button", { name: /^Usar puntaje ponderado/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mostrar archivados (1)" }));
    screen.getByRole("button", { name: "Desarchivar «Usar puntaje ponderado»" });
    vi.useRealTimers();
  });
});
