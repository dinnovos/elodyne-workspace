import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn(), fetchDetail: vi.fn(), fetchContent: vi.fn(), updateEntity: vi.fn() };
});

import * as api from "../history/api";
import { entity } from "../history/fixtures";
import { flush } from "../history/testing";
import { SavedCards } from "./SavedCards";

const fetchConnections = vi.mocked(api.fetchConnections);
const fetchDetail = vi.mocked(api.fetchDetail);
const fetchContent = vi.mocked(api.fetchContent);
const updateEntity = vi.mocked(api.updateEntity);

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
});

async function openCard() {
  render(<SavedCards entityId="entity:a" />);
  await flush();
  const card = screen.getByRole("button", { name: /Usar puntaje ponderado/ });
  card.focus();
  fireEvent.click(card);
  await flush();
  return card;
}

describe("the saved items as cards", () => {
  it("shows a card with its title, summary and date, and opens the whole item in a modal", async () => {
    render(<SavedCards entityId="entity:a" />);
    await flush();
    const card = screen.getByRole("button", { name: /Usar puntaje ponderado/ });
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
    fireEvent.click(screen.getByRole("button", { name: /Usar puntaje ponderado/ }));
    await flush();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "a" });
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

  it("sends only what was changed when editing, and Esc leaves editing before closing", async () => {
    await openCard();
    fireEvent.click(screen.getByRole("button", { name: /Editar/ }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    screen.getByRole("dialog");
    expect(screen.queryByLabelText("Título")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Editar/ }));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Puntaje con pesos" } });
    fireEvent.change(screen.getByLabelText(/Texto completo/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await flush();
    expect(updateEntity).toHaveBeenCalledTimes(1);
    expect(updateEntity).toHaveBeenCalledWith("entity:d1", { title: "Puntaje con pesos", content: null });
    expect(screen.queryByLabelText("Título")).toBeNull();
    // The focus is still inside, so Esc closes it.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.useRealTimers();
  });

  it("does not save an empty title and shows what the server refuses", async () => {
    await openCard();
    fireEvent.click(screen.getByRole("button", { name: /Editar/ }));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    expect(updateEntity).not.toHaveBeenCalled();
    screen.getByText("El título no puede quedar vacío.");

    updateEntity.mockRejectedValueOnce(new Error("title is too long"));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Otro" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await flush();
    screen.getByText("title is too long");
    screen.getByLabelText("Título");
    vi.useRealTimers();
  });
});
