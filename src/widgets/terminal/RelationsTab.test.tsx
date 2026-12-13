import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
});
vi.mock("../review/api", () => ({ fetchReviews: vi.fn(), resolveReview: vi.fn() }));
vi.mock("./transcriptApi", async importOriginal => {
  const real = await importOriginal<typeof import("./transcriptApi")>();
  return {
    ...real,
    fetchMessages: vi.fn().mockResolvedValue({ items: [], total: 0, page: 0, pages: 1, page_size: 40, copy: { state: "ready" } }),
    searchMessages: vi.fn(),
  };
});
interface ViewProps { centerId: string; onOpen: (id: string) => void; onBack?: () => void }
const view = vi.hoisted(() => ({ latest: null as null | ViewProps }));
vi.mock("../history/RelationsView", () => ({
  RelationsView: (props: ViewProps) => {
    view.latest = props;
    return <div>grafo de {props.centerId}</div>;
  },
}));

import * as historyApi from "../history/api";
import { entity } from "../history/fixtures";
import { flush } from "../history/testing";
import * as reviewApi from "../review/api";
import { ConversationPanel } from "./ConversationPanel";

const fetchConnections = vi.mocked(historyApi.fetchConnections);
const fetchReviews = vi.mocked(reviewApi.fetchReviews);
const resolveReview = vi.mocked(reviewApi.resolveReview);
const conversation = { session_id: "s", entity_id: "entity:a", title: "Arreglar el login" };
const decision = entity("d1", "Usar puntaje ponderado", "2026-12-06T15:30:00Z", { kind: "decision" });
const doubt = entity("q1", "¿Cuenta el supervisor?", "2026-12-06T15:40:00Z", { kind: "question", confirmation: "suggested" });

function connect(...others: ReturnType<typeof entity>[]) {
  fetchConnections.mockResolvedValue({
    entity: entity("entity:a", "x", null), truncated: false,
    connections: others.map((other, i) => ({ relation: "came_from", direction: "incoming" as const, confirmation: "confirmed", ref: `r${i}`, other, commit: null })),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  view.latest = null;
  fetchConnections.mockReset();
  fetchReviews.mockReset();
  resolveReview.mockReset();
  connect(decision);
});

const tab = (name: string | RegExp) => screen.getByRole("tab", { name });

describe("the graph tab of the panel", () => {
  it("draws the neighbourhood of the conversation itself, with no way back from there", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(tab("Relaciones"));
    await flush();
    screen.getByText("grafo de entity:a");
    expect(view.latest?.onBack).toBeUndefined();
    vi.useRealTimers();
  });

  it("is there without a project too: it only needs the conversation's entity", async () => {
    render(<ConversationPanel width={360} projectId={null} conversation={conversation} />);
    await flush();
    fireEvent.click(tab("Relaciones"));
    screen.getByText("grafo de entity:a");
    vi.useRealTimers();
  });

  it("shows a saved item in the graph from its row, and comes back with Atrás", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Ver «Usar puntaje ponderado» en el grafo" }));
    await flush();
    expect(tab("Relaciones").getAttribute("aria-selected")).toBe("true");
    screen.getByText("grafo de entity:d1");
    act(() => view.latest?.onBack?.());
    screen.getByText("grafo de entity:a");
    vi.useRealTimers();
  });

  it("also with the G key and from the item's modal, and asking again for the same item shows it again", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }), { key: "g" });
    await flush();
    screen.getByText("grafo de entity:d1");
    act(() => view.latest?.onBack?.());
    fireEvent.click(tab(/^Lo guardado/));
    fireEvent.click(screen.getByRole("button", { name: /^Usar puntaje ponderado/ }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Grafo/ }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    screen.getByText("grafo de entity:d1");
    vi.useRealTimers();
  });

  it("walks to another centre and back", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(tab("Relaciones"));
    act(() => view.latest?.onOpen("entity:other"));
    screen.getByText("grafo de entity:other");
    act(() => view.latest?.onBack?.());
    screen.getByText("grafo de entity:a");
    vi.useRealTimers();
  });
});

describe("confirming what was saved with a doubt", () => {
  const review = (entityId: string) => ({
    items: [{ id: "rev1", state: "open", stale: null, entity: { id: entityId } }], components: [],
  } as unknown as Awaited<ReturnType<typeof reviewApi.fetchReviews>>);

  it("accepts it from its row through the review it waits in, and reads the list again", async () => {
    connect(doubt);
    fetchReviews.mockResolvedValue(review("entity:q1"));
    resolveReview.mockResolvedValue({});
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar «¿Cuenta el supervisor?»" }));
    await flush();
    expect(fetchReviews).toHaveBeenCalledWith("p1");
    expect(resolveReview).toHaveBeenCalledWith("rev1", "accept");
    screen.getByText("Confirmado");
    vi.useRealTimers();
  });

  it("says so when its review is gone, and accepts nothing", async () => {
    connect(doubt);
    fetchReviews.mockResolvedValue({ items: [], components: [] });
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar «¿Cuenta el supervisor?»" }));
    await flush();
    expect(resolveReview).not.toHaveBeenCalled();
    screen.getByText(/Ya no está por revisar/);
    vi.useRealTimers();
  });

  it("does not accept a review that is already settled or stale", async () => {
    connect(doubt);
    fetchReviews.mockResolvedValue({
      items: [
        { id: "old", state: "accepted", stale: null, entity: { id: "entity:q1" } },
        { id: "stale", state: "open", stale: "confirmed", entity: { id: "entity:q1" } },
      ],
      components: [],
    } as unknown as Awaited<ReturnType<typeof reviewApi.fetchReviews>>);
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar «¿Cuenta el supervisor?»" }));
    await flush();
    expect(resolveReview).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("is only offered for what was saved with a doubt", async () => {
    render(<ConversationPanel width={360} projectId="p1" conversation={conversation} />);
    await flush();
    expect(screen.queryByRole("button", { name: /^Confirmar/ })).toBeNull();
    vi.useRealTimers();
  });
});

