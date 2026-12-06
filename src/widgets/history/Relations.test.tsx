import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resume = vi.hoisted(() => vi.fn());
vi.mock("../conversations/useResume", () => ({ useResume: () => resume }));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchConnections: vi.fn(), fetchDetail: vi.fn() };
});

import * as api from "./api";
import type { Connection, Connections, Entity } from "./api";
import { deferred, detail, entity } from "./fixtures";
import { Relations } from "./Relations";
import { advance, emitChange, flush } from "./testing";

const fetchConnections = vi.mocked(api.fetchConnections);
const fetchDetail = vi.mocked(api.fetchDetail);

const center = entity("c", "Asignación por zona", "2026-11-10T16:15:00+00:00", { fields: { rationale: "40 minutos de traslado" } });
const meeting = entity("m", "Reunión con operaciones", "2026-11-10T15:00:00+00:00", { kind: "source", subtype: "meeting" });
const manual = entity("o", "Asignación manual", "2026-09-02T12:00:00+00:00", { occurred_day_only: true });

function connection(relation: string, direction: "outgoing" | "incoming", other: Entity | null, over: Partial<Connection> = {}): Connection {
  return {
    relation, direction, confirmation: "confirmed", ref: other?.id ?? "entity:gone", other, commit: null, ...over,
  };
}

function connections(list: Connection[], over: Partial<Connections> = {}): Connections {
  return { entity: center, connections: list, truncated: false, ...over };
}

const noop = () => {};
function show(props: Partial<React.ComponentProps<typeof Relations>> = {}) {
  return render(
    <Relations centerId={center.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} {...props} />,
  );
}

beforeEach(() => {
  resume.mockReset();
  fetchConnections.mockReset();
  fetchDetail.mockReset();
  fetchDetail.mockResolvedValue(detail({ fields: { priority: "high" } }));
});
afterEach(() => vi.useRealTimers());

describe("the centre and its sides", () => {
  it("puts the thing in the middle with its reason, where it came from on the left and what it touches on the right", async () => {
    fetchConnections.mockResolvedValue(connections([
      connection("came_from", "outgoing", meeting),
      connection("affects", "outgoing", entity("k", "Módulo de asignación", null, { kind: "component", summary: "src/Asignacion/**" })),
      connection("replaces", "outgoing", manual),
    ]));
    const { container } = show();
    expect((await screen.findAllByText("Asignación por zona")).length).toBeGreaterThan(0);
    expect(screen.getByText("40 minutos de traslado")).toBeTruthy();
    expect(container.querySelector(".hw-col.left")?.textContent).toContain("Reunión con operaciones");
    expect(container.querySelector(".hw-col.right")?.textContent).toContain("Módulo de asignación");
    // What it replaces is shown underneath, as its history.
    expect(container.querySelector(".hw-chain")?.textContent).toContain("Reemplaza a");
    expect(container.querySelector(".hw-chain")?.textContent).toContain("Asignación manual");
  });

  it("reads a relation from the other end too", async () => {
    fetchConnections.mockResolvedValue(connections([connection("came_from", "incoming", entity("t", "Migrar la cola", null, { kind: "task" }))]));
    const { container } = show();
    await screen.findByText("Migrar la cola");
    expect(container.querySelector(".hw-col.right")?.textContent).toContain("Generó");
  });

  it("does not break on a relation it has never heard of, even one named like an object's own method", async () => {
    fetchConnections.mockResolvedValue(connections([
      connection("constructor", "outgoing", meeting),
      connection("toString", "incoming", manual),
    ]));
    const { container } = show();
    await screen.findByText("Reunión con operaciones");
    const right = container.querySelector(".hw-col.right")?.textContent ?? "";
    expect(right).toContain("constructor");
    expect(right).toContain("toString");
  });

  it("marks a link that was only suggested", async () => {
    fetchConnections.mockResolvedValue(connections([connection("affects", "outgoing", meeting, { confirmation: "suggested" })]));
    const { container } = show();
    await screen.findByText("Reunión con operaciones");
    expect(container.querySelector(".hw-node.suggested")).not.toBeNull();
  });
});

describe("commits and things that are gone", () => {
  it("shows a commit with its title and short sha, and is not a button", async () => {
    fetchConnections.mockResolvedValue(connections([
      connection("related_to", "outgoing", null, {
        ref: "commit:76f96b859b90",
        commit: { sha: "76f96b859b908389c66a0816d59627d5c2dd7e0d", title: "work 2", author: "Ana", occurred_at: "2026-11-22T20:02:00+00:00" },
      }),
    ]));
    const { container } = show();
    await screen.findByText("work 2");
    expect(container.textContent).toContain("76f96b8");
    expect(container.textContent).toContain("Ana");
    expect(screen.queryByRole("button", { name: /work 2/ })).toBeNull();
  });

  it("shows the reference of a commit nobody could find, never 'unavailable'", async () => {
    fetchConnections.mockResolvedValue(connections([connection("related_to", "outgoing", null, { ref: "commit:abc1234def" })]));
    show();
    await screen.findByText("commit:abc1234def");
    expect(screen.queryByText("Ya no está disponible")).toBeNull();
  });

  it("says so when what was linked is gone or archived, instead of calling it a commit (audit B5)", async () => {
    fetchConnections.mockResolvedValue(connections([connection("affects", "outgoing", null, { ref: "entity:gone" })]));
    show();
    await screen.findByText("Ya no está disponible");
    expect(screen.queryByText("Commit")).toBeNull();
  });

  it("warns when there were more connections than it shows", async () => {
    fetchConnections.mockResolvedValue(connections([connection("affects", "outgoing", meeting)], { truncated: true }));
    show();
    await screen.findByText(/Tiene muchas conexiones/);
  });
});

