import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./filesApi", () => ({ fetchTree: vi.fn(), fetchProjectFile: vi.fn() }));
vi.mock("../sources/api", () => ({ fetchProject: vi.fn() }));

import { advance, flush } from "../history/testing";
import { ExplorerTab } from "./ExplorerTab";
import * as api from "./filesApi";
import type { TreeEntry, TreeListing } from "./filesApi";
import { fetchProject } from "../sources/api";
import type { Project } from "../../lib/types/project";

const fetchTree = vi.mocked(api.fetchTree);
const project = vi.mocked(fetchProject);

const entry = (name: string, kind: TreeEntry["kind"], over: Partial<TreeEntry> = {}): TreeEntry =>
  ({ name, kind, size: 1, viewable: kind === "file", editable: false, ...over });
const listing = (entries: TreeEntry[], truncated = false): TreeListing => ({ entries, truncated });
const withRoots = (...ids: string[]): Project => ({
  id: "p1", user_id: "u", name: "Albi", color: "#fff", created_at: "", updated_at: "",
  roots: ids.map((id, i) => ({ id, path: `d:/${id}`, label: id, role: i === 0 ? "primary" : "documents", index_documents: false, exclude: [] })),
});

beforeEach(() => {
  vi.useFakeTimers();
  fetchTree.mockReset();
  project.mockReset();
  project.mockResolvedValue(withRoots("main", "notas"));
  fetchTree.mockImplementation(async (_p, root, path) => {
    if (root === "main" && path === "") return listing([entry("docs", "dir"), entry("src", "dir"), entry("README.md", "file"), entry("main.rs", "file", { viewable: false })]);
    if (root === "main" && path === "docs") return listing([entry("plan.md", "file")]);
    return listing([]);
  });
});
afterEach(() => { vi.useRealTimers(); });

/** The tree loads a folder in several promise steps (its children, then each item's data): let them all settle. */
const SETTLE_ROUNDS = 6;
const FRAME_MS = 20;
async function settle() {
  for (let i = 0; i < SETTLE_ROUNDS; i++) await flush();
}

async function open(onOpen = vi.fn()) {
  render(<ExplorerTab projectId="p1" onOpen={onOpen} />);
  await settle();
  return onOpen;
}

