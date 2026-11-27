import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, setOccurredAt: vi.fn() };
});

import * as api from "./api";
import type { Person, TimelineFilters } from "./api";
import { commitItem, entity, entityItem, link, summary } from "./fixtures";
import { Timeline } from "./Timeline";
import type { HistoryData } from "./useHistory";

const setOccurredAt = vi.mocked(api.setOccurredAt);
const NO_FILTERS: TimelineFilters = { kinds: null, person: null, q: "" };
const ANA: Person = { id: "entity:ana", name: "Ana", is_self: true };
const SHA = "abc1234def5678abc1234def5678abc1234def56";

function makeData(over: Partial<HistoryData> = {}): HistoryData {
  return {
    items: [], summary: null, loading: false, loadingMore: false, hasMore: false, error: null, moreError: null,
    importing: false, importError: null, fresh: new Set(), loadMore: vi.fn(), retryMore: vi.fn(), ...over,
  };
}

function show(props: Partial<React.ComponentProps<typeof Timeline>> = {}) {
  const handlers = {
    setFilters: vi.fn(), onRevealed: vi.fn(), onSelect: vi.fn(), onOpenRelations: vi.fn(),
  };
  const all = {
    data: makeData(), people: [] as Person[], filters: NO_FILTERS, selection: null, thread: null, reveal: null,
    ...handlers, ...props,
  };
  const view = render(<Timeline {...all} />);
  return { ...view, ...handlers, props: all };
}

beforeEach(() => setOccurredAt.mockReset());

const decision = entityItem("1", "Asignación por zona", "2026-11-10T16:15:00+00:00", {}, [
  link("came_from", "outgoing", "Reunión con operaciones", "source"),
  link("decided_by", "outgoing", "Ana", "person"),
  link("affects", "outgoing", "Módulo de asignación", "component"),
]);
const dayOnly = entityItem("2", "Asignación manual", "2026-09-02T12:00:00+00:00", { occurred_day_only: true }, [
  link("replaces", "incoming", "Asignación por zona", "decision"),
]);
const commits = commitItem("2026-11-12", "Ana", [SHA, "9".repeat(40)], "2026-11-12T20:00:00+00:00", ["Módulo de asignación"]);