describe("moving around", () => {
  it("opens a neighbour when it is clicked", async () => {
    const onOpen = vi.fn();
    fetchConnections.mockResolvedValue(connections([connection("came_from", "outgoing", meeting)]));
    show({ onOpen });
    fireEvent.click(await screen.findByRole("button", { name: /Reunión con operaciones/ }));
    expect(onOpen).toHaveBeenCalledWith("entity:m");
  });

  it("goes back, and shows the trail it came by", async () => {
    const onBack = vi.fn();
    fetchConnections.mockResolvedValue(connections([]));
    const { container } = show({ onBack, trail: ["entity:x"] });
    await screen.findAllByText("Asignación por zona");
    fireEvent.click(screen.getByRole("button", { name: "← Atrás" }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(container.querySelector(".hw-crumbs")?.textContent).toContain("Asignación por zona");
  });

  it("offers the timeline only for something that has a date", async () => {
    const onShow = vi.fn();
    fetchConnections.mockResolvedValue(connections([]));
    show({ onShowInTimeline: onShow });
    fireEvent.click(await screen.findByRole("button", { name: "Ver su hilo en la línea de tiempo" }));
    expect(onShow).toHaveBeenCalledWith(center);

    fetchConnections.mockResolvedValue({ entity: { ...center, id: "entity:p", occurred_at: null }, connections: [], truncated: false });
    show({ centerId: "entity:p" });
    await screen.findAllByText("Asignación por zona");
    expect(screen.getAllByRole("button", { name: "Ver su hilo en la línea de tiempo" })).toHaveLength(1);
  });
});

describe("when reading fails or arrives out of order", () => {
  it("keeps the controls and says what went wrong, so the user can still go back (audit M8)", async () => {
    const onBack = vi.fn();
    fetchConnections.mockRejectedValueOnce(new Error("boom")); // it asks once
    show({ onBack });
    await screen.findByText(/No pude leer sus relaciones: boom/);
    fireEvent.click(screen.getByRole("button", { name: "← Atrás" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("does not show one thing's answer under another (the slow one loses)", async () => {
    const slow = deferred<Connections>();
    fetchConnections.mockReturnValueOnce(slow.promise);
    const { rerender, container } = show({ centerId: "entity:a" });

    const other = entity("b", "Otra decisión", "2026-11-12T10:00:00+00:00");
    fetchConnections.mockResolvedValueOnce({ entity: other, connections: [], truncated: false });
    rerender(<Relations centerId="entity:b" trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} />);
    await screen.findAllByText("Otra decisión");

    await act(async () => { slow.resolve(connections([])); });
    expect(container.querySelector(".hw-center-title")?.textContent).toBe("Otra decisión");
  });

  it("clears an old error when it moves to another thing", async () => {
    fetchConnections.mockRejectedValueOnce(new Error("boom"));
    const { rerender } = show({ centerId: "entity:a" });
    await screen.findByText(/boom/);

    fetchConnections.mockReturnValueOnce(deferred<Connections>().promise);
    rerender(<Relations centerId="entity:b" trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} />);
    await act(async () => {});
    expect(screen.queryByText(/boom/)).toBeNull();
  });
});

describe("live", () => {
  it("reads again after the changes pause, once for a burst", async () => {
    vi.useFakeTimers();
    fetchConnections.mockResolvedValue(connections([]));
    show();
    await flush();
    expect(fetchConnections).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 5; i++) {
      emitChange("memory");
      await advance(100);
    }
    await advance(1_000);
    expect(fetchConnections).toHaveBeenCalledTimes(2);

    emitChange("projects");
    await advance(2_000);
    expect(fetchConnections).toHaveBeenCalledTimes(2);
  });

  it("shows what Claude linked while it was open", async () => {
    vi.useFakeTimers();
    fetchConnections.mockResolvedValueOnce(connections([]));
    const { container } = show();
    await flush();
    expect(container.querySelector(".hw-col.left")?.textContent).toContain("Sin origen registrado");

    fetchConnections.mockResolvedValueOnce(connections([connection("came_from", "outgoing", meeting)]));
    emitChange("memory");
    await advance(1_000);
    expect(container.querySelector(".hw-col.left")?.textContent).toContain("Reunión con operaciones");
  });
});

describe("the detail under the relations", () => {
  it("is shown for the thing in the middle, and follows it when another one is chosen", async () => {
    fetchConnections.mockResolvedValue(connections([connection("came_from", "outgoing", meeting)]));
    const { rerender } = show();
    await screen.findByText("Guardado por Claude", { exact: false });
    screen.getByText("Prioridad");
    expect(fetchDetail).toHaveBeenCalledWith(center.id);

    fetchConnections.mockResolvedValue({ entity: meeting, connections: [], truncated: false });
    fetchDetail.mockResolvedValue(detail({ fields: { severity: "alta" } }));
    rerender(<Relations centerId={meeting.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} />);
    await screen.findByText("Gravedad");
    expect(fetchDetail).toHaveBeenLastCalledWith(meeting.id);
  });

  it("can show everything of a person in the timeline", async () => {
    const ana = entity("ana", "Ana Ruiz", null, { kind: "person" });
    fetchConnections.mockResolvedValue({ entity: ana, connections: [], truncated: false });
    fetchDetail.mockResolvedValue(detail({
      entity: { ...detail().entity, id: ana.id, kind: "person", title: "Ana Ruiz" },
      person: { emails: ["ana@x.co"], aliases: [], is_self: false },
    }));
    const onShowPerson = vi.fn();
    render(<Relations centerId={ana.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} onShowPerson={onShowPerson} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ver todo lo de Ana Ruiz en la Historia" }));
    expect(onShowPerson).toHaveBeenCalledWith(ana.id);
  });

  it("does not take the relations down when the detail fails", async () => {
    fetchConnections.mockResolvedValue(connections([connection("came_from", "outgoing", meeting)]));
    fetchDetail.mockRejectedValue(new Error("boom"));
    const { container } = show();
    await screen.findByText(/No pude leer el detalle: boom/);
    expect(container.querySelector(".hw-col.left")?.textContent).toContain("Reunión con operaciones");
  });
});

describe("the date of the thing in the middle", () => {
  it.each(["person", "component", "lesson"])("is not claimed to be missing for a %s", async kind => {
    const thing = entity("t", "Algo", null, { kind });
    fetchConnections.mockResolvedValue({ entity: thing, connections: [], truncated: false });
    const { container } = render(<Relations centerId={thing.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} />);
    await screen.findAllByText("Algo");
    expect(container.querySelector(".hw-center")?.textContent).not.toContain("sin fecha");
  });

  it("is said to be missing for an event that has none, and shown when it has one", async () => {
    const undated = entity("u", "Una idea", null, { kind: "idea" });
    fetchConnections.mockResolvedValue({ entity: undated, connections: [], truncated: false });
    const { container, rerender } = render(<Relations centerId={undated.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} />);
    await screen.findAllByText("Una idea");
    expect(container.querySelector(".hw-center")?.textContent).toContain("sin fecha");

    const dated = entity("d", "Una decisión", "2026-11-10T16:15:00+00:00");
    fetchConnections.mockResolvedValue({ entity: dated, connections: [], truncated: false });
    rerender(<Relations centerId={dated.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} />);
    await screen.findAllByText("Una decisión");
    expect(container.querySelector(".hw-center")?.textContent).toContain("mar 10 nov");
  });
});

describe("going to look for another thing", () => {
  it("offers it only where somebody can handle it", async () => {
    fetchConnections.mockResolvedValue(connections([]));
    const onSearch = vi.fn();
    const first = render(<Relations centerId={center.id} trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} onSearch={onSearch} />);
    fireEvent.click(await screen.findByRole("button", { name: "Buscar otra cosa" }));
    expect(onSearch).toHaveBeenCalledOnce();
    first.unmount();

    show();
    await screen.findAllByText("Asignación por zona");
    expect(screen.queryByRole("button", { name: "Buscar otra cosa" })).toBeNull();
  });
});

describe("the conversation it came from", () => {
  const SESSION = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";
  const conversation = entity("v", "Arreglar el login", "2026-11-10T10:00:00+00:00", {
    kind: "source", subtype: "conversation", fields: { session_id: SESSION },
  });

  it("offers to open the conversation a decision came from, in a new terminal", async () => {
    fetchConnections.mockResolvedValue(connections([connection("came_from", "outgoing", conversation)]));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Abrir la conversación" }));
    expect(resume).toHaveBeenCalledExactlyOnceWith(SESSION, false);
  });

  it("offers to resume the conversation when it is the one in the middle", async () => {
    fetchConnections.mockResolvedValue({ entity: conversation, connections: [], truncated: false });
    show({ centerId: conversation.id });
    fireEvent.click(await screen.findByRole("button", { name: "Retomar esta conversación" }));
    expect(resume).toHaveBeenCalledExactlyOnceWith(SESSION, false);
  });

  it("offers nothing when it came from a meeting, or from a conversation without a session", async () => {
    const noSession = entity("w", "Otra", null, { kind: "source", subtype: "conversation", fields: {} });
    fetchConnections.mockResolvedValue(connections([
      connection("came_from", "outgoing", meeting),
      connection("came_from", "outgoing", noSession),
      connection("came_from", "incoming", conversation),
    ]));
    show();
    await screen.findAllByText("Asignación por zona");
    expect(screen.queryByRole("button", { name: /conversación/ })).toBeNull();
  });
});
