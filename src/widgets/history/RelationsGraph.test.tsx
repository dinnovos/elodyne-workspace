import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Stands in for the WebGL scene (jsdom cannot draw): remembers what it was told. */
interface FakeScene {
  callbacks: { onSelect: (id: string | null) => void; onOpen: (id: string) => void; onContextLost: () => void };
  options: { edgeText: (edge: { relation: string; from: string }, selected: string) => string };
  setGraph: ReturnType<typeof vi.fn>;
  setVisible: ReturnType<typeof vi.fn>;
  setSelection: ReturnType<typeof vi.fn>;
  setPalette: ReturnType<typeof vi.fn>;
  flat?: boolean;
  setOptions: ReturnType<typeof vi.fn>;
  fit: ReturnType<typeof vi.fn>;
  pulse: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}
const scenes = vi.hoisted(() => ({ list: [] as unknown[], failToStart: false }));
vi.mock("./graph/scene", () => ({
  GraphScene: class {
    setGraph = vi.fn(); setVisible = vi.fn(); setSelection = vi.fn(); setPalette = vi.fn(); setOptions = vi.fn(); fit = vi.fn(); pulse = vi.fn(); dispose = vi.fn();
    constructor(_host: HTMLElement, public callbacks: unknown, public options: unknown) {
      if (scenes.failToStart) throw new Error("no graphics");
      scenes.list.push(this);
    }
  },
}));
vi.mock("./graph/scene2d", () => ({
  GraphScene2D: class {
    flat = true;
    setGraph = vi.fn(); setVisible = vi.fn(); setSelection = vi.fn(); setOptions = vi.fn(); fit = vi.fn(); pulse = vi.fn(); dispose = vi.fn();
    constructor(_host: HTMLElement, public callbacks: unknown, public options: unknown) {
      if (scenes.failToStart) throw new Error("no graphics");
      scenes.list.push(this);
    }
  },
}));
const resume = vi.hoisted(() => vi.fn());
vi.mock("../conversations/useResume", () => ({ useResume: () => resume }));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchGraph: vi.fn(), fetchDetail: vi.fn() };
});

import * as api from "./api";
import type { Graph } from "./api";
import { deferred, detail, entity, graphOf } from "./fixtures";
import { RelationsGraph } from "./RelationsGraph";
import { advance, emitChange, flush } from "./testing";
import { ANNOUNCE_MS, REREAD_GAP_MS } from "./useAnnouncement";
import { TOUR_STEP_MS } from "./useGraphTour";

const fetchGraph = vi.mocked(api.fetchGraph);
const fetchDetail = vi.mocked(api.fetchDetail);

const center = entity("c", "Asignación por zona", "2026-11-10T16:15:00+00:00", { summary: "Se asigna por zona" });
const meeting = entity("m", "Reunión con operaciones", null, { kind: "source", subtype: "meeting" });
const task = entity("t", "Migrar la cola", null, { kind: "task" });
const ana = entity("p", "Ana Ruiz", null, { kind: "person" });
const far = entity("f", "Lejos de aquí", null, { kind: "idea" });

function graph(over: Partial<Graph> = {}): Graph {
  const g = graphOf([center, meeting, task, ana, far], [["c", "m"], ["t", "c"], ["c", "p"], ["m", "f"]], over);
  g.edges[0].relation = "came_from";
  g.edges[1].relation = "affects";
  return g;
}

const noop = () => {};
const drawing = { mode: "3d" as const, canUse3d: true, onModeChange: noop };
function show(props: Partial<React.ComponentProps<typeof RelationsGraph>> = {}) {
  return render(
    <RelationsGraph
      centerId={center.id} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop} {...drawing}
      {...props}
    />,
  );
}
const scene = () => scenes.list[scenes.list.length - 1] as FakeScene;
/** What the scene was last told is on screen. */
const lastVisible = (): Set<string> => {
  const calls = scene().setVisible.mock.calls;
  return calls[calls.length - 1][0] as Set<string>;
};
/** The panel is there and what React does after drawing it (telling the scene) has been done: the DOM shows up a moment before. */
const ready = async () => {
  await screen.findByRole("complementary");
  await act(async () => {});
};
const panel = () => screen.getByRole("complementary", { name: "Elemento seleccionado" });

beforeEach(() => {
  scenes.list = [];
  scenes.failToStart = false;
  resume.mockReset();
  fetchGraph.mockReset();
  fetchDetail.mockReset();
  fetchGraph.mockResolvedValue(graph());
  fetchDetail.mockResolvedValue(detail());
});
afterEach(() => vi.useRealTimers());

