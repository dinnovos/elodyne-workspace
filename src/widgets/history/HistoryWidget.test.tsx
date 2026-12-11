// The whole widget: the timeline, the thread, the relations and the way between them, with the
// network as a mock and the clock under the test's control.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({ id: "p1" as string | null }));
vi.mock("../../canvas/layout/store", () => ({
  useDesktopProjectId: () => project.id,
  useDesktopStore: (select: (s: { addWidget: () => void; widgets: never[]; canvases: never[] }) => unknown) =>
    select({ addWidget: () => {}, widgets: [], canvases: [] }),
}));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return {
    ...real,
    fetchTimeline: vi.fn(), fetchSummary: vi.fn(), fetchThread: vi.fn(), fetchGraph: vi.fn(), fetchPeople: vi.fn(),
    fetchDetail: vi.fn(), searchEntities: vi.fn(),
  };
});

import * as api from "./api";
import type { Entity, Graph } from "./api";
import { detail, entity, entityItem, page, summary } from "./fixtures";
import { HistoryWidget } from "./HistoryWidget";
import { advance, emitChange, flush } from "./testing";

const fetchTimeline = vi.mocked(api.fetchTimeline);
const fetchSummary = vi.mocked(api.fetchSummary);
const fetchThread = vi.mocked(api.fetchThread);
const fetchGraph = vi.mocked(api.fetchGraph);
const fetchPeople = vi.mocked(api.fetchPeople);
const fetchDetail = vi.mocked(api.fetchDetail);
const searchEntities = vi.mocked(api.searchEntities);

const A = entityItem("a", "Asignación por zona", "2026-11-10T16:15:00+00:00");
const B = entityItem("b", "Reunión con operaciones", "2026-11-10T15:00:00+00:00", { kind: "source", subtype: "meeting" });
const C = entityItem("c", "Asignación manual", "2026-09-02T12:00:00+00:00", { occurred_day_only: true });

/** What the server answers for an entity: itself in the middle and, if given, what it is connected with. */
const graphAround = (center: Entity, others: Entity[] = []): Graph => ({
  center: center.id, nodes: [center, ...others], truncated: false, depth: 2,
  edges: others.map((o, i) => ({ id: `r${i}`, from: center.id, to: o.id, relation: "came_from", confirmation: "confirmed" })),
});
/** Any entity asked for answers as itself, with a title of its own. */
const answerAs = (title: string, over: Partial<Entity> = {}) =>
  async (id: string): Promise<Graph> => graphAround({ ...entity("x", title, "2026-11-10T16:15:00+00:00", over), id });

const mount = () => render(<HistoryWidget id="w1" config={{}} />);
const banner = () => document.querySelector(".hw-thread")?.textContent ?? "";
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await flush();
};
/** Opens an item's detail and lights its thread from there: the way a thread is asked for now. */
const pick = async (name: string | RegExp) => {
  await click(name);
  await click("Resaltar hilo");
};

// The graph is loaded on demand; having it loaded already keeps the fake clock enough to show it.
beforeAll(async () => { await import("./RelationsGraph"); }, 60_000);

beforeEach(() => {
  vi.useFakeTimers();
  project.id = "p1";
  for (const f of [fetchTimeline, fetchSummary, fetchThread, fetchGraph, fetchPeople, fetchDetail, searchEntities]) f.mockReset();
  searchEntities.mockResolvedValue({ items: [entity("ana", "Ana Ruiz", null, { kind: "person" })], truncated: false });
  fetchDetail.mockResolvedValue(detail());
  fetchTimeline.mockResolvedValue(page([A, B, C]));
  fetchSummary.mockResolvedValue(summary());
  fetchPeople.mockResolvedValue([]);
  fetchThread.mockResolvedValue({ refs: ["entity:b"] });
  fetchGraph.mockImplementation(answerAs("Asignación por zona"));
});

afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