describe("the feed", () => {
  it("shows what happened with its time, who, what it touches and where it came from", () => {
    const { container } = show({ data: makeData({ items: [decision] }) });
    const row = container.querySelector(".hw-item")!;
    expect(row.textContent).toContain("11:15");
    expect(row.textContent).toContain("Asignación por zona");
    expect(row.textContent).toContain("Ana · Módulo de asignación");
    expect(row.textContent).toContain("Salió de: Reunión con operaciones");
  });

  it("shows no hour for a fact whose day is all that is known, and calls a replaced decision replaced", () => {
    const { container } = show({ data: makeData({ items: [dayOnly] }) });
    const row = container.querySelector(".hw-item")!;
    expect(row.querySelector(".hw-time")?.textContent).toBe("—");
    expect(row.textContent).toContain("reemplazada");
  });

  it("groups under the day, and names today", () => {
    const { container } = show({ data: makeData({ items: [decision, dayOnly] }) });
    const labels = [...container.querySelectorAll(".hw-day-label")].map(e => e.textContent);
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/10 nov/);
    expect(labels[1]).toMatch(/2 sep/);
  });

  it("shows a day's commits as one line and lists them on demand", () => {
    const { container } = show({ data: makeData({ items: [commits] }) });
    expect(container.textContent).toContain("2 commits en Módulo de asignación");
    expect(container.querySelector(".hw-commits")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver commits" }));
    expect(container.querySelectorAll(".hw-commit")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(container.querySelector(".hw-commits")).toBeNull();
  });

  it("marks what is new and announces it", () => {
    const { container } = show({ data: makeData({ items: [decision, dayOnly], fresh: new Set(["entity:1"]) }) });
    expect(container.querySelectorAll(".hw-item.fresh")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("1 novedad en la historia");
  });

  it("says what a decision suggested by Claude still needs", () => {
    show({ data: makeData({ items: [entityItem("3", "Dudosa", "2026-11-10T10:00:00+00:00", { confirmation: "suggested" })] }) });
    screen.getByText("por revisar");
  });
});

describe("the empty and failing states", () => {
  it("tells a project with nothing from filters that match nothing", () => {
    const { rerender, props } = show();
    screen.getByText(/Todavía no hay nada con fecha/);
    rerender(<Timeline {...props} filters={{ ...NO_FILTERS, kinds: ["error"] }} />);
    screen.getByText("Nada con estos filtros.");
  });

  it("says what is wrong, and that git is being read", () => {
    show({ data: makeData({ error: "server down", importing: true, importError: "no folder" }) });
    screen.getByText(/No pude leer la historia: server down/);
    screen.getByText(/Leyendo el historial de git/);
    screen.getByText(/Git: no folder/);
  });

  it("shows 'loading' while loading, not 'nothing'", () => {
    show({ data: makeData({ loading: true }) });
    screen.getByText("Cargando…");
    expect(screen.queryByText(/Todavía no hay nada/)).toBeNull();
  });
});

describe("filters", () => {
  it("expose which one is on, and change the kinds or the person when clicked", () => {
    const { setFilters, props, rerender } = show({ people: [ANA] });
    expect(screen.getByRole("button", { name: "Todo" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Decisiones" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Decisiones" }));
    expect(setFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, kinds: ["decision"] });
    fireEvent.click(screen.getByRole("button", { name: "Ana (yo)" }));
    expect(setFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, person: "entity:ana" });

    rerender(<Timeline {...props} filters={{ ...NO_FILTERS, kinds: ["decision"] }} />);
    expect(screen.getByRole("button", { name: "Decisiones" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Todo" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("clear the person with 'all people'", () => {
    const { setFilters } = show({ people: [ANA], filters: { ...NO_FILTERS, person: "entity:ana" } });
    fireEvent.click(screen.getByRole("button", { name: "Todas las personas" }));
    expect(setFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, person: null });
  });
});

describe("selecting", () => {
  it("selects an entity by its reference", () => {
    const { onSelect } = show({ data: makeData({ items: [decision] }) });
    fireEvent.click(screen.getByRole("button", { name: /Asignación por zona/ }));
    expect(onSelect).toHaveBeenCalledWith({ id: "entity:1", key: { ref: "entity:1" }, title: "Asignación por zona" });
  });

  it("selects a day's commits by their shas", () => {
    const { onSelect } = show({ data: makeData({ items: [commits] }) });
    fireEvent.click(screen.getByRole("button", { name: /2 commits/ }));
    const selection = onSelect.mock.calls[0][0];
    expect(selection.id).toBe("commits:2026-11-12:Ana");
    expect(selection.key).toEqual({ shas: [SHA, "9".repeat(40)] });
  });

  it("lights the thread and dims the rest, naming how many are connected", () => {
    const selection = { id: "entity:1", key: { ref: "entity:1" }, title: "Asignación por zona" };
    const thread = new Set(["entity:1", "entity:x", "commit:abc1234"]);
    const { container, onSelect, onOpenRelations } = show({
      data: makeData({ items: [decision, dayOnly, commits] }), selection, thread,
    });
    const dimmed = [...container.querySelectorAll(".hw-item.dim")].map(e => e.getAttribute("data-item-id"));
    expect(dimmed).toEqual(["entity:2"]); // the commit group is in the thread through abc1234
    expect(container.querySelector(".hw-item.selected")?.getAttribute("data-item-id")).toBe("entity:1");
    expect(container.querySelector(".hw-thread")?.textContent).toContain("2 conectados resaltados");

    fireEvent.click(screen.getByRole("button", { name: "Ver relaciones" }));
    expect(onOpenRelations).toHaveBeenCalledWith("entity:1");
    fireEvent.click(screen.getByRole("button", { name: "Quitar hilo" }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("offers relations only for an entity, not for a group of commits", () => {
    show({
      data: makeData({ items: [commits] }),
      selection: { id: "commits:2026-11-12:Ana", key: { shas: [SHA] }, title: "2 commits de Ana" },
      thread: new Set(),
    });
    expect(screen.queryByRole("button", { name: "Ver relaciones" })).toBeNull();
  });

  it("says it is looking while the thread is not there yet", () => {
    show({ selection: { id: "entity:1", key: { ref: "entity:1" }, title: "X" }, thread: null });
    screen.getByText(/buscando…/);
  });
});

describe("paging", () => {
  it("asks for the next page by itself when the page does not fill the feed (audit M6)", () => {
    const { data } = show({ data: makeData({ items: [decision], hasMore: true }) }).props;
    expect(data.loadMore).toHaveBeenCalled();
  });

  it("does not ask when there is nothing more, while loading, or after a failure", () => {
    for (const over of [{ hasMore: false }, { hasMore: true, loadingMore: true }, { hasMore: true, loading: true }, { hasMore: true, moreError: "boom" }]) {
      const { data } = show({ data: makeData({ items: [decision], ...over }) }).props;
      expect(data.loadMore).not.toHaveBeenCalled();
    }
  });

  it("offers to retry a failed page", () => {
    const { data } = show({ data: makeData({ items: [decision], hasMore: true, moreError: "boom" }) }).props;
    screen.getByText(/No pude cargar más: boom/);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(data.retryMore).toHaveBeenCalledOnce();
  });
});

describe("going to an item asked for from outside", () => {
  it("scrolls to it when it is there", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const { onRevealed } = show({ data: makeData({ items: [decision, dayOnly] }), reveal: "entity:2" });
    expect(scroll).toHaveBeenCalled();
    expect(onRevealed).toHaveBeenCalledOnce();
    scroll.mockRestore();
  });

  it("loads older pages when it is not there yet, and gives up when there are no more", () => {
    const missing = show({ data: makeData({ items: [decision], hasMore: true }), reveal: "entity:old" });
    expect(missing.props.data.loadMore).toHaveBeenCalled();
    expect(missing.onRevealed).not.toHaveBeenCalled();

    const gone = show({ data: makeData({ items: [decision], hasMore: false }), reveal: "entity:old" });
    expect(gone.onRevealed).toHaveBeenCalledOnce();
  });
});

describe("the undated band", () => {
  const undated = [entity("u", "Postgres para auditoría", null, { origin: { kind: "file", ref: "decisions.md" } })];
  const withUndated = () => show({ data: makeData({ summary: summary({ undated }) }) });

  it("counts them and opens on demand, with where each came from", () => {
    const { container } = withUndated();
    screen.getByText("1 sin fecha");
    expect(container.querySelector(".hw-undated-list")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /sin fecha/ }));
    expect(container.querySelector(".hw-undated-list")?.textContent).toContain("decisions.md");
  });

  it("is not there when everything has a date", () => {
    show({ data: makeData({ summary: summary() }) });
    expect(screen.queryByText(/sin fecha/)).toBeNull();
  });

  it("dates a fact with a day and, if known, a time", () => {
    setOccurredAt.mockResolvedValue(entity("u", "x", "2026-11-10T16:15:00+00:00"));
    withUndated();
    fireEvent.click(screen.getByRole("button", { name: /sin fecha/ }));
    fireEvent.click(screen.getByRole("button", { name: "Poner fecha" }));

    const save = screen.getByRole("button", { name: "Guardar" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // no day yet
    fireEvent.change(screen.getByLabelText("Día"), { target: { value: "2026-11-10" } });
    fireEvent.change(screen.getByLabelText("Hora (opcional)"), { target: { value: "11:15" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(setOccurredAt).toHaveBeenCalledWith("entity:u", "2026-11-10", "11:15");
  });

  it("sends only the day when no time is given, and shows why it failed", async () => {
    setOccurredAt.mockRejectedValueOnce(new Error("not a date"));
    withUndated();
    fireEvent.click(screen.getByRole("button", { name: /sin fecha/ }));
    fireEvent.click(screen.getByRole("button", { name: "Poner fecha" }));
    fireEvent.change(screen.getByLabelText("Día"), { target: { value: "2026-11-10" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(setOccurredAt).toHaveBeenCalledWith("entity:u", "2026-11-10", null);
    await screen.findByText("not a date");
  });

  it("can be cancelled", () => {
    withUndated();
    fireEvent.click(screen.getByRole("button", { name: /sin fecha/ }));
    fireEvent.click(screen.getByRole("button", { name: "Poner fecha" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    screen.getByRole("button", { name: "Poner fecha" });
    expect(setOccurredAt).not.toHaveBeenCalled();
  });
});

describe("the activity strip", () => {
  const withStrip = summary({
    weeks: [{ start: "2026-11-09", commits: 2 }, { start: "2026-11-16", commits: 6 }, { start: "2026-11-23", commits: 0 }],
    milestones: [{ id: "entity:1", kind: "decision", subtype: null, title: "Asignación por zona", occurred_at: "2026-11-18T12:00:00+00:00", occurred_day_only: false }],
  });

  it("describes the bars to a screen reader and selects a milestone when it is clicked", () => {
    const { onSelect } = show({ data: makeData({ summary: withStrip }) });
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Commits por semana, las últimas 3 semanas: 2, 6, 0");
    fireEvent.click(screen.getByRole("button", { name: "Decisión: Asignación por zona" }));
    expect(onSelect).toHaveBeenCalledWith({ id: "entity:1", key: { ref: "entity:1" }, title: "Asignación por zona" });
  });

  it("dims a milestone outside the thread", () => {
    show({ data: makeData({ summary: withStrip }), thread: new Set(["entity:other"]) });
    const marker = screen.getByRole("button", { name: "Decisión: Asignación por zona" });
    expect(marker.style.opacity).toBe("0.2");
  });
});