describe("the graph of an entity", () => {
  it("reads its neighbourhood, hands it to the scene and shows the entity as selected", async () => {
    show();
    await ready();
    expect(fetchGraph).toHaveBeenCalledWith(center.id, 2);
    expect(scene().setGraph).toHaveBeenCalledTimes(1);
    expect(scene().setGraph.mock.calls[0][0].graph.nodes).toHaveLength(5);
    expect(within(panel()).getByText("Asignación por zona")).toBeTruthy();
    expect(within(panel()).getByText("Se asigna por zona")).toBeTruthy();
    expect(scene().setSelection).toHaveBeenLastCalledWith(center.id, true);
  });

  it("lists what it is connected to, each with how the relation reads", async () => {
    show();
    await ready();
    const chips = panel().querySelectorAll(".hw-g-chip");
    expect([...chips].map(c => c.textContent)).toEqual([
      "Reunión con operaciones· Salió de", "Migrar la cola· Lo afectan", "Ana Ruiz· Relacionado con",
    ]);
  });

  it("counts the kinds and what waits for someone, and how much has been explored", async () => {
    const { container } = show();
    await ready();
    const legend = screen.getByRole("group", { name: "Tipos" });
    expect(within(legend).getByRole("button", { name: /Decisión/ }).textContent).toContain("1");
    expect(within(legend).getByRole("button", { name: /Solo por revisar/ }).textContent).toContain("1");
    expect(container.querySelector(".hw-g-count")?.textContent).toBe("Explorado 1 de 5 · por revisar 1");
  });

  it("says it is loading until the first answer, and what went wrong if it fails", async () => {
    fetchGraph.mockRejectedValue(new Error("boom"));
    show();
    expect(screen.getByText("Cargando…")).toBeTruthy();
    expect(await screen.findByText(/No pude leer sus relaciones: boom/)).toBeTruthy();
  });

  it("warns when there were more connections than are shown", async () => {
    fetchGraph.mockResolvedValue(graph({ truncated: true }));
    show();
    expect(await screen.findByText(/Tiene muchas conexiones: se muestran las primeras 5/)).toBeTruthy();
  });

  it("starts the scene with the relation names in Spanish", async () => {
    show();
    await ready();
    const text = scene().options.edgeText;
    expect(text({ relation: "came_from", from: "x" }, "x")).toBe("Salió de");
    expect(text({ relation: "came_from", from: "x" }, "y")).toBe("Generó");
  });
});

describe("moving through it", () => {
  it("flies to a neighbour picked in the panel and can go back", async () => {
    show();
    await ready();
    fireEvent.click(within(panel()).getByRole("button", { name: /Reunión con operaciones/ }));
    expect(within(panel()).getByRole("heading", { name: "Reunión con operaciones" })).toBeTruthy();
    expect(scene().setSelection).toHaveBeenLastCalledWith(meeting.id, true);

    fireEvent.click(within(panel()).getByRole("button", { name: /Anterior/ }));
    expect(within(panel()).getByRole("heading", { name: "Asignación por zona" })).toBeTruthy();
    expect(scene().setSelection).toHaveBeenLastCalledWith(center.id, true);
  });

  it("selects what is clicked in the scene, and clears the selection on empty space", async () => {
    show();
    await ready();
    act(() => scene().callbacks.onSelect(task.id));
    expect(within(panel()).getByRole("heading", { name: "Migrar la cola" })).toBeTruthy();
    act(() => scene().callbacks.onSelect(null));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(scene().setSelection).toHaveBeenLastCalledWith(null, true);
  });

  it("ignores a click on something that is not in the graph", async () => {
    show();
    await ready();
    act(() => scene().callbacks.onSelect("entity:nowhere"));
    expect(within(panel()).getByRole("heading", { name: "Asignación por zona" })).toBeTruthy();
  });

  it("counts each place visited once", async () => {
    const { container } = show();
    await ready();
    act(() => scene().callbacks.onSelect(task.id));
    act(() => scene().callbacks.onSelect(center.id));
    act(() => scene().callbacks.onSelect(task.id));
    expect(container.querySelector(".hw-g-count")?.textContent).toContain("Explorado 2 de 5");
  });

  it("moves between neighbours with the arrow keys and back with Escape", async () => {
    const { container } = show();
    await ready();
    const region = container.querySelector(".hw-graph") as HTMLElement;
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(within(panel()).getByRole("heading", { name: "Reunión con operaciones" })).toBeTruthy();
    fireEvent.keyDown(region, { key: "Escape" });
    expect(within(panel()).getByRole("heading", { name: "Asignación por zona" })).toBeTruthy();
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(within(panel()).getByRole("heading", { name: "Ana Ruiz" })).toBeTruthy();
  });

  it("keeps the keyboard in the graph when the button that had the focus goes away", async () => {
    const { container } = show();
    await ready();
    within(panel()).getByRole("button", { name: /Reunión con operaciones/ }).focus();
    // The far idea is connected only to the meeting: the list of buttons is replaced.
    act(() => scene().callbacks.onSelect(far.id));
    expect(document.activeElement).toBe(container.querySelector(".hw-graph-view"));
  });

  it("shows the whole graph with F, but not while typing", async () => {
    const { container } = show();
    await ready();
    const region = container.querySelector(".hw-graph") as HTMLElement;
    fireEvent.keyDown(region, { key: "f" });
    expect(scene().fit).toHaveBeenCalledTimes(1);
    const typing = document.createElement("input");
    region.appendChild(typing);
    fireEvent.keyDown(typing, { key: "f" });
    expect(scene().fit).toHaveBeenCalledTimes(1);
  });

  it("opens the selected one with Enter, but leaves Enter alone on a button", async () => {
    const onOpenEntity = vi.fn();
    const { container } = show({ onOpenEntity });
    await ready();
    const region = container.querySelector(".hw-graph") as HTMLElement;
    fireEvent.keyDown(region, { key: "Enter" });
    expect(onOpenEntity).toHaveBeenCalledWith(center);
    fireEvent.keyDown(within(panel()).getByRole("button", { name: /Reunión/ }), { key: "Enter" });
    expect(onOpenEntity).toHaveBeenCalledTimes(1);
  });
});

