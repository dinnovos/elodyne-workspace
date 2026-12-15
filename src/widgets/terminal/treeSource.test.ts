import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../../lib/api/client";
import type { ProjectRoot } from "../../lib/types/project";
import type { TreeEntry, TreeListing } from "./filesApi";
import { COMPACT_CHAIN_LIMIT, idDepth, LOADING_NODE, nodeId, ROOT_ID, TreeSource } from "./treeSource";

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

  it("merges a folder that only holds a folder into one row, and its children hang from the innermost", async () => {
    const { tree, read } = source();
    read.mockResolvedValueOnce(listing([entry("src", "dir")]));
    const [src] = await tree.children(nodeId("main", ""));
    read.mockResolvedValueOnce(listing([entry("app", "dir")])).mockResolvedValueOnce(listing([entry("a.ts", "file"), entry("b.ts", "file")]));
    const ids = await tree.children(src);
    expect(tree.item(src)).toMatchObject({ name: "src/app", path: "src/app" });
    expect(ids).toEqual([nodeId("main", "src/app/a.ts"), nodeId("main", "src/app/b.ts")]);
  });

  it("does not merge a folder with several entries, a project folder or a cut listing", async () => {
    const { tree, read } = source();
    read.mockResolvedValueOnce(listing([entry("one", "dir"), entry("two", "dir")]));
    const [one] = await tree.children(nodeId("main", ""));
    read.mockResolvedValueOnce(listing([entry("x", "dir"), entry("y.md", "file")]));
    await tree.children(one);
    expect(tree.item(one).name).toBe("one");
    read.mockResolvedValueOnce(listing([entry("solo", "dir")], true));
    await tree.children(nodeId("notas", ""));
    expect(tree.item(nodeId("notas", "")).name).toBe("Notas");
  });

  it("stops merging after a bounded number of levels", async () => {
    const { tree, read } = source();
    read.mockResolvedValueOnce(listing([entry("d0", "dir")]));
    const [d0] = await tree.children(nodeId("main", ""));
    read.mockImplementation(async () => listing([entry("d", "dir")]));
    await tree.children(d0);
    expect(tree.item(d0).name.split("/").length).toBe(COMPACT_CHAIN_LIMIT + 1);
  });

  it("knows which ids it has met, which folders failed to read, and how deep an id is", async () => {
    const { tree, read } = source();
    expect(tree.knows(nodeId("main", ""))).toBe(true);
    expect(tree.knows(nodeId("main", "docs"))).toBe(false);
    read.mockRejectedValueOnce(new Error("no"));
    await tree.children(nodeId("main", ""));
    expect(tree.failedToRead(nodeId("main", ""))).toBe(true);
    read.mockResolvedValueOnce(listing([]));
    await tree.children(nodeId("main", ""));
    expect(tree.failedToRead(nodeId("main", ""))).toBe(false);
    expect([idDepth("main|"), idDepth("main|a"), idDepth("main|a/b/c")]).toEqual([0, 1, 3]);
  });

  it("reads a merged folder from its own start again: what appears beside the inner folder shows up", async () => {
    const { tree, read } = source();
    read.mockResolvedValueOnce(listing([entry("a", "dir")]));
    const [a] = await tree.children(nodeId("main", ""));
    read.mockResolvedValueOnce(listing([entry("b", "dir")])).mockResolvedValueOnce(listing([entry("x.md", "file")]));
    await tree.children(a);
    expect(tree.item(a).name).toBe("a/b");
    read.mockResolvedValueOnce(listing([entry("b", "dir"), entry("c", "dir")]));
    const again = await tree.children(a);
    expect(read).toHaveBeenLastCalledWith("main", "a");
    expect(again).toEqual([nodeId("main", "a/b"), nodeId("main", "a/c")]);
    expect(tree.item(a)).toMatchObject({ name: "a", path: "a" });
  });

  it("tells a folder that is gone from a failure that may pass", async () => {
    const { tree, read } = source();
    read.mockResolvedValueOnce(listing([entry("a", "dir"), entry("z", "dir")]));
    const [a, z] = await tree.children(nodeId("main", ""));
    read.mockRejectedValueOnce(new HttpError("no está", 404));
    await tree.children(a);
    read.mockRejectedValueOnce(new Error("sin servidor"));
    await tree.children(z);
    expect([tree.isGone(a), tree.isGone(z)]).toEqual([true, false]);
    expect([tree.failedToRead(a), tree.failedToRead(z)]).toEqual([true, true]);
  });
});
