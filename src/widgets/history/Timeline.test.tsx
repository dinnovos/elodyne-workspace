import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, setOccurredAt: vi.fn() };
});

import * as api from "./api";
import type { TimelineFilters } from "./api";
import { commitItem, entity, entityItem, link, summary } from "./fixtures";
import { Timeline } from "./Timeline";
import type { HistoryData } from "./useHistory";

const setOccurredAt = vi.mocked(api.setOccurredAt);
const NO_FILTERS: TimelineFilters = { kinds: null, person: null, q: "" };
const SHA = "abc1234def5678abc1234def5678abc1234def56";

function makeData(over: Partial<HistoryData> = {}): HistoryData {
  return {
    items: [], summary: null, loading: false, loadingMore: false, hasMore: false, error: null, moreError: null,
    importing: false, importError: null, fresh: new Set(), loadMore: vi.fn(), retryMore: vi.fn(), ...over,
  };
}

function show(props: Partial<React.ComponentProps<typeof Timeline>> = {}) {
  const handlers = {
    onRevealed: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), onOpenRelations: vi.fn(),
  };
  const all = {
    data: makeData(), filters: NO_FILTERS, selection: null, openedId: null, thread: null, reveal: null,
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
    expect(row.querySelector(".hw-time")).toBeNull();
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

  it("shows what is open and what is done as a word with a shape, not only a color", () => {
    const { container } = show({ data: makeData({ items: [
      entityItem("4", "Pendiente", "2026-11-10T10:00:00+00:00", { kind: "task" }),
      entityItem("5", "Hecha", "2026-11-10T11:00:00+00:00", { kind: "task", status: "done" }),
    ] }) });
    expect(container.querySelector(".hw-state--open")?.textContent).toBe("abierta");
    expect(container.querySelector(".hw-state--open svg")).not.toBeNull();
    expect(container.querySelector(".hw-state--done svg")).not.toBeNull();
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

describe("selecting", () => {
  it("opens an entity's detail instead of lighting a thread", () => {
    const { onSelect, onOpen } = show({ data: makeData({ items: [decision] }) });
    fireEvent.click(screen.getByRole("button", { name: /Asignación por zona/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].id).toBe("entity:1");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("marks the row whose detail is open, hides what was deleted and shows the status just chosen", () => {
    const { container } = show({
      data: makeData({ items: [decision, dayOnly] }),
      openedId: "entity:1",
      isHidden: id => id === "entity:2",
      statusOf: () => "done",
    });
    expect(container.querySelectorAll(".hw-item")).toHaveLength(1);
    expect(container.querySelector(".hw-item.selected")).not.toBeNull();
    expect(container.querySelector(".hw-state--done")?.textContent).toBe("atendido");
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

describe("the activity map", () => {
  const withMap = summary({
    weeks: [
      { start: "2026-11-09", commits: 2, kinds: {} },
      { start: "2026-11-16", commits: 6, kinds: { decision: 1 } },
      { start: "2026-11-23", commits: 0, kinds: {} },
    ],
  });
  const inWeek = entityItem("w", "Asignación por zona", "2026-11-18T12:00:00+00:00");
  const scrolled: string[] = [];

  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this.getAttribute("data-item-id") ?? ""); };
  });

  it("tells each week to a screen reader", () => {
    show({ data: makeData({ summary: withMap, items: [inWeek] }) });
    screen.getByRole("button", { name: "Semana del 16 nov: 6 commits · Decisión ×1" });
  });

  it("takes the list to the first thing of the picked week", () => {
    show({ data: makeData({ summary: withMap, items: [inWeek] }) });
    fireEvent.click(screen.getByRole("button", { name: /^Semana del 16 nov/ }));
    expect(scrolled).toEqual(["entity:w"]);
  });

  it("does nothing for a week without activity", () => {
    show({ data: makeData({ summary: withMap, items: [inWeek] }) });
    fireEvent.click(screen.getByRole("button", { name: /^Semana del 23 nov/ }));
    expect(scrolled).toEqual([]);
  });
});

describe("since the last visit", () => {
  const SINCE = "2026-10-01T00:00:00.000Z";
  const recent = entityItem("n", "Guardada ayer", "2026-11-10T16:15:00+00:00", { created_at: "2026-11-11T09:00:00+00:00" });
  const older = entityItem("o", "De hace tiempo", "2026-09-02T12:00:00+00:00", { created_at: "2026-09-03T09:00:00+00:00" });

  it("draws a line where the visit falls, between what is newer and what is older", () => {
    const { container } = show({ since: SINCE, data: makeData({ items: [recent, older] }) });
    const line = screen.getByRole("separator");
    expect(line.getAttribute("aria-label")).toMatch(/^Antes de tu última visita · /);
    const rows = [...container.querySelectorAll(".hw-item, .hw-visit")].map(e => (e.classList.contains("hw-visit") ? "line" : e.getAttribute("data-item-id")));
    expect(rows).toEqual(["entity:n", "line", "entity:o"]);
  });

  it("draws no line when nothing is newer than the visit, or when nothing is older", () => {
    show({ since: "2026-12-01T00:00:00.000Z", data: makeData({ items: [recent, older] }) });
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("draws no line without a visit, or with everything shown newer than it", () => {
    const first = show({ since: null, data: makeData({ items: [recent, older] }) });
    expect(screen.queryByRole("separator")).toBeNull();
    first.unmount();
    show({ since: "2026-01-01T00:00:00.000Z", data: makeData({ items: [recent, older] }) });
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("puts a dot, and a word for a screen reader, only on what was saved after the visit", () => {
    const { container } = show({ since: SINCE, data: makeData({ items: [recent, older] }) });
    const rows = [...container.querySelectorAll(".hw-item")];
    expect(rows[0].querySelector(".hw-new-dot")).not.toBeNull();
    expect(rows[0].textContent).toContain("(nueva)");
    expect(rows[1].querySelector(".hw-new-dot")).toBeNull();
  });

  it("puts no dot on commits", () => {
    const { container } = show({ since: "2000-01-01T00:00:00.000Z", data: makeData({ items: [commits] }) });
    expect(container.querySelector(".hw-new-dot")).toBeNull();
  });

  describe("the dot goes out once the row has been in view", () => {
    let intersect: (visible: boolean) => void;
    let options: IntersectionObserverInit | undefined;
    beforeEach(() => {
      vi.useFakeTimers();
      vi.stubGlobal("IntersectionObserver", class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void, init?: IntersectionObserverInit) {
          intersect = v => cb([{ isIntersecting: v }]);
          options = init;
        }
        observe() {}
        disconnect() {}
      });
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

    it("after two seconds in view, not before", () => {
      const { container } = show({ since: SINCE, data: makeData({ items: [recent] }) });
      act(() => intersect(true));
      act(() => { vi.advanceTimersByTime(1_900); });
      expect(container.querySelector(".hw-new-dot")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(200); });
      expect(container.querySelector(".hw-new-dot")).toBeNull();
      expect(container.textContent).not.toContain("(nueva)");
    });

    it("only when most of the row is on screen, not a sliver of it", () => {
      show({ since: SINCE, data: makeData({ items: [recent] }) });
      expect(options?.threshold).toBeGreaterThanOrEqual(0.5);
    });

    it("never when it leaves the view before the time is over", () => {
      const { container } = show({ since: SINCE, data: makeData({ items: [recent] }) });
      act(() => intersect(true));
      act(() => { vi.advanceTimersByTime(1_500); });
      act(() => intersect(false));
      act(() => { vi.advanceTimersByTime(5_000); });
      expect(container.querySelector(".hw-new-dot")).not.toBeNull();
    });
  });

  it("says an attention filter is the reason when nothing is listed", () => {
    show({ filters: { ...NO_FILTERS, attention: "review" } });
    screen.getByText("Nada con estos filtros.");
  });
});