describe("opening and recentring", () => {
  it("opens the modal from the button and from a double click in the scene", async () => {
    const onOpenEntity = vi.fn();
    show({ onOpenEntity });
    await ready();
    fireEvent.click(within(panel()).getByRole("button", { name: "Abrir" }));
    expect(onOpenEntity).toHaveBeenLastCalledWith(center);
    act(() => scene().callbacks.onOpen(task.id));
    expect(onOpenEntity).toHaveBeenLastCalledWith(task);
  });

  it("offers to make another entity the centre, and not for the centre itself", async () => {
    const onOpen = vi.fn();
    show({ onOpen });
    await ready();
    expect(within(panel()).queryByRole("button", { name: "Centrar aquí" })).toBeNull();
    act(() => scene().callbacks.onSelect(task.id));
    fireEvent.click(within(panel()).getByRole("button", { name: "Centrar aquí" }));
    expect(onOpen).toHaveBeenCalledWith(task.id);
  });

  it("warns that an entity at the edge may have more connections than were read", async () => {
    show();
    await ready();
    expect(screen.queryByText(/Puede haber más conexiones/)).toBeNull();
    act(() => scene().callbacks.onSelect(far.id));
    expect(screen.getByText(/Puede haber más conexiones/)).toBeTruthy();
  });
});

