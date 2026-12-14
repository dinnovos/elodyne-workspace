import { describe, expect, it, vi } from "vitest";
import type { ProjectRoot } from "../../lib/types/project";
import type { TreeEntry, TreeListing } from "./filesApi";
import { LOADING_NODE, nodeId, ROOT_ID, TreeSource } from "./treeSource";

const root = (id: string, label: string, role: ProjectRoot["role"] = "primary"): ProjectRoot =>
  ({ id, path: `d:/${id}`, label, role, index_documents: false, exclude: [] });
const entry = (name: string, kind: TreeEntry["kind"], over: Partial<TreeEntry> = {}): TreeEntry =>
  ({ name, kind, size: 0, viewable: kind === "file", editable: false, ...over });
const listing = (entries: TreeEntry[], truncated = false): TreeListing => ({ entries, truncated });

function source(read = vi.fn<(root: string, path: string) => Promise<TreeListing>>()) {
  const onFolder = vi.fn();
  return { read, onFolder, tree: new TreeSource([root("main", "albi"), root("notas", "Notas", "documents")], read, onFolder) };
}

describe("TreeSource", () => {
  it("has the project's folders as the first level and reads nothing for them", async () => {
    const { tree, read } = source();
    expect(await tree.children(ROOT_ID)).toEqual([nodeId("main", ""), nodeId("notas", "")]);
    expect(tree.item(nodeId("notas", ""))).toMatchObject({ name: "Notas", dir: true, root: "notas", path: "" });
    expect(read).not.toHaveBeenCalled();
  });

  it("reads a folder with its own folder id and path, and places its entries under it", async () => {
    const { tree, read, onFolder } = source();
    read.mockResolvedValueOnce(listing([entry("docs", "dir"), entry("README.md", "file")]));
    const ids = await tree.children(nodeId("main", ""));
    expect(read).toHaveBeenCalledWith("main", "");
    expect(ids).toEqual([nodeId("main", "docs"), nodeId("main", "README.md")]);
    expect(tree.item(ids[0])).toMatchObject({ name: "docs", dir: true, path: "docs" });
    expect(onFolder).toHaveBeenCalledWith(nodeId("main", ""), { error: null, empty: false, truncated: false });

    read.mockResolvedValueOnce(listing([entry("plan.md", "file")]));
    const inner = await tree.children(nodeId("main", "docs"));
    expect(read).toHaveBeenLastCalledWith("main", "docs");
    expect(tree.item(inner[0])).toMatchObject({ name: "plan.md", dir: false, root: "main", path: "docs/plan.md", viewable: true });
  });

  it("keeps the same path in two folders apart", async () => {
    const { tree, read } = source();
    read.mockResolvedValue(listing([entry("a.md", "file")]));
    const [a] = await tree.children(nodeId("main", ""));
    const [b] = await tree.children(nodeId("notas", ""));
    expect(a).not.toBe(b);
    expect([tree.item(a).root, tree.item(b).root]).toEqual(["main", "notas"]);
  });

  it("says when a folder is empty or was cut", async () => {
    const { tree, read, onFolder } = source();
    read.mockResolvedValueOnce(listing([]));
    await tree.children(nodeId("main", ""));
    expect(onFolder).toHaveBeenLastCalledWith(nodeId("main", ""), { error: null, empty: true, truncated: false });
    read.mockResolvedValueOnce(listing([entry("a.md", "file")], true));
    await tree.children(nodeId("notas", ""));
    expect(onFolder).toHaveBeenLastCalledWith(nodeId("notas", ""), { error: null, empty: false, truncated: true });
  });

  it("turns a failed read into a note, never a throw, and reads again when asked", async () => {
    const { tree, read, onFolder } = source();
    read.mockRejectedValueOnce(new Error("la carpeta ya no está"));
    expect(await tree.children(nodeId("main", ""))).toEqual([]);
    expect(onFolder).toHaveBeenLastCalledWith(nodeId("main", ""), { error: "la carpeta ya no está", empty: false, truncated: false });
    read.mockResolvedValueOnce(listing([entry("a.md", "file")]));
    expect(await tree.children(nodeId("main", ""))).toHaveLength(1);
  });

  it("answers the placeholder for an id it does not know, and no children for a file or an unknown id", async () => {
    const { tree, read } = source();
    expect(tree.item("nada|x")).toBe(LOADING_NODE);
    read.mockResolvedValueOnce(listing([entry("a.md", "file")]));
    const [file] = await tree.children(nodeId("main", ""));
    expect(await tree.children(file)).toEqual([]);
    expect(await tree.children("nada|x")).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
