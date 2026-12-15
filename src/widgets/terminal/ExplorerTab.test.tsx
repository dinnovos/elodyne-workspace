import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./filesApi", () => ({ fetchTree: vi.fn(), fetchProjectFile: vi.fn(), searchTree: vi.fn() }));
vi.mock("../sources/api", () => ({ fetchProject: vi.fn(), addDocumentsFolder: vi.fn(), uploadSource: vi.fn() }));

import { advance, flush } from "../history/testing";
import { ExplorerTab } from "./ExplorerTab";
import * as api from "./filesApi";
import type { TreeEntry, TreeListing } from "./filesApi";
import { addDocumentsFolder, fetchProject, uploadSource } from "../sources/api";
import { HttpError } from "../../lib/api/client";
import type { Project } from "../../lib/types/project";

const fetchTree = vi.mocked(api.fetchTree);
const searchTree = vi.mocked(api.searchTree);
const project = vi.mocked(fetchProject);
const addFolder = vi.mocked(addDocumentsFolder);
const upload = vi.mocked(uploadSource);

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
  searchTree.mockReset();
  addFolder.mockReset();
  upload.mockReset();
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

  it("tells what was unfolded, so the session can remember it", async () => {
    const onExpandedChange = vi.fn();
    render(<ExplorerTab projectId="p1" onOpen={vi.fn()} memory={{ scope: "s1", onExpandedChange }} />);
    await settle();
    fireEvent.click(screen.getByRole("treeitem", { name: "docs" }));
    await settle();
    expect(onExpandedChange).toHaveBeenLastCalledWith(["main|", "main|docs"]);
  });

  it("starts from the folders the session left unfolded, parents first, and drops one that is gone", async () => {
    const onExpandedChange = vi.fn();
    fetchTree.mockImplementation(async (_p, root, path) => {
      if (root === "main" && path === "") return listing([entry("docs", "dir"), entry("src", "dir")]);
      if (root === "main" && path === "docs") return listing([entry("plan.md", "file")]);
      throw new HttpError("ya no existe", 404);
    });
    render(<ExplorerTab projectId="p1" onOpen={vi.fn()} memory={{ scope: "s1", expanded: ["main|docs", "main|", "main|src", "main|borrada/x"], onExpandedChange }} />);
    await settle();
    expect(screen.getByRole("treeitem", { name: "plan.md" })).toBeTruthy();
    expect(screen.getByRole("treeitem", { name: "src" }).getAttribute("aria-expanded")).not.toBe("true");
    expect(screen.queryByText(/No pude leer esta carpeta/)).toBeNull();
    expect(onExpandedChange).toHaveBeenLastCalledWith(["main|docs", "main|"]);
  });

  it("unfolds the folders above the file on screen and marks its row", async () => {
    render(<ExplorerTab projectId="p1" onOpen={vi.fn()} active={{ root: "main", path: "docs/plan.md" }} memory={{ scope: "s1", expanded: [], onExpandedChange: vi.fn() }} />);
    await settle();
    const row = screen.getByRole("treeitem", { name: "plan.md" });
    expect(row.className).toContain("ex-row--active");
    expect(screen.getByRole("treeitem", { name: "README.md" }).className).not.toContain("ex-row--active");
  });

  it("shows a folder that only holds another folder as one row", async () => {
    fetchTree.mockImplementation(async (_p, _r, path) => {
      if (path === "") return listing([entry("src", "dir")]);
      if (path === "src") return listing([entry("app", "dir")]);
      if (path === "src/app") return listing([entry("main.ts", "file")]);
      return listing([]);
    });
    const onOpen = await open();
    fireEvent.click(screen.getByRole("treeitem", { name: "src" }));
    await settle();
    expect(screen.getByRole("treeitem", { name: "src/app" })).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: "app" })).toBeNull();
    fireEvent.click(screen.getByRole("treeitem", { name: "main.ts" }));
    expect(onOpen).toHaveBeenCalledWith({ root: "main", path: "src/app/main.ts" });
  });

  it("searches by name in every folder after a pause, and replaces the tree with the hits", async () => {
    searchTree.mockImplementation(async (_p, root) =>
      root === "main"
        ? { hits: [{ path: "docs/plan.md", name: "plan.md", kind: "file", viewable: true }, { path: "docs", name: "docs", kind: "dir", viewable: false }], truncated: false }
        : { hits: [], truncated: false });
    const onOpen = await open();
    fireEvent.change(screen.getByRole("textbox", { name: "Buscar archivos por nombre" }), { target: { value: "pla" } });
    await advance(100);
    expect(searchTree).not.toHaveBeenCalled();
    await advance(200);
    await settle();
    expect(searchTree).toHaveBeenCalledWith("p1", "main", "pla");
    expect(searchTree).toHaveBeenCalledWith("p1", "notas", "pla");
    expect(screen.getByRole("list", { name: "Resultados de la búsqueda" })).toBeTruthy();
    expect(screen.getByRole("tree", { hidden: true }).hasAttribute("hidden")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /plan\.md/ }));
    expect(onOpen).toHaveBeenCalledWith({ root: "main", path: "docs/plan.md" });
  });

  it("shows a folder that was picked in the tree and goes back to it, and Esc clears the search", async () => {
    searchTree.mockImplementation(async (_p, root) =>
      root === "main" ? { hits: [{ path: "docs", name: "docs", kind: "dir", viewable: false }], truncated: true } : { hits: [], truncated: false });
    await open();
    const box = screen.getByRole("textbox", { name: "Buscar archivos por nombre" });
    fireEvent.change(box, { target: { value: "doc" } });
    await advance(300);
    await settle();
    expect(screen.getByText(/Hay más resultados/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole("list", { name: "Resultados de la búsqueda" })).getByRole("button"));
    await settle();
    expect((box as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("treeitem", { name: "docs" }).className).toContain("ex-row--active");
    fireEvent.change(box, { target: { value: "x" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect((box as HTMLInputElement).value).toBe("");
  });

  it("says when nothing matches and when the search failed", async () => {
    searchTree.mockResolvedValue({ hits: [], truncated: false });
    await open();
    const box = screen.getByRole("textbox", { name: "Buscar archivos por nombre" });
    fireEvent.change(box, { target: { value: "zzz" } });
    await advance(300);
    await settle();
    expect(screen.getByText("No hay archivos ni carpetas con ese nombre.")).toBeTruthy();
    searchTree.mockRejectedValue(new Error("sin servidor"));
    fireEvent.change(box, { target: { value: "zzzz" } });
    await advance(300);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("sin servidor");
  });

  it("adds a documents folder by its path and reads the project's folders again", async () => {
    addFolder.mockResolvedValue({});
    await open();
    const reads = project.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Añadir carpeta de documentos" }));
    fireEvent.change(screen.getByLabelText("Ruta de la carpeta"), { target: { value: "d:/reuniones" } });
    fireEvent.click(screen.getByRole("button", { name: "Añadir" }));
    await settle();
    expect(addFolder).toHaveBeenCalledWith("p1", "d:/reuniones");
    expect(project.mock.calls.length).toBeGreaterThan(reads);
  });

  it("tells why a folder could not be added", async () => {
    addFolder.mockRejectedValue(new Error("esa carpeta parece un repositorio"));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Añadir carpeta de documentos" }));
    fireEvent.change(screen.getByLabelText("Ruta de la carpeta"), { target: { value: "d:/codigo" } });
    fireEvent.click(screen.getByRole("button", { name: "Añadir" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("parece un repositorio");
  });

  it("copies a file dropped on a documents folder as a source, and reads the folder again", async () => {
    upload.mockResolvedValue({ entity: { id: "e1" } } as never);
    await open();
    const file = new File(["# nota"], "nota.md", { type: "text/markdown" });
    const before = fetchTree.mock.calls.length;
    fireEvent.drop(screen.getByRole("treeitem", { name: "notas" }), { dataTransfer: { types: ["Files"], files: [file] } });
    await settle();
    expect(upload).toHaveBeenCalledWith("p1", "notas", file, "document");
    expect(screen.getByText("1 archivo guardado como fuente.")).toBeTruthy();
    expect(fetchTree.mock.calls.length).toBeGreaterThan(before);
  });

  it("refuses a file dropped on the code folder and saves nothing", async () => {
    await open();
    const file = new File(["x"], "nota.md", { type: "text/markdown" });
    fireEvent.drop(screen.getByRole("treeitem", { name: "main" }), { dataTransfer: { types: ["Files"], files: [file] } });
    await settle();
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Solo se pueden soltar archivos en las carpetas de documentos");
  });

  it("keeps the unfolded folders when a read failed for a reason that may pass", async () => {
    const onExpandedChange = vi.fn();
    fetchTree.mockImplementation(async (_p, _r, path) => {
      if (path === "") return listing([entry("docs", "dir")]);
      throw new Error("sin servidor");
    });
    render(<ExplorerTab projectId="p1" onOpen={vi.fn()} memory={{ scope: "s1", expanded: ["main|", "main|docs"], onExpandedChange }} />);
    await settle();
    expect(onExpandedChange).not.toHaveBeenCalled();
  });

  it("shows a merged folder that was picked in the search", async () => {
    fetchTree.mockImplementation(async (_p, _r, path) => {
      if (path === "") return listing([entry("src", "dir")]);
      if (path === "src") return listing([entry("app", "dir")]);
      return listing([entry("main.ts", "file")]);
    });
    searchTree.mockImplementation(async (_p, root) =>
      root === "main" ? { hits: [{ path: "src/app", name: "app", kind: "dir", viewable: false }], truncated: false } : { hits: [], truncated: false });
    await open();
    const box = screen.getByRole("textbox", { name: "Buscar archivos por nombre" });
    fireEvent.change(box, { target: { value: "app" } });
    await advance(300);
    await settle();
    fireEvent.click(within(screen.getByRole("list", { name: "Resultados de la búsqueda" })).getByRole("button"));
    await settle();
    expect(screen.getByRole("treeitem", { name: "src/app" }).className).toContain("ex-row--active");
  });

  it("leaves Enter on a button inside the tree to the button", async () => {
    fetchTree.mockImplementation(async (_p, _r, path) => {
      if (path === "") return listing([entry("docs", "dir")]);
      throw new Error("no se pudo leer");
    });
    const onOpen = await open();
    fireEvent.click(screen.getByRole("treeitem", { name: "docs" }));
    await settle();
    const retry = screen.getByRole("button", { name: "Reintentar" });
    fireEvent.keyDown(retry, { key: "Enter" });
    expect(screen.getByRole("treeitem", { name: "docs" }).getAttribute("aria-expanded")).toBe("true");
    expect(onOpen).not.toHaveBeenCalled();
  });
});