describe("opening", () => {
  it("asks for a project when the desktop has none", async () => {
    project.id = null;
    mount();
    await flush();
    screen.getByText(/La historia es de un proyecto/);
    expect(fetchTimeline).not.toHaveBeenCalled();
  });

  it("opens on the timeline, with the project's history", async () => {
    mount();
    await flush();
    expect(fetchTimeline).toHaveBeenCalledWith("p1", { kinds: null, person: null, q: "" });
    screen.getByText("Asignación por zona");
    expect(screen.getByRole("button", { name: "Línea de tiempo" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Relaciones" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("offers to search for what to look at when nothing is selected, instead of an empty screen", async () => {
    mount();
    await flush();
    await click("Relaciones");
    screen.getByPlaceholderText("Buscar una persona, un componente, una lección…");
    expect(searchEntities).toHaveBeenCalledWith("p1", "", null);
    screen.getByRole("button", { name: /Ana Ruiz/ });
    expect(fetchGraph).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText("Buscar decisiones, reuniones, commits…")).toBeNull(); // that box is the timeline's
  });
});

describe("the thread", () => {
  it("lights what is connected to the selection and dims the rest", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    expect(fetchThread).toHaveBeenCalledWith({ ref: "entity:a" });
    expect(banner()).toContain("Hilo de Asignación por zona · 1 conectados resaltados");
    const dimmed = [...document.querySelectorAll(".hw-item.dim")].map(e => e.getAttribute("data-item-id"));
    expect(dimmed).toEqual(["entity:c"]);
  });

  it("is dropped with 'quitar hilo'", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Quitar hilo");
    expect(document.querySelector(".hw-thread")).toBeNull();
    expect(document.querySelectorAll(".hw-item.dim")).toHaveLength(0);
  });

  it("picks up what Claude linked since, after the changes pause", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    fetchThread.mockResolvedValueOnce({ refs: ["entity:b", "entity:c"] });
    emitChange("memory");
    await advance(1_000);
    expect(banner()).toContain("2 conectados resaltados");
  });

  it("keeps what was lit when the second read fails, instead of dimming everything (audit B12)", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    expect(banner()).toContain("1 conectados");
    fetchThread.mockRejectedValueOnce(new Error("busy"));
    emitChange("memory");
    await advance(1_000);
    expect(banner()).toContain("1 conectados resaltados");
    expect(document.querySelectorAll(".hw-item.dim")).toHaveLength(1);
  });

  it("is not asked for again and again while Claude saves a burst of things (audit perf 5)", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    expect(fetchThread).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 8; i++) {
      emitChange("memory");
      await advance(100);
    }
    await advance(1_000);
    expect(fetchThread).toHaveBeenCalledTimes(2);
  });
});

describe("relations", () => {
  it("open for the selection and come back to the same selection", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    expect(fetchGraph).toHaveBeenCalledWith("entity:a", expect.any(Number));
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Asignación por zona");
    expect(screen.getByRole("button", { name: "Relaciones" }).getAttribute("aria-pressed")).toBe("true");

    await click("← Atrás");
    expect(screen.getByRole("button", { name: "Línea de tiempo" }).getAttribute("aria-pressed")).toBe("true");
    expect(banner()).toContain("Hilo de Asignación por zona");
  });

  it("open straight from the tab when something is selected", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Relaciones");
    expect(fetchGraph).toHaveBeenCalledWith("entity:a", expect.any(Number));
  });

  it("do not restart the trail when the tab is clicked again (audit B11)", async () => {
    const other = entity("b", "Reunión con operaciones", "2026-11-10T15:00:00+00:00");
    const first = entity("a", "Asignación por zona", "2026-11-10T16:15:00+00:00");
    fetchGraph.mockImplementation(async id => (id === "entity:b" ? graphAround(other) : graphAround(first, [other])));
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    fireEvent.click(screen.getByRole("button", { name: /Reunión con operaciones/ }));
    await click("Centrar aquí");
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Reunión con operaciones");

    await click("Relaciones");
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Reunión con operaciones");
    await click("← Atrás");
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Asignación por zona");
  });

  it("take the user to the item in the timeline, selected and in view (audit M10)", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    scroll.mockClear();
    await click("Ver su hilo en la línea de tiempo");
    expect(screen.getByRole("button", { name: "Línea de tiempo" }).getAttribute("aria-pressed")).toBe("true");
    expect(banner()).toContain("Hilo de Asignación por zona");
    expect(scroll).toHaveBeenCalled();
    expect(document.querySelector(".hw-item.selected")?.getAttribute("data-item-id")).toBe("entity:a");
    scroll.mockRestore();
  });
});

