import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../sources/api", () => ({ fetchProject: vi.fn() }));

import * as api from "../sources/api";
import { useProjectFolder } from "./useProjectFolder";

const fetchProject = vi.mocked(api.fetchProject);
const root = (id: string, role: "primary" | "documents", path: string) => ({ id, path, label: id, role, index_documents: false, exclude: [] });
const project = (id: string, over = {}) => ({ id, user_id: "u", name: id, color: "#fff", created_at: "", updated_at: "", ...over });

beforeEach(() => { fetchProject.mockReset(); });

describe("useProjectFolder", () => {
  it("is the project's primary folder, not a documents one", async () => {
    fetchProject.mockResolvedValue(project("p1", { roots: [root("docs", "documents", "D:/actas"), root("main", "primary", "D:/albi")] }));
    const { result } = renderHook(() => useProjectFolder("p1"));
    await waitFor(() => expect(result.current).toBe("D:/albi"));
  });

  it("falls back to the project's own path", async () => {
    fetchProject.mockResolvedValue(project("p1", { path: "D:/albi" }));
    const { result } = renderHook(() => useProjectFolder("p1"));
    await waitFor(() => expect(result.current).toBe("D:/albi"));
  });

  it("is nothing without a project or when it cannot be read", async () => {
    const { result } = renderHook(() => useProjectFolder(null));
    expect(result.current).toBeNull();
    expect(fetchProject).not.toHaveBeenCalled();
    fetchProject.mockRejectedValue(new Error("sin red"));
    const failing = renderHook(() => useProjectFolder("p2"));
    await waitFor(() => expect(fetchProject).toHaveBeenCalled());
    expect(failing.result.current).toBeNull();
  });

  it("never shows the folder of the project it was before", async () => {
    fetchProject.mockImplementation(async id => project(id, { path: `D:/${id}` }));
    const { result, rerender } = renderHook(({ id }) => useProjectFolder(id), { initialProps: { id: "uno" } });
    await waitFor(() => expect(result.current).toBe("D:/uno"));
    fetchProject.mockImplementation(() => new Promise(() => {}));
    rerender({ id: "dos" });
    expect(result.current).toBeNull();
  });
});
