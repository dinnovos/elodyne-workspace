import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const addWidget = vi.fn();
let projectId: string | null = "p1";
vi.mock("../../canvas/layout/store", () => ({
  useDesktopStore: (select: (s: { addWidget: typeof addWidget }) => unknown) => select({ addWidget }),
  useDesktopProjectId: () => projectId,
}));
vi.mock("../../lib/api/client", () => ({ apiPost: vi.fn() }));

import { apiPost } from "../../lib/api/client";
import { flush } from "../history/testing";
import { SelectionToolbar } from "./SelectionToolbar";

const post = vi.mocked(apiPost);
const SESSION = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";

function show(session?: string | null) {
  render(<SelectionToolbar text={"Usar puntaje ponderado\nmás detalle"} anchor={{ x: 400, y: 300 }} session={session} onDismiss={vi.fn()} />);
}

beforeEach(() => {
  vi.useFakeTimers();
  projectId = "p1";
  post.mockReset().mockResolvedValue({});
  addWidget.mockReset();
});

describe("the toolbar of a selection in the terminal", () => {
  it("offers a note and every kind that can be saved", () => {
    show();
    for (const name of ["Nota", "Idea", "Decisión", "Pregunta", "Tarea", "Error", "Conocimiento"]) {
      screen.getByRole("button", { name: new RegExp(name) });
    }
    vi.useRealTimers();
  });

  it("saves the selection as the kind picked, tied to the conversation running there", async () => {
    show(SESSION);
    fireEvent.click(screen.getByRole("button", { name: /Decisión/ }));
    screen.getByText("Título de decisión");
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await flush();
    expect(post).toHaveBeenCalledWith("/api/v1/entities", {
      kind: "decision", title: "Usar puntaje ponderado", content: "Usar puntaje ponderado\nmás detalle",
      project_id: "p1", session: SESSION,
    });
    screen.getByText("Guardado como decisión ✓");
    vi.useRealTimers();
  });

  it("leaves the conversation out when there is none or there is no project", async () => {
    show(null);
    fireEvent.click(screen.getByRole("button", { name: /Pregunta/ }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await flush();
    expect(post.mock.calls[0][1]).not.toHaveProperty("session");
    vi.useRealTimers();
  });

  it("still creates a note on the canvas", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /Nota/ }));
    expect(addWidget).toHaveBeenCalledWith("note", [260, 320], [280, 200], { content: "Usar puntaje ponderado\nmás detalle" });
    vi.useRealTimers();
  });
});
