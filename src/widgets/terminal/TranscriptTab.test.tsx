import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});
vi.mock("./transcriptApi", async importOriginal => {
  const real = await importOriginal<typeof import("./transcriptApi")>();
  return { ...real, fetchMessages: vi.fn(), saveBlock: vi.fn() };
});

import * as historyApi from "../history/api";
import { entity } from "../history/fixtures";
import { advance, flush } from "../history/testing";
import * as api from "./transcriptApi";
import { TranscriptTab } from "./TranscriptTab";

const fetchConnections = vi.mocked(historyApi.fetchConnections);
const fetchMessages = vi.mocked(api.fetchMessages);
const saveBlock = vi.mocked(api.saveBlock);
const conversation = { session_id: "s", entity_id: "entity:a", title: "T" };

const reply = {
  id: "m1", role: "assistant" as const, at: "2026-12-06T15:30:00Z", cut: false,
  text: "Intro con **negrita**\n\n- Primera idea\n- Segunda idea\n\n<img src=x onerror=alert(1)>",
};

function connections(items: ReturnType<typeof entity>[]) {
  return {
    entity: entity("entity:a", "x", null), truncated: false,
    connections: items.map(other => ({ relation: "came_from", direction: "incoming" as const, confirmation: "confirmed", ref: "r", other, commit: null })),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchConnections.mockReset().mockResolvedValue(connections([]));
  fetchMessages.mockReset().mockResolvedValue({ items: [reply], older: false });
  saveBlock.mockReset().mockResolvedValue(entity("n", "t", null));
});

async function open() {
  render(<TranscriptTab projectId="p1" conversation={conversation} />);
  await flush();
}
const block = (text: string) => screen.getByText(text).closest(".tb-block") as HTMLElement;

describe("the conversation tab", () => {
  it("shows the text as text, never as HTML", async () => {
    await open();
    expect(document.querySelector("img")).toBeNull();
    screen.getByText("<img src=x onerror=alert(1)>");
    expect(screen.getByText("negrita").tagName).toBe("STRONG");
    vi.useRealTimers();
  });

  it("draws markdown without ever running what the text carries", async () => {
    fetchMessages.mockResolvedValue({ items: [{
      ...reply,
      text: ["| a | b |", "|---|---|", "| 1 | 2 |", "", "[click](javascript:alert(1)) ![pic](http://x/y.png)"].join("\n"),
    }], older: false });
    await open();
    expect(document.querySelector("table")).not.toBeNull();
    expect(document.querySelector("a")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("click").tagName).toBe("SPAN");
    screen.getByText("[imagen: pic]");
    vi.useRealTimers();
  });

  it("saves one block from its hover button, dated and traced to its message", async () => {
    await open();
    fireEvent.click(within(block("Primera idea")).getByTitle("Guardar como decisión"));
    await flush();
    expect(saveBlock).toHaveBeenCalledTimes(1);
    expect(saveBlock).toHaveBeenCalledWith(expect.objectContaining({
      kind: "decision", title: "Primera idea", content: "- Primera idea", projectId: "p1",
      session: "s", message: "m1#1", occurredAt: "2026-12-06T15:30:00Z",
    }));
    within(block("Primera idea")).getByText(/Guardado: Decisión/);
    vi.useRealTimers();
  });

  it("marks a saved block from the conversation's own items and does not save it twice", async () => {
    fetchConnections.mockResolvedValue(connections([entity("d", "Primera idea", null, { kind: "idea", origin: { kind: "conversation", message: "m1#1" } })]));
    await open();
    within(block("Primera idea")).getByText(/Guardado: Idea/);
    expect((within(block("Primera idea")).getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
    vi.useRealTimers();
  });

  it("marking a whole response leaves out what is already saved", async () => {
    fetchConnections.mockResolvedValue(connections([entity("d", "Primera idea", null, { kind: "idea", origin: { kind: "conversation", message: "m1#1" } })]));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Marcar todo" }));
    screen.getByText("3 bloques marcados");
    vi.useRealTimers();
  });

  it("saves several marked blocks, each by itself or joined in one", async () => {
    await open();
    const checks = () => screen.getAllByRole("checkbox");
    fireEvent.click(checks()[1]);
    fireEvent.click(checks()[2], { shiftKey: true });
    screen.getByText("2 bloques marcados");
    fireEvent.click(screen.getByRole("button", { name: /Tarea/ }));
    await flush();
    expect(saveBlock.mock.calls.map(c => c[0].message)).toEqual(["m1#1", "m1#2"]);

    saveBlock.mockClear();
    fireEvent.click(checks()[0]);
    fireEvent.click(screen.getByLabelText("Juntos en uno"));
    fireEvent.click(screen.getByRole("button", { name: /Conocimiento/ }));
    await flush();
    expect(saveBlock).toHaveBeenCalledTimes(1);
    expect(saveBlock.mock.calls[0][0]).toMatchObject({ kind: "lesson", message: "m1#0" });
    vi.useRealTimers();
  });

  it("reports a duplicate title and a failure while the rest still save", async () => {
    saveBlock
      .mockRejectedValueOnce(new Error(api.DUPLICATE_ERROR))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(entity("n", "t", null));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Marcar todo" }));
    fireEvent.click(screen.getByRole("button", { name: /Idea/ }));
    await flush();
    const notice = screen.getByRole("status").textContent ?? "";
    expect(notice).toContain("Guardé 2");
    expect(notice).toContain("Ya existía algo con ese título: Intro con negrita");
    expect(notice).toContain("Primera idea (boom)");
    vi.useRealTimers();
  });

  it("refuses more blocks than one save takes", async () => {
    const many = Array.from({ length: api.SAVE_KINDS.length * 4 }, (_, i) => `- item ${i}`).join("\n");
    fetchMessages.mockResolvedValue({ items: [{ ...reply, text: many }], older: false });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Marcar todo" }));
    fireEvent.click(screen.getByRole("button", { name: /Idea/ }));
    await flush();
    expect(saveBlock).not.toHaveBeenCalled();
    screen.getByText(/demasiados bloques/);
    vi.useRealTimers();
  });

  it("picks up new messages while it is open", async () => {
    await open();
    fetchMessages.mockResolvedValue({ items: [reply, { ...reply, id: "m2", text: "Respuesta nueva" }], older: false });
    await advance(3100);
    screen.getByText("Respuesta nueva");
    vi.useRealTimers();
  });
});