describe("what waits for someone", () => {
  const VISIT = "elodyne:history-visit:p1";
  const counted = (over = {}) => summary({ attention: { new: 2, review: 3, open: 4, ...over } });

  it("counts from the last visit, which is now the first time", async () => {
    fetchSummary.mockResolvedValue(counted());
    mount();
    await flush();
    expect(fetchSummary).toHaveBeenCalledWith("p1", localStorage.getItem(VISIT));
    expect(localStorage.getItem(VISIT)).not.toBeNull();
    screen.getByRole("button", { name: "2 nuevas" });
    screen.getByRole("button", { name: "3 por revisar" });
    screen.getByRole("button", { name: "4 abiertas" });
  });

  it("lists only what a figure counts, and everything again when it is pressed twice", async () => {
    fetchSummary.mockResolvedValue(counted());
    mount();
    await flush();
    await click("3 por revisar");
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: null, q: "", attention: "review" });
    expect(screen.getByRole("button", { name: "3 por revisar" }).getAttribute("aria-pressed")).toBe("true");
    await click("3 por revisar");
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: null, q: "", attention: null });
  });

  it("counts what is new from the last visit, and the list is asked from the same moment", async () => {
    localStorage.setItem(VISIT, "2026-11-01T08:00:00.000Z");
    fetchSummary.mockResolvedValue(counted());
    mount();
    await flush();
    await click("2 nuevas");
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: null, q: "", attention: "new", since: "2026-11-01T08:00:00.000Z" });
  });

  it("marks what is new as seen: the counts are read again from now, and it can be undone", async () => {
    localStorage.setItem(VISIT, "2026-11-01T08:00:00.000Z");
    fetchSummary.mockResolvedValue(counted());
    mount();
    await flush();
    fetchSummary.mockResolvedValue(counted({ new: 0 }));
    await click("Marcar como visto");
    expect(localStorage.getItem(VISIT)).not.toBe("2026-11-01T08:00:00.000Z");
    expect(fetchSummary).toHaveBeenLastCalledWith("p1", localStorage.getItem(VISIT));
    screen.getByRole("button", { name: "0 nuevas" });

    fetchSummary.mockResolvedValue(counted());
    await click("Deshacer");
    expect(localStorage.getItem(VISIT)).toBe("2026-11-01T08:00:00.000Z");
    expect(fetchSummary).toHaveBeenLastCalledWith("p1", "2026-11-01T08:00:00.000Z");
  });

  it("stops listing what is new once it has been marked as seen", async () => {
    localStorage.setItem(VISIT, "2026-11-01T08:00:00.000Z");
    fetchSummary.mockResolvedValue(counted());
    mount();
    await flush();
    await click("2 nuevas");
    await click("Marcar como visto");
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: null, q: "", attention: null });
  });

  it("is not there in the relations view", async () => {
    fetchSummary.mockResolvedValue(counted());
    mount();
    await flush();
    await click("Relaciones");
    expect(screen.queryByRole("group", { name: "Lo que espera atención" })).toBeNull();
  });
});

describe("search and filters", () => {
  it("searches after the typing settles, once, not on every key", async () => {
    mount();
    await flush();
    const box = screen.getByRole("searchbox");
    for (const text of ["z", "zo", "zon", "zona"]) {
      fireEvent.change(box, { target: { value: text } });
      await advance(100);
    }
    expect(fetchTimeline).toHaveBeenCalledTimes(1);
    await advance(300);
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: null, q: "zona" });
  });

  it("filter by person, with the people the server knows", async () => {
    fetchPeople.mockResolvedValue([{ id: "entity:ana", name: "Ana", is_self: true }]);
    mount();
    await flush();
    await click(/Filtrar/);
    await click("Ana (yo)");
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: "entity:ana", q: "" });
  });

  it("reload the people when they change", async () => {
    mount();
    await flush();
    expect(fetchPeople).toHaveBeenCalledTimes(1);
    expect(fetchPeople).toHaveBeenCalledWith("p1");
    fetchPeople.mockResolvedValue([{ id: "entity:luis", name: "Luis", is_self: false }]);
    emitChange("people");
    await flush();
    await click(/Filtrar/);
    screen.getByRole("button", { name: "Luis" });
  });

  it("asks for the people of the project it is in, and again when the project changes", async () => {
    fetchPeople.mockImplementation(async id => [{ id: `entity:${id}`, name: id === "p1" ? "Ana" : "Beto", is_self: false }]);
    const view = mount();
    await flush();
    await click(/Filtrar/);
    screen.getByRole("button", { name: "Ana" });
    project.id = "p2";
    view.rerender(<HistoryWidget id="w1" config={{}} />);
    await flush();
    expect(fetchPeople).toHaveBeenLastCalledWith("p2");
    expect(screen.queryByRole("button", { name: "Ana" })).toBeNull();
  });
});

describe("changing project", () => {
  it("starts clean: no selection, no thread, back on the timeline, with the new project's history", async () => {
    const view = mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    expect(document.querySelector(".hw-crumb.current")).not.toBeNull();

    project.id = "p2";
    fetchTimeline.mockResolvedValue(page([entityItem("z", "Otra cosa", "2026-11-20T10:00:00+00:00")]));
    view.rerender(<HistoryWidget id="w1" config={{}} />);
    await flush();
    expect(document.querySelector(".hw-thread")).toBeNull();
    expect(document.querySelector(".hw-crumb.current")).toBeNull();
    expect(screen.getByRole("button", { name: "Línea de tiempo" }).getAttribute("aria-pressed")).toBe("true");
    screen.getByText("Otra cosa");
    expect(screen.queryByText("Asignación por zona")).toBeNull();
  });
});

