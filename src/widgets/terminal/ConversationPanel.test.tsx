import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});

vi.mock("./transcriptApi", async importOriginal => {
  const real = await importOriginal<typeof import("./transcriptApi")>();
  return {
    ...real,
    fetchMessages: vi.fn().mockResolvedValue({ items: [], total: 0, page: 0, pages: 1, page_size: 40, copy: { state: "ready" } }),
    searchMessages: vi.fn(),
  };
});

import * as historyApi from "../history/api";
import { entity } from "../history/fixtures";
import { flush } from "../history/testing";
import { ConversationPanel } from "./ConversationPanel";

const fetchConnections = vi.mocked(historyApi.fetchConnections);

beforeEach(() => {
  vi.useFakeTimers();
  fetchConnections.mockReset();
});

describe("the side panel of a terminal", () => {
  it("names the conversation and lists what came out of it", async () => {
    const decision = entity("d1", "Usar puntaje ponderado", null, { kind: "decision" });
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "d1", other: decision, commit: null }],
    });
    render(<ConversationPanel width={360} projectId="p1" conversation={{ session_id: "s", entity_id: "entity:a", title: "Arreglar el login" }} />);
    await flush();
    expect(fetchConnections).toHaveBeenCalledWith("entity:a", true);
    screen.getByRole("heading", { name: "Arreglar el login" });
    expect(document.querySelector(".sc-root")?.textContent).toContain("Usar puntaje ponderado");
    vi.useRealTimers();
  });

  it("says nothing has come out yet instead of showing an empty box", async () => {
    fetchConnections.mockResolvedValue({ entity: entity("entity:a", "x", null), truncated: false, connections: [] });
    render(<ConversationPanel width={360} projectId="p1" conversation={{ session_id: "s", entity_id: "entity:a", title: "Nueva" }} />);
    await flush();
    screen.getByText(/Todavía no se ha guardado nada que venga de esta conversación/);
    vi.useRealTimers();
  });
});

describe("the tabs of the side panel", () => {
  const conversation = { session_id: "s", entity_id: "entity:a", title: "Nueva" };
  beforeEach(() => {
    fetchConnections.mockResolvedValue({ entity: entity("entity:a", "x", null), truncated: false, connections: [] });
  });

  it("are tabs that hold what is under them: the open one is selected and the content is its panel", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    const saved = screen.getByRole("tab", { name: "Lo guardado" });
    expect(saved.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Conversación" }).getAttribute("aria-selected")).toBe("false");
    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(saved.id);
    expect(panel.querySelector(".sc-root, .sc-empty, .cv-muted")).not.toBeNull();
    vi.useRealTimers();
  });

  it("change with a click or the arrow keys, and only the open one can be reached with Tab", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    const saved = screen.getByRole("tab", { name: "Lo guardado" });
    const chat = screen.getByRole("tab", { name: "Conversación" });
    expect(saved.tabIndex).toBe(0);
    expect(chat.tabIndex).toBe(-1);
    fireEvent.keyDown(saved, { key: "ArrowRight" });
    await flush();
    expect(chat.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(chat);
    screen.getByLabelText("Buscar en la conversación");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(chat.id);
    fireEvent.keyDown(chat, { key: "ArrowRight" });
    expect(saved.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(chat);
    expect(chat.getAttribute("aria-selected")).toBe("true");
    vi.useRealTimers();
  });

  it("Ctrl+F from anywhere in the panel opens the conversation with the cursor in its search box", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Lo guardado" }), { key: "f", ctrlKey: true });
    await flush();
    expect(screen.getByRole("tab", { name: "Conversación" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Buscar en la conversación"));
    vi.useRealTimers();
  });

  it("show only what can be read when the terminal has no project", async () => {
    render(<ConversationPanel width={360} projectId={null} conversation={conversation} />);
    await flush();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    vi.useRealTimers();
  });
});
