import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, searchEntities: vi.fn() };
});

import * as api from "../history/api";
import { entity } from "../history/fixtures";
import { advance, flush } from "../history/testing";
import { MemoryPicker } from "./MemoryPicker";

const searchEntities = vi.mocked(api.searchEntities);
const decision = entity("d1", "Usar puntaje ponderado", null, { kind: "decision" });
const person = entity("p1", "Ana Ruiz", null, { kind: "person" });

beforeEach(() => {
  vi.useFakeTimers();
  searchEntities.mockReset().mockResolvedValue({ items: [decision, person], truncated: false });
});

async function show(onPick = vi.fn().mockReturnValue(true), onClose = vi.fn()) {
  render(<MemoryPicker projectId="p1" onPick={onPick} onClose={onClose} />);
  await flush();
  return { onPick, onClose, box: screen.getByRole("combobox") };
}

describe("searching the memory from the terminal", () => {
  it("lists what the project has when nothing is typed, and searches by what is typed", async () => {
    const { box } = await show();
    expect(searchEntities).toHaveBeenCalledWith("p1", "", null);
    screen.getByRole("option", { name: /Usar puntaje ponderado/ });
    fireEvent.change(box, { target: { value: "Ana" } });
    await advance(400);
    expect(searchEntities).toHaveBeenLastCalledWith("p1", "Ana", null);
    vi.useRealTimers();
  });

  it("picks with Enter the one the arrows chose, and closes once it is typed", async () => {
    const { box, onPick, onClose } = await show();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(person);
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("picks with a click", async () => {
    const { onPick } = await show();
    fireEvent.click(screen.getByRole("option", { name: /Usar puntaje ponderado/ }));
    expect(onPick).toHaveBeenCalledWith(decision);
    vi.useRealTimers();
  });

  it("stays open and says so when the terminal is not connected", async () => {
    const { box, onClose } = await show(vi.fn().mockReturnValue(false));
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
    screen.getByText(/La terminal no está conectada/);
    vi.useRealTimers();
  });

  it("shows only the first few results: it is a way to point at something, not to browse", async () => {
    searchEntities.mockResolvedValue({ items: Array.from({ length: 12 }, (_, i) => entity(`x${i}`, `Cosa ${i}`, null)), truncated: true });
    await show();
    expect(screen.getAllByRole("option")).toHaveLength(8);
    vi.useRealTimers();
  });

  it("closes with Esc and says when nothing matches", async () => {
    searchEntities.mockResolvedValue({ items: [], truncated: false });
    const { box, onClose } = await show();
    screen.getByText("Todavía no hay nada guardado en este proyecto.");
    fireEvent.change(box, { target: { value: "zzz" } });
    await advance(400);
    screen.getByText("No encontré nada con eso.");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
