import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityMap, orderedKinds } from "./ActivityMap";
import type { Summary } from "./api";
import { summary } from "./fixtures";

const weeks: Summary["weeks"] = [
  { start: "2026-11-09", commits: 2, kinds: { question: 1, decision: 2 } },
  { start: "2026-11-16", commits: 0, kinds: {} },
  { start: "2026-11-23", commits: 5, kinds: { idea: 12 } },
];

function show(since: string | null = null) {
  const onPickWeek = vi.fn();
  const view = render(<ActivityMap summary={summary({ weeks })} since={since} onPickWeek={onPickWeek} />);
  return { onPickWeek, ...view };
}

beforeEach(() => localStorage.clear());

describe("orderedKinds", () => {
  it("puts decisions first, unknown kinds by name and drops empty ones", () => {
    expect(orderedKinds({ zeta: 1, question: 1, decision: 2, alpha: 1, idea: 0 }).map(([k]) => k)).toEqual(["decision", "question", "alpha", "zeta"]);
  });
});

describe("ActivityMap", () => {
  it("tells commits and kinds of each week", () => {
    show();
    screen.getByRole("button", { name: "Semana del 9 nov: 2 commits · Decisión ×2 · Pregunta ×1" });
  });

  it("picks a week with activity and ignores an empty one", () => {
    const { onPickWeek } = show();
    fireEvent.click(screen.getByRole("button", { name: /^Semana del 16 nov/ }));
    expect(onPickWeek).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Semana del 9 nov/ }));
    expect(onPickWeek).toHaveBeenCalledWith("2026-11-09");
  });

  it("draws at most ten dots and tells the rest as a number", () => {
    const { container } = show();
    const column = container.querySelectorAll(".hw-week")[2];
    expect(column.querySelectorAll("i").length).toBe(10);
    expect(column.querySelector("b")?.textContent).toBe("+2");
  });

  it("moves between weeks with the arrows and keeps one tab stop", () => {
    show();
    const buttons = screen.getAllByRole("button").filter(b => b.classList.contains("hw-week"));
    expect(buttons.map(b => b.tabIndex)).toEqual([-1, -1, 0]);
    buttons[2].focus();
    fireEvent.keyDown(buttons[2], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1], { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
    expect(buttons.map(b => b.tabIndex)).toEqual([0, -1, -1]);
  });

  it("folds into one line with the totals and remembers it", () => {
    const { unmount } = show();
    fireEvent.click(screen.getByRole("button", { name: "Plegar" }));
    screen.getByText("7 commits · 15 guardados");
    expect(screen.queryByRole("group", { name: "Actividad por semana" })).toBeNull();
    unmount();
    show();
    screen.getByRole("button", { name: "Mostrar" });
  });

  it("draws the visit line only when it falls inside the weeks", () => {
    const inside = show("2026-11-20T12:00:00.000Z");
    expect(inside.container.querySelector(".hw-map-visit")).not.toBeNull();
    inside.unmount();
    const outside = show("2026-01-01T00:00:00.000Z");
    expect(outside.container.querySelector(".hw-map-visit")).toBeNull();
  });
});