describe("live", () => {
  it("shows what Claude saved, marked new, without anyone asking", async () => {
    mount();
    await flush();
    fetchTimeline.mockResolvedValue(page([entityItem("n", "Ponderar la carga", "2026-11-27T10:00:00+00:00"), A, B, C]));
    emitChange("memory");
    await advance(1_000);
    screen.getByText("Ponderar la carga");
    expect(document.querySelector(".hw-item.fresh")?.getAttribute("data-item-id")).toBe("entity:n");
    await act(async () => { await vi.advanceTimersByTimeAsync(6_100); });
    expect(document.querySelectorAll(".hw-item.fresh")).toHaveLength(0);
  });
});

describe("from a person's detail to the timeline", () => {
  it("shows everything of that person, with no selection left over", async () => {
    const ana = "entity:ana";
    // What is selected answers for itself; its detail says it is a person.
    fetchGraph.mockImplementation(answerAs("Algo de Ana"));
    fetchDetail.mockResolvedValue(detail({
      entity: { ...detail().entity, id: ana, kind: "person", title: "Ana Ruiz" },
      person: { emails: ["ana@x.co"], aliases: [], is_self: false },
    }));
    fetchPeople.mockResolvedValue([{ id: ana, name: "Ana Ruiz", is_self: false }]);
    fetchTimeline.mockResolvedValue(page([entityItem("p", "Algo de Ana", "2026-11-10T16:15:00+00:00")]));
    mount();
    await flush();
    await pick(/Algo de Ana/);
    await click("Ver relaciones");
    await click("Ver todo lo de Ana Ruiz en la Historia");

    expect(screen.getByRole("button", { name: "Línea de tiempo" }).getAttribute("aria-pressed")).toBe("true");
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { kinds: null, person: ana, q: "" });
    expect(screen.getByLabelText("1 activo")).toBeTruthy();
    await click(/Filtrar/);
    expect(screen.getByRole("button", { name: "Ana Ruiz" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".hw-thread")).toBeNull();
  });
});

describe("finding something to open", () => {
  const placeholder = "Buscar una persona, un componente, una lección…";

  it("opens what was found with its relations and its detail", async () => {
    fetchGraph.mockImplementation(answerAs("Ana Ruiz", { kind: "person" }));
    mount();
    await flush();
    await click("Relaciones");
    await click(/Ana Ruiz/);
    expect(fetchGraph).toHaveBeenCalledWith("entity:ana", expect.any(Number));
    expect(fetchDetail).toHaveBeenCalledWith("entity:ana");
    expect(screen.queryByPlaceholderText(placeholder)).toBeNull();
  });

  it("can be searched again from what is open, and cancelled to stay where it was", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Asignación por zona");

    await click("Buscar otra cosa");
    screen.getByPlaceholderText(placeholder);
    await click("Cancelar");
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Asignación por zona");
  });

  it("leaves the thing it came from one step back, so Atrás returns to it", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    await click("Buscar otra cosa");
    await click(/Ana Ruiz/);
    expect(fetchGraph).toHaveBeenLastCalledWith("entity:ana", expect.any(Number));
    await click("← Atrás");
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Asignación por zona");
  });

  it("closes when the project changes, with nothing of the old search left", async () => {
    const view = mount();
    await flush();
    await click("Relaciones");
    screen.getByPlaceholderText(placeholder);
    project.id = "p2";
    view.rerender(<HistoryWidget id="w1" config={{}} />);
    await flush();
    expect(screen.queryByPlaceholderText(placeholder)).toBeNull();
    expect(screen.getByRole("button", { name: "Línea de tiempo" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("has nothing to cancel back to when there is nothing open, and something when there is", async () => {
    mount();
    await flush();
    await click("Relaciones");
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();

    await click(/Ana Ruiz/);
    await click("Buscar otra cosa");
    screen.getByRole("button", { name: "Cancelar" });
  });

  it("does not show a forgotten search when something is opened from the timeline afterwards", async () => {
    fetchGraph.mockImplementation(answerAs("Lo que se abre"));
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    await click("Buscar otra cosa");
    screen.getByPlaceholderText(placeholder);

    // Leaves by the tab, picks something else in the timeline and opens its relations.
    await click("Línea de tiempo");
    await pick(/Asignación manual/);
    await click("Ver relaciones");
    expect(screen.queryByPlaceholderText(placeholder)).toBeNull();
    expect(document.querySelector(".hw-crumb.current")).not.toBeNull();
  });

  it("shows what was open, not the search, when coming back to the tab", async () => {
    mount();
    await flush();
    await pick(/Asignación por zona/);
    await click("Ver relaciones");
    await click("Buscar otra cosa");
    await click("Línea de tiempo");
    // Nothing is selected any more, so coming back by the tab is not "open this one": it is just coming back.
    await click("Quitar hilo");
    await click("Relaciones");
    expect(screen.queryByPlaceholderText(placeholder)).toBeNull();
    expect(document.querySelector(".hw-crumb.current")?.textContent).toBe("Asignación por zona");
  });
});
