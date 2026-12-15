import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});

vi.mock("./filesApi", () => ({ fetchTree: vi.fn().mockResolvedValue({ entries: [{ name: "plan.md", kind: "file", size: 1, viewable: true, editable: true }], truncated: false }), fetchProjectFile: vi.fn() }));
vi.mock("../sources/api", () => ({ fetchProject: vi.fn().mockResolvedValue({ id: "p1", roots: [{ id: "main", path: "d:/albi", label: "albi", role: "primary", index_documents: false, exclude: [] }] }) }));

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
import { ConversationPanel } from "./testPanel";
import * as transcriptApi from "./transcriptApi";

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
    expect(fetchConnections).toHaveBeenCalledWith("entity:a", true, "came_from");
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
    const saved = screen.getByRole("tab", { name: /^Lo guardado/ });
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
    const saved = screen.getByRole("tab", { name: /^Lo guardado/ });
    const chat = screen.getByRole("tab", { name: "Conversación" });
    expect(saved.tabIndex).toBe(0);
    expect(chat.tabIndex).toBe(-1);
    fireEvent.keyDown(saved, { key: "ArrowDown" });
    await flush();
    expect(chat.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(chat);
    screen.getByLabelText("Buscar en la conversación");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(chat.id);
    const graph = screen.getByRole("tab", { name: "Relaciones" });
    const documents = screen.getByRole("tab", { name: "Documentos" });
    fireEvent.keyDown(chat, { key: "ArrowDown" });
    expect(graph.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(graph, { key: "ArrowDown" });
    expect(documents.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(documents.id);
    fireEvent.keyDown(documents, { key: "ArrowDown" });
    expect(saved.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(chat);
    expect(chat.getAttribute("aria-selected")).toBe("true");
    vi.useRealTimers();
  });

  it("Ctrl+F from anywhere in the panel opens the conversation with the cursor in its search box", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.keyDown(screen.getByRole("tabpanel"), { key: "f", ctrlKey: true });
    await flush();
    expect(screen.getByRole("tab", { name: "Conversación" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Buscar en la conversación"));
    vi.useRealTimers();
  });

  it("show only what can be read when the terminal has no project", async () => {
    render(<ConversationPanel width={360} projectId={null} conversation={conversation} />);
    await flush();
    // The conversation and the documents are a project's; what was saved and its graph are not.
    expect(screen.getAllByRole("tab").map(t => t.getAttribute("aria-label"))).toEqual(["Lo guardado", "Relaciones"]);
    expect(screen.queryByRole("tab", { name: "Documentos" })).toBeNull();
    vi.useRealTimers();
  });
});

describe("going from a saved item to where it was said", () => {
  const conversation = { session_id: "s", entity_id: "entity:a", title: "Nueva" };
  const said = entity("d1", "Usar puntaje ponderado", null, { kind: "decision", origin: { kind: "conversation", seq: 5 } });

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [{ relation: "came_from", direction: "incoming", confirmation: "confirmed", ref: "d1", other: said, commit: null }],
    });
    vi.mocked(transcriptApi.fetchMessages).mockResolvedValue({
      items: Array.from({ length: 10 }, (_, seq) => ({ seq, id: `m${seq}`, role: "assistant" as const, kind: "message" as const, text: `mensaje ${seq}`, at: null, cut: false })),
      total: 10, page: 0, pages: 1, page_size: 40, copy: { state: "ready" },
    });
  });

  it("opens the conversation at that message, once: coming back to the tab later does not jump again", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Ver dónde se dijo «Usar puntaje ponderado»" }));
    await flush();
    expect(screen.getByRole("tab", { name: "Conversación" }).getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('[data-seq="5"]')?.classList.contains("rd-hit")).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: /^Lo guardado/ }));
    fireEvent.click(screen.getByRole("tab", { name: "Conversación" }));
    await flush();
    expect(document.querySelector(".rd-hit")).toBeNull();
    vi.useRealTimers();
  });

  it("forgets a jump the reader never took, so it does not fire when the tab is opened much later", async () => {
    const fetch = vi.mocked(transcriptApi.fetchMessages);
    const loaded = await fetch("p1", "s");
    fetch.mockReturnValue(new Promise(() => {}));
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Ver dónde se dijo «Usar puntaje ponderado»" }));
    await flush();
    fireEvent.click(screen.getByRole("tab", { name: /^Lo guardado/ }));
    await flush();

    fetch.mockResolvedValue(loaded);
    fireEvent.click(screen.getByRole("tab", { name: "Conversación" }));
    await flush();
    expect(document.querySelector('[data-seq="5"]')).not.toBeNull();
    expect(document.querySelector(".rd-hit")).toBeNull();
    vi.useRealTimers();
  });

  it("counts what is open on the first tab, and what is in doubt", async () => {
    const task = entity("t1", "Probar", null, { kind: "task" });
    const done = entity("t2", "Hecho", null, { kind: "task", status: "done" });
    const doubt = entity("q1", "¿Cuenta?", null, { kind: "question", confirmation: "suggested" });
    fetchConnections.mockResolvedValue({
      entity: entity("entity:a", "x", null), truncated: false,
      connections: [task, done, doubt].map((other, i) => ({ relation: "came_from", direction: "incoming" as const, confirmation: "confirmed", ref: `r${i}`, other, commit: null })),
    });
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    const saved = screen.getByRole("tab", { name: /^Lo guardado/ });
    expect(saved.textContent).toContain("2");
    // The strip shows icons only, so the counts are in the tab's name and its tooltip too.
    expect(saved.getAttribute("aria-label")).toBe("Lo guardado, 2 abiertos, 1 sin confirmar");
    expect(saved.getAttribute("title")).toBe("Lo guardado, 2 abiertos, 1 sin confirmar");
    vi.useRealTimers();
  });

});

describe("the files tab of the side panel", () => {
  const conversation = { session_id: "s", entity_id: "entity:a", title: "Nueva" };
  beforeEach(() => {
    fetchConnections.mockResolvedValue({ entity: entity("entity:a", "x", null), truncated: false, connections: [] });
  });

  it("shows the project's files as a tree and opens a file through the terminal's tabs", async () => {
    const onOpenFile = vi.fn();
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} onOpenFile={onOpenFile} />);
    await flush();
    fireEvent.click(screen.getByRole("tab", { name: "Archivos" }));
    // The folders are read, then the primary one, then each item's data: several promise steps.
    for (let round = 0; round < 6; round++) await flush();
    fireEvent.click(screen.getByRole("treeitem", { name: "plan.md" }));
    expect(onOpenFile).toHaveBeenCalledWith({ root: "main", path: "plan.md" });
    vi.useRealTimers();
  });

  it("is not offered without a project (nowhere to read from) or without a place to open files", async () => {
    const { unmount } = render(<ConversationPanel width={360} projectId={null} conversation={conversation} onOpenFile={vi.fn()} />);
    await flush();
    expect(screen.queryByRole("tab", { name: "Archivos" })).toBeNull();
    unmount();
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    expect(screen.queryByRole("tab", { name: "Archivos" })).toBeNull();
    vi.useRealTimers();
  });
});