describe("the kinds as filters", () => {
  const legendButton = (name: RegExp) => within(screen.getByRole("group", { name: "Tipos" })).getByRole("button", { name });

  it("hides a kind from the scene and brings it back", async () => {
    show();
    await ready();
    fireEvent.click(legendButton(/Tarea/));
    expect([...lastVisible()]).not.toContain(task.id);
    expect(legendButton(/Tarea/).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(legendButton(/Mostrar todo/));
    expect([...lastVisible()]).toContain(task.id);
  });

  it("keeps only one kind with Shift", async () => {
    show();
    await ready();
    fireEvent.click(legendButton(/Tarea/), { shiftKey: true });
    expect([...lastVisible()].sort()).toEqual([center.id, task.id].sort());
  });

  it("keeps only what waits for someone", async () => {
    show();
    await ready();
    fireEvent.click(legendButton(/Solo por revisar/));
    expect([...lastVisible()].sort()).toEqual([center.id, task.id].sort());
  });

  it("keeps only what is within two hops of the selected one with 'Solo 2 saltos'", async () => {
    show();
    await ready();
    act(() => scene().callbacks.onSelect(far.id));
    fireEvent.click(screen.getByRole("button", { name: "Solo 2 saltos" }));
    // From the far idea: the meeting is 1 hop, the centre 2, the task and the person 3.
    expect([...lastVisible()].sort()).toEqual([far.id, meeting.id, center.id].sort());
    expect(screen.getByRole("button", { name: "Solo 2 saltos" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Solo 2 saltos" }));
    expect(lastVisible().size).toBe(5);
  });

  it("shows again what the filters hide when the person goes there", async () => {
    show();
    await ready();
    fireEvent.click(legendButton(/Tarea/));
    act(() => scene().callbacks.onSelect(task.id));
    expect(legendButton(/Tarea/).getAttribute("aria-pressed")).toBe("true");
    expect(within(panel()).getByRole("heading", { name: "Migrar la cola" })).toBeTruthy();
  });
});

const lastGraph = () => {
  const calls = scene().setGraph.mock.calls;
  return calls[calls.length - 1][0];
};

describe("staying current", () => {
  it("leaves the scene alone when it reads the same thing again, and redraws without flying when something changed", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    const flights = () => scene().setSelection.mock.calls.filter(c => c[1] === true).length;
    const before = flights();

    fetchGraph.mockResolvedValue(graph());
    emitChange("memory");
    await advance(900);
    expect(fetchGraph).toHaveBeenCalledTimes(2);
    expect(scene().setGraph).toHaveBeenCalledTimes(1);

    const changed = graph();
    changed.nodes[1] = { ...meeting, title: "Reunión con operaciones y ventas" };
    fetchGraph.mockResolvedValue(changed);
    emitChange("memory");
    await advance(900);
    expect(scene().setGraph).toHaveBeenCalledTimes(2);
    expect(flights()).toBe(before);
  });

  it("ignores an answer that arrives after a newer one", async () => {
    vi.useFakeTimers();
    const slow = deferred<Graph>();
    show();
    await flush();
    fetchGraph.mockReturnValueOnce(slow.promise);
    emitChange("memory");
    await advance(900);
    const newer = graph();
    newer.nodes[1] = { ...meeting, title: "La más nueva" };
    fetchGraph.mockResolvedValueOnce(newer);
    emitChange("memory");
    await advance(900);
    expect(lastGraph().byId.get(meeting.id).title).toBe("La más nueva");
    await act(async () => { slow.resolve(graph()); });
    expect(lastGraph().byId.get(meeting.id).title).toBe("La más nueva");
  });

  it("starts over around a new centre, and nothing of the old graph can be picked meanwhile", async () => {
    const { rerender } = show();
    await ready();
    act(() => scene().callbacks.onSelect(task.id));
    const next = deferred<Graph>();
    fetchGraph.mockReturnValue(next.promise);
    rerender(
      <RelationsGraph centerId={task.id} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop} {...drawing} />,
    );
    // The old scene is still there, but a click on it does nothing.
    expect(screen.queryByRole("complementary")).toBeNull();
    act(() => scene().callbacks.onSelect(meeting.id));
    await act(async () => { next.resolve(graphOfCentre(task)); });
    expect(await screen.findByRole("heading", { name: "Migrar la cola" })).toBeTruthy();
    expect(fetchGraph).toHaveBeenLastCalledWith(task.id, 2);
    expect(scene().setSelection).toHaveBeenLastCalledWith(task.id, true);
  });

  it("falls back to the centre when the selected one is gone after a refresh", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    act(() => scene().callbacks.onSelect(far.id));
    const smaller = graphOf([center, meeting, task, ana], [["c", "m"], ["t", "c"], ["c", "p"]]);
    fetchGraph.mockResolvedValue(smaller);
    emitChange("memory");
    await advance(900);
    expect(within(panel()).getByRole("heading", { name: "Asignación por zona" })).toBeTruthy();
  });
});

function graphOfCentre(e: typeof task): Graph {
  return graphOf([e, center], [[e.id.replace("entity:", ""), "c"]]);
}

describe("the rest of the screen", () => {
  it("clears the selection and shows the whole graph with Escape when there is nowhere to go back to", async () => {
    const { container } = show();
    await ready();
    fireEvent.keyDown(container.querySelector(".hw-graph") as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(scene().fit).toHaveBeenCalledTimes(1);
  });

  it("reads the colours again when the theme changes", async () => {
    show();
    await ready();
    const before = scene().setPalette.mock.calls.length;
    const store = await import("../../hooks/themeStore");
    act(() => store.setTheme(store.getTheme() === "light" ? "dark" : "light"));
    expect(scene().setPalette.mock.calls.length).toBeGreaterThan(before);
    act(() => store.setTheme("dark"));
  });

  it("tells the scene when the person prefers reduced motion", async () => {
    const listeners: (() => void)[] = [];
    const query = { matches: false, addEventListener: (_: string, l: () => void) => listeners.push(l), removeEventListener: vi.fn() };
    const spy = vi.spyOn(window, "matchMedia").mockReturnValue(query as unknown as MediaQueryList);
    show();
    await ready();
    query.matches = true;
    act(() => listeners.forEach(l => l()));
    expect(scene().setOptions).toHaveBeenLastCalledWith({ reducedMotion: true });
    spy.mockRestore();
  });

  it("goes to the timeline from the header when the centre has a date", async () => {
    const onShowInTimeline = vi.fn();
    show({ onShowInTimeline });
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Ver su hilo en la línea de tiempo" }));
    expect(onShowInTimeline).toHaveBeenCalledWith(center);
  });

  it("offers to resume the conversation an entity came from", async () => {
    const talk = entity("s", "Charla", null, { kind: "source", subtype: "conversation", fields: { session_id: "11111111-1111-1111-1111-111111111111" } });
    fetchGraph.mockResolvedValue(graphOf([center, talk], [["c", "s"]], {}));
    const g = await fetchGraph(center.id, 2);
    g.edges[0].relation = "came_from";
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Abrir la conversación" }));
    expect(resume).toHaveBeenCalledWith("11111111-1111-1111-1111-111111111111", false);
  });

  it("says one connection in the singular", async () => {
    fetchGraph.mockResolvedValue(graphOf([center, meeting], [["c", "m"]]));
    show();
    await ready();
    expect(screen.getByText(/1 conexión\./)).toBeTruthy();
  });
});

/** The panel's heading: which node is selected. */
const selectedTitle = () => panel().querySelector(":scope > h3")?.textContent;
const searchBox = () => screen.getByRole("combobox", { name: "Buscar en el grafo" });

describe("finding a node by name", () => {
  it("opens with the slash key, lists matches as you type and flies to the one picked with Enter", async () => {
    const { container } = show();
    await ready();
    fireEvent.keyDown(container.querySelector(".hw-graph") as HTMLElement, { key: "/" });
    expect(document.activeElement).toBe(searchBox());
    fireEvent.change(searchBox(), { target: { value: "migrar" } });
    expect(within(screen.getByRole("listbox")).getAllByRole("option").map(o => o.textContent)).toEqual(["Migrar la colaTarea"]);
    fireEvent.keyDown(searchBox(), { key: "Enter" });
    expect(selectedTitle()).toBe("Migrar la cola");
    expect(scene().setSelection).toHaveBeenLastCalledWith(task.id, true);
    expect((searchBox() as HTMLInputElement).value).toBe("");
    expect(document.activeElement?.classList.contains("hw-graph-view")).toBe(true);
  });

  it("moves through the results with the arrows", async () => {
    show();
    await ready();
    fireEvent.change(searchBox(), { target: { value: "a" } });
    const options = () => screen.getAllByRole("option");
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    expect(searchBox().getAttribute("aria-activedescendant")).toBe(options()[1].id);
    fireEvent.keyDown(searchBox(), { key: "ArrowUp" });
    fireEvent.keyDown(searchBox(), { key: "ArrowUp" });
    expect(options()[options().length - 1].getAttribute("aria-selected")).toBe("true");
  });

  it("picks with the mouse", async () => {
    show();
    await ready();
    fireEvent.change(searchBox(), { target: { value: "lejos" } });
    fireEvent.mouseDown(screen.getByRole("option", { name: /Lejos de aquí/ }));
    expect(selectedTitle()).toBe("Lejos de aquí");
  });

  it("flies again to what is already selected", async () => {
    show();
    await ready();
    const before = scene().setSelection.mock.calls.length;
    fireEvent.change(searchBox(), { target: { value: "asignación" } });
    fireEvent.keyDown(searchBox(), { key: "Enter" });
    expect(scene().setSelection.mock.calls.length).toBe(before + 1);
    expect(scene().setSelection).toHaveBeenLastCalledWith(center.id, true);
  });

  it("finds what the filters hide, and shows it", async () => {
    show();
    await ready();
    fireEvent.click(within(screen.getByRole("group", { name: "Tipos" })).getByRole("button", { name: /Idea/ }));
    expect(lastVisible().has(far.id)).toBe(false);
    fireEvent.change(searchBox(), { target: { value: "lejos" } });
    fireEvent.keyDown(searchBox(), { key: "Enter" });
    expect(lastVisible().has(far.id)).toBe(true);
  });

  it("says when nothing matches, and Escape clears it without going back", async () => {
    show();
    await ready();
    fireEvent.click(within(panel()).getByRole("button", { name: /Reunión con operaciones/ }));
    fireEvent.change(searchBox(), { target: { value: "zanahoria" } });
    expect(screen.getByText("Nada con ese nombre en este grafo.")).toBeTruthy();
    fireEvent.keyDown(searchBox(), { key: "Escape" });
    expect((searchBox() as HTMLInputElement).value).toBe("");
    expect(selectedTitle()).toBe("Reunión con operaciones");
  });
});

describe("the guided tour", () => {
  const stops = () => within(screen.getByRole("group", { name: "Recorrido" })).getByText(/Recorrido/).textContent;

  it("visits the nodes from the centre outwards, by itself, and ends by itself", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    expect(stops()).toBe("Recorrido 1 de 5");
    expect(selectedTitle()).toBe("Asignación por zona");
    for (const [i, title] of ["Reunión con operaciones", "Migrar la cola", "Ana Ruiz", "Lejos de aquí"].entries()) {
      await advance(TOUR_STEP_MS + 10);
      expect(selectedTitle(), `stop ${i + 2}`).toBe(title);
    }
    expect(stops()).toBe("Recorrido 5 de 5");
    await advance(TOUR_STEP_MS + 10);
    expect(screen.queryByRole("group", { name: "Recorrido" })).toBeNull();
    expect(screen.getByRole("button", { name: "Recorrer" })).toBeTruthy();
    await advance(REREAD_GAP_MS + 10);
    expect(screen.getByText("Recorrido terminado.")).toBeTruthy();
  });

  it("flies to each stop", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    await advance(TOUR_STEP_MS + 10);
    expect(scene().setSelection).toHaveBeenLastCalledWith(meeting.id, true);
  });

  it("waits while it is paused and goes on when told", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));
    await advance(TOUR_STEP_MS * 3);
    expect(stops()).toBe("Recorrido 1 de 5");
    fireEvent.click(screen.getByRole("button", { name: "Seguir" }));
    await advance(TOUR_STEP_MS + 10);
    expect(stops()).toBe("Recorrido 2 de 5");
  });

  it("is stepped by hand with the buttons and the arrow keys, and cannot go before the first stop", async () => {
    const { container } = show();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    const bar = within(screen.getByRole("group", { name: "Recorrido" }));
    expect((bar.getByRole("button", { name: "Anterior" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(bar.getByRole("button", { name: "Siguiente" }));
    expect(selectedTitle()).toBe("Reunión con operaciones");
    fireEvent.keyDown(container.querySelector(".hw-graph") as HTMLElement, { key: "ArrowRight" });
    expect(selectedTitle()).toBe("Migrar la cola");
    fireEvent.keyDown(container.querySelector(".hw-graph") as HTMLElement, { key: "ArrowLeft" });
    expect(selectedTitle()).toBe("Reunión con operaciones");
  });

  it("stops with Escape, which does not also go back", async () => {
    const { container } = show();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Siguiente" }));
    fireEvent.keyDown(container.querySelector(".hw-graph") as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Recorrido" })).toBeNull();
    expect(selectedTitle()).toBe("Reunión con operaciones");
  });

  it("is over when the person picks something else", async () => {
    show();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    fireEvent.click(within(panel()).getByRole("button", { name: /Ana Ruiz/ }));
    expect(screen.queryByRole("group", { name: "Recorrido" })).toBeNull();
    expect(selectedTitle()).toBe("Ana Ruiz");
  });

  it("does not fill the way back with the stops", async () => {
    show();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Siguiente" }));
    fireEvent.click(screen.getByRole("button", { name: "Detener (Esc)" }));
    expect(within(panel()).getByRole("button", { name: "Quitar selección (Esc)" })).toBeTruthy();
  });

  it("keeps the keyboard in the graph: when it starts, when it is stopped and when it ends", async () => {
    show();
    await ready();
    const view = () => document.querySelector(".hw-graph-view");
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    expect(document.activeElement).toBe(view());
    const stopButton = screen.getByRole("button", { name: "Detener (Esc)" });
    stopButton.focus();
    fireEvent.click(stopButton);
    expect(document.activeElement).toBe(view());
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    for (let i = 0; i < 4; i++) fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Siguiente" }));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Terminar" }));
    expect(document.activeElement).toBe(view());
  });

  it("says so and stops when a refresh removes the node it was visiting", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Siguiente" }));
    expect(selectedTitle()).toBe("Reunión con operaciones");
    fetchGraph.mockResolvedValue(graphOf([center, task, ana, far], [["c", "p"], ["t", "c"]]));
    emitChange("memory");
    await advance(900);
    // The notice is queued once React has drawn what was read, and spoken a moment later.
    await advance(REREAD_GAP_MS + 10);
    expect(screen.queryByRole("group", { name: "Recorrido" })).toBeNull();
    expect(screen.getByText("Recorrido detenido: el elemento ya no está.")).toBeTruthy();
  });

  it("stops when the filters change, so it never visits what was just hidden", async () => {
    show();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    expect(screen.getByRole("group", { name: "Recorrido" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("group", { name: "Tipos" })).getByRole("button", { name: /Idea/ }));
    expect(screen.queryByRole("group", { name: "Recorrido" })).toBeNull();
  });

  it("tells the end again when it ends a second time within the notice", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    const finish = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
      for (let i = 0; i < 4; i++) fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Siguiente" }));
      fireEvent.click(within(screen.getByRole("group", { name: "Recorrido" })).getByRole("button", { name: "Terminar" }));
    };
    await finish();
    await advance(REREAD_GAP_MS + 10);
    expect(screen.getByText("Recorrido terminado.")).toBeTruthy();
    await finish();
    // The region empties before it says it again: that is what makes a reader read it twice.
    expect(screen.queryByText("Recorrido terminado.")).toBeNull();
    await advance(REREAD_GAP_MS + 10);
    expect(screen.getByText("Recorrido terminado.")).toBeTruthy();
  });

  it("starts paused for someone who asked for less motion", async () => {
    vi.useFakeTimers();
    const query = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const spy = vi.spyOn(window, "matchMedia").mockReturnValue(query as unknown as MediaQueryList);
    show();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    await advance(TOUR_STEP_MS * 2);
    expect(stops()).toBe("Recorrido 1 de 5");
    expect(screen.getByRole("button", { name: "Seguir" })).toBeTruthy();
    spy.mockRestore();
  });

  it("only visits what the filters leave", async () => {
    show();
    await ready();
    fireEvent.click(within(screen.getByRole("group", { name: "Tipos" })).getByRole("button", { name: /Tarea/ }));
    fireEvent.click(screen.getByRole("button", { name: "Recorrer" }));
    expect(stops()).toBe("Recorrido 1 de 4");
  });
});

