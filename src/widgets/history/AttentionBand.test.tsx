import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AttentionBand } from "./AttentionBand";
import type { AttentionCounts } from "./api";

const counts = (over: Partial<AttentionCounts> = {}): AttentionCounts => ({ new: 3, review: 2, open: 1, ...over });

function show(over: Partial<React.ComponentProps<typeof AttentionBand>> = {}) {
  const handlers = { onPick: vi.fn(), onMarkSeen: vi.fn() };
  render(<AttentionBand counts={counts()} active={null} onUndo={null} {...handlers} {...over} />);
  return handlers;
}

describe("the attention band", () => {
  it("shows nothing until the server has counted", () => {
    const { container } = render(<AttentionBand counts={null} active={null} onPick={vi.fn()} onMarkSeen={vi.fn()} onUndo={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("says what waits, with each figure in its own number", () => {
    show();
    screen.getByRole("button", { name: "3 nuevas" });
    screen.getByRole("button", { name: "2 por revisar" });
    screen.getByRole("button", { name: "1 abierta" });
  });

  it("has no figure for what is new when there is no last visit to count from", () => {
    show({ counts: counts({ new: null }) });
    expect(screen.queryByRole("button", { name: /nuevas?/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Marcar como visto" })).toBeNull();
  });

  it("filters by a figure, and a second press shows everything again", () => {
    const { onPick } = show();
    fireEvent.click(screen.getByRole("button", { name: "2 por revisar" }));
    expect(onPick).toHaveBeenLastCalledWith("review");
  });

  it("marks the one that is on, and turns it off when pressed", () => {
    const { onPick } = show({ active: "open" });
    const open = screen.getByRole("button", { name: "1 abierta" });
    expect(open.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "2 por revisar" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(open);
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it("does not offer a filter for nothing, except to turn off the one that is on", () => {
    show({ counts: counts({ review: 0, open: 0 }), active: "open" });
    expect((screen.getByRole("button", { name: "0 por revisar" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "0 abiertas" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers to mark what is new as seen only when there is something new", () => {
    const { onMarkSeen } = show();
    fireEvent.click(screen.getByRole("button", { name: "Marcar como visto" }));
    expect(onMarkSeen).toHaveBeenCalledOnce();
  });

  it("offers nothing to mark when nothing is new", () => {
    show({ counts: counts({ new: 0 }) });
    expect(screen.queryByRole("button", { name: "Marcar como visto" })).toBeNull();
  });

  it("offers to undo for as long as it is given, and says so", () => {
    const onUndo = vi.fn();
    show({ onUndo });
    expect(screen.getByRole("status").textContent).toContain("Marcado como visto");
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(onUndo).toHaveBeenCalledOnce();
  });

  it("keeps its status region even when there is nothing to undo, so a notice is read when it appears", () => {
    show();
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
