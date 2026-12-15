import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("../lib/api/client", () => ({
  apiGet,
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
}));

import { CanvasTabs } from "./CanvasTabs";

const PROJECT = { id: "p1", name: "Elodyne Agent", color: "#4f8cff", path: "D:/proyectos/elodyne/agent" };

async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe("the + menu", () => {
  beforeEach(() => {
    // The first read happens while the server is still starting; the next ones work.
    apiGet.mockReset();
    apiGet.mockRejectedValueOnce(new Error("server not ready"));
    apiGet.mockResolvedValue([PROJECT]);
  });
  afterEach(() => cleanup());

  it("lists the projects even when the first read at start-up failed", async () => {
    const { getByTitle, queryByText } = render(<CanvasTabs />);
    await flush();
    fireEvent.click(getByTitle("Nuevo escritorio o abrir un proyecto"));
    await flush();
    expect(queryByText("Elodyne Agent")).not.toBeNull();
  });
});
