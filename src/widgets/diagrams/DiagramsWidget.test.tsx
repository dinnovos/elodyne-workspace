// The Diagrams widget: the list with each diagram's steps and day, opening one, deleting with undo, and keeping
// current when Claude saves. The network and the canvas store are mocks.

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({ id: "p1" as string | null }));
vi.mock("../../canvas/layout/store", () => ({ useDesktopProjectId: () => project.id }));
vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchDiagrams: vi.fn() };
});
vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, deleteEntity: vi.fn() };
});

vi.mock("./DiagramViewer", () => ({ DiagramViewer: ({ entity }: { entity: { title: string } }) => <p>dibujo de {entity.title}</p> }));

import * as api from "./api";
import * as historyApi from "../history/api";
import { entity } from "../history/fixtures";
import { advance, emitChange, flush } from "../history/testing";
import { UNDO_MS } from "../terminal/useItemActions";
import { DiagramsWidget } from "./DiagramsWidget";

const fetchDiagrams = vi.mocked(api.fetchDiagrams);
const deleteEntity = vi.mocked(historyApi.deleteEntity);

const diagram = (id: string, title: string, nodes: number) =>
  entity(id, title, null, { kind: "diagram", fields: { nodes, edges: nodes - 1 }, created_at: "2026-12-10T15:00:00+00:00" });
const serve = (...items: ReturnType<typeof diagram>[]) => fetchDiagrams.mockResolvedValue({ items, truncated: false });
const mount = () => render(<DiagramsWidget id="w1" config={{}} />);
const rows = () => [...document.querySelectorAll(".dg-row")];

beforeEach(() => {
  vi.useFakeTimers();
  project.id = "p1";
  fetchDiagrams.mockReset();
  deleteEntity.mockReset();
  deleteEntity.mockResolvedValue(undefined);
  serve(diagram("a", "Flujo de registro", 6), diagram("b", "Cobro", 1));
});
afterEach(() => vi.useRealTimers());

describe("the list", () => {
  it("asks for a project when the desktop has none", async () => {
    project.id = null;
    mount();
    await flush();
    screen.getByText(/Los diagramas son de un proyecto/);
    expect(fetchDiagrams).not.toHaveBeenCalled();
  });

  it("lists each diagram with its steps and its day", async () => {
    mount();
    await flush();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toContain("Flujo de registro");
    expect(rows()[0].textContent).toContain("6 pasos");
    expect(rows()[1].textContent).toContain("1 paso");
    expect(rows()[1].textContent).not.toContain("1 pasos");
    expect(document.querySelector(".cv-count")?.textContent).toBe("2");
  });

  it("invites to ask Claude when there is none, and says so when it cannot read", async () => {
    serve();
    mount();
    await flush();
    screen.getByText(/Pídele a Claude/);
  });

  it("shows the failure instead of an empty list", async () => {
    fetchDiagrams.mockRejectedValue(new Error("sin conexión"));
    mount();
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("sin conexión");
    expect(screen.queryByText(/Pídele a Claude/)).toBeNull();
  });

  it("reads the list again when Claude saves something", async () => {
    mount();
    await flush();
    serve(diagram("a", "Flujo de registro", 6), diagram("b", "Cobro", 1), diagram("c", "Nuevo", 3));
    emitChange();
    await advance(1000);
    expect(rows()).toHaveLength(3);
  });
});

describe("one diagram", () => {
  it("opens from the list and goes back to it", async () => {
    mount();
    await flush();
    fireEvent.click(rows()[0].querySelector("button") as HTMLElement);
    screen.getByRole("region", { name: "Diagrama Flujo de registro" });
    screen.getByText("dibujo de Flujo de registro");
    expect(rows()).toHaveLength(0);
    fireEvent.click(screen.getByTitle("Volver a la lista"));
    expect(rows()).toHaveLength(2);
  });

  it("deletes only after the time to undo, and undo brings it back", async () => {
    mount();
    await flush();
    fireEvent.click(rows()[1].querySelector("button") as HTMLElement);
    fireEvent.click(screen.getByTitle("Eliminar el diagrama"));
    expect(rows()).toHaveLength(1);
    expect(deleteEntity).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Deshacer"));
    await advance(UNDO_MS + 100);
    expect(deleteEntity).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);

    fireEvent.click(rows()[1].querySelector("button") as HTMLElement);
    fireEvent.click(screen.getByTitle("Eliminar el diagrama"));
    await advance(UNDO_MS + 100);
    expect(deleteEntity).toHaveBeenCalledWith("entity:b");
  });
});
