// What the explorer's tree reads, one folder at a time, in the shape the tree library asks for. Plain code, no React.

import type { ProjectRoot } from "../../lib/types/project";
import type { TreeEntry, TreeListing } from "./filesApi";

/** The invisible node above the project's folders. */
export const ROOT_ID = "root";
const ID_SEPARATOR = "|";

/** A folder or file of the project, or the invisible root. */
export interface TreeNode {
  id: string;
  name: string;
  dir: boolean;
  /** The id of the project folder it is in; empty for the invisible root. */
  root: string;
  /** Where it is inside that folder, with `/`; empty for the folder itself. */
  path: string;
  viewable: boolean;
}

/** What the placeholder shows while an item's data loads (the library needs one or it reads `null`). */
export const LOADING_NODE: TreeNode = { id: "", name: "…", dir: false, root: "", path: "", viewable: false };

export function nodeId(root: string, path: string): string {
  return `${root}${ID_SEPARATOR}${path}`;
}

function joinPath(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

/** How a folder that was read turned out; the rows under it say so. */
export interface FolderInfo {
  error: string | null;
  empty: boolean;
  truncated: boolean;
}

export type ReadTree = (root: string, path: string) => Promise<TreeListing>;

export class TreeSource {
  private readonly nodes = new Map<string, TreeNode>();
  private readonly top: string[];

  constructor(
    roots: readonly ProjectRoot[],
    private readonly read: ReadTree,
    private readonly onFolder: (id: string, info: FolderInfo) => void,
  ) {
    this.nodes.set(ROOT_ID, { id: ROOT_ID, name: "", dir: true, root: "", path: "", viewable: false });
    this.top = roots.map(r => {
      const id = nodeId(r.id, "");
      this.nodes.set(id, { id, name: r.label, dir: true, root: r.id, path: "", viewable: false });
      return id;
    });
  }

  /** The node of an id the tree already knows; the placeholder otherwise. */
  item(id: string): TreeNode {
    return this.nodes.get(id) ?? LOADING_NODE;
  }

  /** The ids of a folder's children, read from the server. A failure is told to `onFolder`, never thrown. */
  async children(id: string): Promise<string[]> {
    if (id === ROOT_ID) return this.top;
    const folder = this.nodes.get(id);
    if (!folder || !folder.dir) return [];
    try {
      const listing = await this.read(folder.root, folder.path);
      const ids = listing.entries.map(entry => this.remember(folder, entry));
      this.onFolder(id, { error: null, empty: ids.length === 0, truncated: listing.truncated });
      return ids;
    } catch (e: unknown) {
      this.onFolder(id, { error: e instanceof Error ? e.message : String(e), empty: false, truncated: false });
      return [];
    }
  }

  private remember(folder: TreeNode, entry: TreeEntry): string {
    const path = joinPath(folder.path, entry.name);
    const id = nodeId(folder.root, path);
    this.nodes.set(id, { id, name: entry.name, dir: entry.kind === "dir", root: folder.root, path, viewable: entry.viewable });
    return id;
  }
}