describe("ExplorerTab", () => {
  it("shows the project's folders as a tree and opens the primary one, read one folder at a time", async () => {
    await open();
    expect(screen.getByRole("tree", { name: "Archivos del proyecto" })).toBeTruthy();
    expect(screen.getByRole("treeitem", { name: "main" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "notas" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByRole("treeitem").map(i => i.getAttribute("aria-label"))).toEqual(["main", "docs", "src", "README.md", "main.rs", "notas"]);
    expect(screen.getByRole("treeitem", { name: "docs" }).getAttribute("aria-level")).toBe("2");
    expect(fetchTree).toHaveBeenCalledTimes(1);
    expect(fetchTree).toHaveBeenCalledWith("p1", "main", "");
  });

  it("opens a folder on a click, reading it then, and opens a file on a click", async () => {
    const onOpen = await open();
    fireEvent.click(screen.getByRole("treeitem", { name: "docs" }));
    await settle();
    expect(fetchTree).toHaveBeenLastCalledWith("p1", "main", "docs");
    expect(screen.getByRole("treeitem", { name: "docs" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "plan.md" }).getAttribute("aria-level")).toBe("3");
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("treeitem", { name: "plan.md" }));
    expect(onOpen).toHaveBeenCalledWith({ root: "main", path: "docs/plan.md" });
  });

  it("asks a documents folder for its own entries, not the code folder's", async () => {
    await open();
    fireEvent.click(screen.getByRole("treeitem", { name: "notas" }));
    await settle();
    expect(fetchTree).toHaveBeenLastCalledWith("p1", "notas", "");
  });

  it("moves with the arrow keys, opens a folder with the right arrow and a file with Enter", async () => {
    const onOpen = await open();
    const press = async (key: string) => {
      const target = document.activeElement ?? document.body;
      fireEvent.keyDown(target, { key, code: key });
      fireEvent.keyUp(target, { key, code: key });
      await settle();
      // The tree moves the DOM focus on the next animation frame.
      await advance(FRAME_MS);
    };
    screen.getByRole("treeitem", { name: "main" }).focus();
    await press("ArrowDown");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("docs");
    await press("ArrowRight");
    expect(screen.getByRole("treeitem", { name: "docs" }).getAttribute("aria-expanded")).toBe("true");
    expect(fetchTree).toHaveBeenLastCalledWith("p1", "main", "docs");
    await press("ArrowDown");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("plan.md");
    await press("ArrowDown");
    await press("ArrowDown");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("README.md");
    await press("Enter");
    expect(onOpen).toHaveBeenCalledWith({ root: "main", path: "README.md" });
  });

  it("dims a file the viewer cannot show, and still lists it", async () => {
    await open();
    expect(screen.getByRole("treeitem", { name: "main.rs" }).className).toContain("ex-row--dim");
    expect(screen.getByRole("treeitem", { name: "README.md" }).className).not.toContain("ex-row--dim");
  });

  it("says a folder is empty, and when a folder was cut", async () => {
    fetchTree.mockImplementation(async (_p, _r, path) => (path === "" ? listing([entry("vacia", "dir"), entry("a.md", "file")], true) : listing([])));
    await open();
    expect(screen.getByText("Hay más elementos de los que se muestran.")).toBeTruthy();
    fireEvent.click(screen.getByRole("treeitem", { name: "vacia" }));
    await settle();
    expect(screen.getByText("Carpeta vacía")).toBeTruthy();
  });

  it("tells a folder that could not be read, on its own row, and reads it again on Reintentar", async () => {
    fetchTree.mockImplementation(async (_p, _r, path) => {
      if (path === "") return listing([entry("docs", "dir")]);
      throw new Error("no se pudo leer la carpeta");
    });
    await open();
    fireEvent.click(screen.getByRole("treeitem", { name: "docs" }));
    await settle();
    expect(screen.getByRole("treeitem", { name: "main" })).toBeTruthy();
    expect(screen.getByText(/No pude leer esta carpeta/)).toBeTruthy();
    fetchTree.mockImplementation(async () => listing([entry("plan.md", "file")]));
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await settle();
    expect(screen.queryByText(/No pude leer esta carpeta/)).toBeNull();
    expect(screen.getByRole("treeitem", { name: "plan.md" })).toBeTruthy();
  });

  it("reads the expanded folders again with the refresh button", async () => {
    await open();
    const before = fetchTree.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Actualizar el árbol de archivos" }));
    await settle();
    expect(fetchTree.mock.calls.length).toBeGreaterThan(before);
    expect(fetchTree).toHaveBeenLastCalledWith("p1", "main", "");
  });

  it("says so when the project has no folders, and when they cannot be read", async () => {
    project.mockResolvedValue(withRoots());
    const { unmount } = render(<ExplorerTab projectId="p1" onOpen={vi.fn()} />);
    await flush();
    expect(screen.getByText("Este proyecto no tiene carpetas.")).toBeTruthy();
    unmount();

    project.mockRejectedValueOnce(new Error("sin servidor"));
    render(<ExplorerTab projectId="p1" onOpen={vi.fn()} />);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("sin servidor");
    project.mockResolvedValue(withRoots("main"));
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await settle();
    expect(screen.getByRole("tree")).toBeTruthy();
  });

  it("says it is reading the folders", async () => {
    project.mockReturnValueOnce(new Promise(() => undefined));
    render(<ExplorerTab projectId="p1" onOpen={vi.fn()} />);
    await flush();
    expect(screen.getByRole("status").textContent).toContain("Leyendo las carpetas");
  });
});