describe("the dates", () => {
  const dated = () => {
    const nodes = [
      entity("c", "Centro", "2026-11-01T12:00:00+00:00"),
      entity("a", "Temprano", "2026-11-02T12:00:00+00:00", { kind: "task" }),
      entity("b", "Tardío", "2026-11-30T12:00:00+00:00", { kind: "idea" }),
      entity("p", "Ana Ruiz", null, { kind: "person" }),
    ];
    return graphOf(nodes, [["c", "a"], ["c", "b"], ["c", "p"]]);
  };
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Fechas" }));
  const slider = (name: string) => screen.getByRole("slider", { name: new RegExp(name) }) as HTMLInputElement;

  it("offers no dates when there is nothing to choose between", async () => {
    show();
    await ready();
    expect(screen.queryByRole("button", { name: "Fechas" })).toBeNull();
  });

  it("shows the span as a range and keeps only what falls inside, and what has no date", async () => {
    fetchGraph.mockResolvedValue(dated());
    show({ centerId: "entity:c" });
    await ready();
    open();
    expect(slider("Desde").value).toBe("0");
    expect(slider("Hasta").value).toBe("24");
    fireEvent.change(slider("Desde"), { target: { value: "12" } });
    expect([...lastVisible()].sort()).toEqual(["entity:b", "entity:c", "entity:p"]);
  });

  it("does not let one end pass the other", async () => {
    fetchGraph.mockResolvedValue(dated());
    show({ centerId: "entity:c" });
    await ready();
    open();
    fireEvent.change(slider("Hasta"), { target: { value: "5" } });
    fireEvent.change(slider("Desde"), { target: { value: "10" } });
    expect(slider("Hasta").value).toBe("10");
    expect(slider("Desde").value).toBe("10");
  });

  it("can be cleared, and closing it clears it", async () => {
    fetchGraph.mockResolvedValue(dated());
    show({ centerId: "entity:c" });
    await ready();
    open();
    fireEvent.change(slider("Desde"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Todo el período" }));
    expect(lastVisible().size).toBe(4);
    fireEvent.change(slider("Desde"), { target: { value: "12" } });
    expect(lastVisible().size).toBe(3);
    open();
    expect(lastVisible().size).toBe(4);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("gives each slider the date it stands on, not just a number", async () => {
    fetchGraph.mockResolvedValue(dated());
    show({ centerId: "entity:c" });
    await ready();
    open();
    expect(slider("Desde").getAttribute("aria-valuetext")).toMatch(/1 nov/);
    expect(slider("Hasta").getAttribute("aria-valuetext")).toMatch(/30 nov/);
  });

  it("forgets the range when the centre changes", async () => {
    fetchGraph.mockResolvedValue(dated());
    const { rerender } = show({ centerId: "entity:c" });
    await ready();
    open();
    fireEvent.change(slider("Desde"), { target: { value: "12" } });
    expect(lastVisible().size).toBe(3);
    const other = dated();
    other.center = "entity:a";
    fetchGraph.mockResolvedValue(other);
    rerender(<RelationsGraph centerId="entity:a" onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop} {...drawing} />);
    await ready();
    expect(lastVisible().size).toBe(4);
  });

  it("forgets the range when what arrives changes the span, because it was chosen on another scale", async () => {
    vi.useFakeTimers();
    fetchGraph.mockResolvedValue(dated());
    show({ centerId: "entity:c" });
    await flush();
    open();
    fireEvent.change(slider("Desde"), { target: { value: "12" } });
    expect(lastVisible().size).toBe(3);
    const later = dated();
    later.nodes.push(entity("z", "Más tarde", "2026-12-20T12:00:00+00:00", { kind: "idea" }));
    later.edges.push({ id: "rz", from: "entity:c", to: "entity:z", relation: "related_to", confirmation: "confirmed" });
    fetchGraph.mockResolvedValue(later);
    emitChange("memory");
    await advance(900);
    expect(lastVisible().has("entity:a")).toBe(true);
    expect(lastVisible().has("entity:z")).toBe(true);
  });

  it("counts a range as a filter: Mostrar todo clears it", async () => {
    fetchGraph.mockResolvedValue(dated());
    show({ centerId: "entity:c" });
    await ready();
    open();
    fireEvent.change(slider("Desde"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Mostrar todo" }));
    expect(lastVisible().size).toBe(4);
    expect(slider("Desde").value).toBe("0");
  });
});

describe("what arrives while it is open", () => {
  const fresh = entity("n", "Algo recién llegado", null, { kind: "idea" });
  const arrival = () => graphOf([center, meeting, task, ana, far, fresh], [["c", "m"], ["t", "c"], ["c", "p"], ["m", "f"], ["c", "n"]]);

  it("makes it ripple and tells it, once the memory changes", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    expect(scene().pulse).not.toHaveBeenCalled();
    fetchGraph.mockResolvedValue(arrival());
    emitChange("memory");
    await advance(900);
    // The notice is queued once React has drawn what was read, and spoken a moment later.
    await advance(REREAD_GAP_MS + 10);
    expect(scene().pulse).toHaveBeenCalledTimes(1);
    expect([...scene().pulse.mock.calls[0][0]]).toEqual([fresh.id]);
    expect(screen.getByText("Nuevo en el grafo: Algo recién llegado.")).toBeTruthy();
  });

  it("counts several", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    const more = arrival();
    more.nodes.push(entity("o", "Otra más", null, { kind: "idea" }));
    fetchGraph.mockResolvedValue(more);
    emitChange("memory");
    await advance(900);
    // The notice is queued once React has drawn what was read, and spoken a moment later.
    await advance(REREAD_GAP_MS + 10);
    expect(screen.getByText("2 elementos nuevos en el grafo.")).toBeTruthy();
  });

  it("stays quiet when the same thing is read again, and at the first reading", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    emitChange("memory");
    await advance(900);
    expect(scene().pulse).not.toHaveBeenCalled();
  });

  it("forgets the notice after a while", async () => {
    vi.useFakeTimers();
    show();
    await flush();
    fetchGraph.mockResolvedValue(arrival());
    emitChange("memory");
    await advance(900);
    // The notice is queued once React has drawn what was read, and spoken a moment later.
    await advance(REREAD_GAP_MS + 10);
    expect(screen.getByText(/Nuevo en el grafo/)).toBeTruthy();
    await advance(ANNOUNCE_MS + 10);
    expect(screen.queryByText(/Nuevo en el grafo/)).toBeNull();
  });
});

describe("when the graphics fail", () => {
  it("asks for the list if the browser takes the context away", async () => {
    const onUnavailable = vi.fn();
    show({ onUnavailable });
    await ready();
    act(() => scene().callbacks.onContextLost());
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it("asks for the list if the scene cannot start", () => {
    scenes.failToStart = true;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onUnavailable = vi.fn();
    show({ onUnavailable });
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("frees the scene when it leaves", async () => {
    const { unmount } = show();
    await ready();
    const s = scene();
    unmount();
    expect(s.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("flat or 3D", () => {
  const modeGroup = () => screen.getByRole("group", { name: "Vista" });

  it("draws in 3D when asked to, and says so", async () => {
    show();
    await ready();
    expect(scene().flat).toBeUndefined();
    expect(screen.getByRole("group", { name: "Escena 3D de relaciones" })).toBeTruthy();
    expect(within(modeGroup()).getByRole("button", { name: "3D" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("draws flat when asked to, without the 3D palette", async () => {
    show({ mode: "2d" });
    await ready();
    expect(scene().flat).toBe(true);
    expect(screen.getByRole("group", { name: "Escena 2D de relaciones" })).toBeTruthy();
    expect(within(modeGroup()).getByRole("button", { name: "2D" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("asks for the other view when its button is pressed, and not for the one it is in", async () => {
    const onModeChange = vi.fn();
    show({ onModeChange });
    await ready();
    fireEvent.click(within(modeGroup()).getByRole("button", { name: "2D" }));
    expect(onModeChange).toHaveBeenCalledWith("2d");
  });

  it("cannot go to 3D where it cannot be drawn", async () => {
    show({ mode: "2d", canUse3d: false });
    await ready();
    expect((within(modeGroup()).getByRole("button", { name: "3D" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("changes the scene for the other kind and tells it what the first one knew", async () => {
    const { rerender } = show();
    await ready();
    act(() => scene().callbacks.onSelect(task.id));
    const first = scene();
    rerender(
      <RelationsGraph centerId={center.id} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop} {...drawing} mode="2d" />,
    );
    await ready();
    expect(first.dispose).toHaveBeenCalled();
    const next = scene();
    expect(next).not.toBe(first);
    expect(next.flat).toBe(true);
    expect(next.setGraph).toHaveBeenCalled();
    expect(next.setVisible).toHaveBeenCalled();
    // The selection is kept, and the new scene flies to it.
    expect(next.setSelection).toHaveBeenLastCalledWith(task.id, true);
    expect(screen.getByRole("complementary").textContent).toContain(task.title);
  });

  it("does not announce everything as new when the scene changes", async () => {
    const { rerender } = show();
    await ready();
    rerender(
      <RelationsGraph centerId={center.id} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop} {...drawing} mode="2d" />,
    );
    await ready();
    expect(scene().pulse).not.toHaveBeenCalled();
  });

  it("goes to the caller when the flat graphics cannot start either", async () => {
    scenes.failToStart = true;
    const onUnavailable = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    show({ mode: "2d", onUnavailable });
    await screen.findByRole("region", { name: "Grafo de relaciones" });
    expect(onUnavailable).toHaveBeenCalled();
  });
});
