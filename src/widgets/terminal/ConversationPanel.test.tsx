import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../history/api", async importOriginal => {
  const real = await importOriginal<typeof import("../history/api")>();
  return { ...real, fetchConnections: vi.fn() };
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
