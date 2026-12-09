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
  setOptions: ReturnType<typeof vi.fn>;
  fit: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}
const scenes = vi.hoisted(() => ({ list: [] as unknown[], failToStart: false }));
vi.mock("./graph/scene", () => ({
  GraphScene: class {
    setGraph = vi.fn(); setVisible = vi.fn(); setSelection = vi.fn(); setPalette = vi.fn(); setOptions = vi.fn(); fit = vi.fn(); dispose = vi.fn();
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
function show(props: Partial<React.ComponentProps<typeof RelationsGraph>> = {}) {
  return render(
    <RelationsGraph
      centerId={center.id} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop}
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
    await screen.findByRole("complementary", { name: "Elemento seleccionado" });
    expect(fetchGraph).toHaveBeenCalledWith(center.id, 2);
    expect(scene().setGraph).toHaveBeenCalledTimes(1);
    expect(scene().setGraph.mock.calls[0][0].graph.nodes).toHaveLength(5);
    expect(within(panel()).getByText("Asignación por zona")).toBeTruthy();
    expect(within(panel()).getByText("Se asigna por zona")).toBeTruthy();
    expect(scene().setSelection).toHaveBeenLastCalledWith(center.id, true);
  });

  it("lists what it is connected to, each with how the relation reads", async () => {
    show();
    await screen.findByRole("complementary");
    const chips = panel().querySelectorAll(".hw-g-chip");
    expect([...chips].map(c => c.textContent)).toEqual([
      "Reunión con operaciones· Salió de", "Migrar la cola· Lo afectan", "Ana Ruiz· Relacionado con",
    ]);
  });

  it("counts the kinds and what waits for someone, and how much has been explored", async () => {
    const { container } = show();
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    const text = scene().options.edgeText;
    expect(text({ relation: "came_from", from: "x" }, "x")).toBe("Salió de");
    expect(text({ relation: "came_from", from: "x" }, "y")).toBe("Generó");
  });
});

describe("moving through it", () => {
  it("flies to a neighbour picked in the panel and can go back", async () => {
    show();
    await screen.findByRole("complementary");
    fireEvent.click(within(panel()).getByRole("button", { name: /Reunión con operaciones/ }));
    expect(within(panel()).getByRole("heading", { name: "Reunión con operaciones" })).toBeTruthy();
    expect(scene().setSelection).toHaveBeenLastCalledWith(meeting.id, true);

    fireEvent.click(within(panel()).getByRole("button", { name: /Anterior/ }));
    expect(within(panel()).getByRole("heading", { name: "Asignación por zona" })).toBeTruthy();
    expect(scene().setSelection).toHaveBeenLastCalledWith(center.id, true);
  });

  it("selects what is clicked in the scene, and clears the selection on empty space", async () => {
    show();
    await screen.findByRole("complementary");
    act(() => scene().callbacks.onSelect(task.id));
    expect(within(panel()).getByRole("heading", { name: "Migrar la cola" })).toBeTruthy();
    act(() => scene().callbacks.onSelect(null));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(scene().setSelection).toHaveBeenLastCalledWith(null, true);
  });

  it("ignores a click on something that is not in the graph", async () => {
    show();
    await screen.findByRole("complementary");
    act(() => scene().callbacks.onSelect("entity:nowhere"));
    expect(within(panel()).getByRole("heading", { name: "Asignación por zona" })).toBeTruthy();
  });

  it("counts each place visited once", async () => {
    const { container } = show();
    await screen.findByRole("complementary");
    act(() => scene().callbacks.onSelect(task.id));
    act(() => scene().callbacks.onSelect(center.id));
    act(() => scene().callbacks.onSelect(task.id));
    expect(container.querySelector(".hw-g-count")?.textContent).toContain("Explorado 2 de 5");
  });

  it("moves between neighbours with the arrow keys and back with Escape", async () => {
    const { container } = show();
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    within(panel()).getByRole("button", { name: /Reunión con operaciones/ }).focus();
    // The far idea is connected only to the meeting: the list of buttons is replaced.
    act(() => scene().callbacks.onSelect(far.id));
    expect(document.activeElement).toBe(container.querySelector(".hw-graph-view"));
  });

  it("shows the whole graph with F, but not while typing", async () => {
    const { container } = show();
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    fireEvent.click(within(panel()).getByRole("button", { name: "Abrir" }));
    expect(onOpenEntity).toHaveBeenLastCalledWith(center);
    act(() => scene().callbacks.onOpen(task.id));
    expect(onOpenEntity).toHaveBeenLastCalledWith(task);
  });

  it("offers to make another entity the centre, and not for the centre itself", async () => {
    const onOpen = vi.fn();
    show({ onOpen });
    await screen.findByRole("complementary");
    expect(within(panel()).queryByRole("button", { name: "Centrar aquí" })).toBeNull();
    act(() => scene().callbacks.onSelect(task.id));
    fireEvent.click(within(panel()).getByRole("button", { name: "Centrar aquí" }));
    expect(onOpen).toHaveBeenCalledWith(task.id);
  });

  it("warns that an entity at the edge may have more connections than were read", async () => {
    show();
    await screen.findByRole("complementary");
    expect(screen.queryByText(/Puede haber más conexiones/)).toBeNull();
    act(() => scene().callbacks.onSelect(far.id));
    expect(screen.getByText(/Puede haber más conexiones/)).toBeTruthy();
  });
});

describe("the kinds as filters", () => {
  const legendButton = (name: RegExp) => within(screen.getByRole("group", { name: "Tipos" })).getByRole("button", { name });

  it("hides a kind from the scene and brings it back", async () => {
    show();
    await screen.findByRole("complementary");
    fireEvent.click(legendButton(/Tarea/));
    expect([...lastVisible()]).not.toContain(task.id);
    expect(legendButton(/Tarea/).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(legendButton(/Mostrar todo/));
    expect([...lastVisible()]).toContain(task.id);
  });

  it("keeps only one kind with Shift", async () => {
    show();
    await screen.findByRole("complementary");
    fireEvent.click(legendButton(/Tarea/), { shiftKey: true });
    expect([...lastVisible()].sort()).toEqual([center.id, task.id].sort());
  });

  it("keeps only what waits for someone", async () => {
    show();
    await screen.findByRole("complementary");
    fireEvent.click(legendButton(/Solo por revisar/));
    expect([...lastVisible()].sort()).toEqual([center.id, task.id].sort());
  });

  it("keeps only what is within two hops of the selected one with 'Solo 2 saltos'", async () => {
    show();
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    act(() => scene().callbacks.onSelect(task.id));
    const next = deferred<Graph>();
    fetchGraph.mockReturnValue(next.promise);
    rerender(
      <RelationsGraph centerId={task.id} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} onUnavailable={noop} />,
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
    await screen.findByRole("complementary");
    fireEvent.keyDown(container.querySelector(".hw-graph") as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(scene().fit).toHaveBeenCalledTimes(1);
  });

  it("reads the colours again when the theme changes", async () => {
    show();
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    query.matches = true;
    act(() => listeners.forEach(l => l()));
    expect(scene().setOptions).toHaveBeenLastCalledWith({ reducedMotion: true });
    spy.mockRestore();
  });

  it("goes to the timeline from the header when the centre has a date", async () => {
    const onShowInTimeline = vi.fn();
    show({ onShowInTimeline });
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    expect(screen.getByRole("status").textContent).toContain("1 conexión.");
  });
});

describe("when the graphics fail", () => {
  it("asks for the list if the browser takes the context away", async () => {
    const onUnavailable = vi.fn();
    show({ onUnavailable });
    await screen.findByRole("complementary");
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
    await screen.findByRole("complementary");
    const s = scene();
    unmount();
    expect(s.dispose).toHaveBeenCalledTimes(1);
  });
});
