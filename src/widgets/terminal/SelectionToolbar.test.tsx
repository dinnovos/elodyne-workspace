import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const addWidget = vi.fn();
vi.mock("../../canvas/layout/store", () => ({
  useDesktopStore: (select: (s: { addWidget: typeof addWidget }) => unknown) => select({ addWidget }),
}));
vi.mock("../../lib/api/client", () => ({ apiPost: vi.fn() }));

import { apiPost } from "../../lib/api/client";
import { flush } from "../history/testing";
import { SelectionToolbar } from "./SelectionToolbar";

const post = vi.mocked(apiPost);
const SESSION = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";

function show(session?: string | null, seq?: number | null, projectId: string | null = "p1") {
  render(<SelectionToolbar text={"Usar puntaje ponderado\nmás detalle"} anchor={{ x: 400, y: 300 }} projectId={projectId} session={session} seq={seq} onDismiss={vi.fn()} />);
}

beforeEach(() => {
  vi.useFakeTimers();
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

  it("keeps the message the selection was taken from, so the item can go back to it", async () => {
    show(SESSION, 42);
    fireEvent.click(screen.getByRole("button", { name: /Decisión/ }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await flush();
    expect(post.mock.calls[0][1]).toMatchObject({ session: SESSION, seq: 42 });
    vi.useRealTimers();
  });

  it("sends no place without a conversation, or when the message is not known", async () => {
    show(null, 42);
    fireEvent.click(screen.getByRole("button", { name: /Pregunta/ }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await flush();
    expect(post.mock.calls[0][1]).not.toHaveProperty("seq");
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

  it("saves into the project of the terminal it came from, whatever desktop it sits on", async () => {
    show(SESSION, 3, "p-other");
    fireEvent.click(screen.getByRole("button", { name: /Idea/ }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await flush();
    expect(post.mock.calls[0][1]).toMatchObject({ project_id: "p-other", session: SESSION, seq: 3 });
    vi.useRealTimers();
  });

  it("saves loose, with no conversation, when the terminal has no project", async () => {
    show(SESSION, 3, null);
    fireEvent.click(screen.getByRole("button", { name: /Idea/ }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await flush();
    expect(post.mock.calls[0][1]).not.toHaveProperty("project_id");
    expect(post.mock.calls[0][1]).not.toHaveProperty("session");
    expect(post.mock.calls[0][1]).not.toHaveProperty("seq");
    vi.useRealTimers();
  });

  it("still creates a note on the canvas", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /Nota/ }));
    expect(addWidget).toHaveBeenCalledWith("note", [260, 320], [280, 200], { content: "Usar puntaje ponderado\nmás detalle" });
    vi.useRealTimers();
  });
});
