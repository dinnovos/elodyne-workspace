// What the explorer's tree reads, one folder at a time, in the shape the tree library asks for. Plain code, no React.

import { HttpError } from "../../lib/api/client";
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

/** How many folders deep an id is (a project folder itself is 0): what orders unfolding a saved list, parents first. */
export function idDepth(id: string): number {
  const path = id.slice(id.indexOf(ID_SEPARATOR) + 1);
  return path === "" ? 0 : path.split("/").length;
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

/** Folders that hold nothing but one folder are shown as one row ("a/b/c"); this many levels at most. */
export const COMPACT_CHAIN_LIMIT = 8;
const NAME_JOIN = "/";
/** Answers that say the folder is not there any more: not found, refused path, not a folder. */
const GONE_STATUSES: ReadonlySet<number> = new Set([400, 404, 422]);

export type ReadTree = (root: string, path: string) => Promise<TreeListing>;

export class TreeSource {
  private readonly nodes = new Map<string, TreeNode>();
  private readonly top: string[];
  private readonly failed = new Set<string>();
  private readonly gone = new Set<string>();
  /** What a folder was before it was merged with the ones inside it, so every read starts from there. */
  private readonly bases = new Map<string, { name: string; path: string }>();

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

  /** Whether the tree has met this id (a folder is only known once the one above it was read). */
  knows(id: string): boolean {
    return this.nodes.has(id);
  }

  /** Whether the last read of this folder failed, for whatever reason. */
  failedToRead(id: string): boolean {
    return this.failed.has(id);
  }

  /** Whether the last read found the folder gone (or no longer a folder), as opposed to a failure that may pass. */
  isGone(id: string): boolean {
    return this.gone.has(id);
  }

  /**
   * The ids of a folder's children, read from the server. A failure is told to `onFolder`, never thrown.
   * A folder whose only entry is another folder is merged with it: it takes the name "a/b" and its children
   * are the inner folder's (its `path` moves down to the innermost, its id stays).
   */
  async children(id: string): Promise<string[]> {
    if (id === ROOT_ID) return this.top;
    const folder = this.nodes.get(id);
    if (!folder || !folder.dir) return [];
    this.gone.delete(id);
    this.failed.delete(id);
    const base = this.bases.get(id) ?? { name: folder.name, path: folder.path };
    this.bases.set(id, base);
    folder.name = base.name;
    folder.path = base.path;
    try {
      let listing = await this.read(folder.root, folder.path);
      for (let depth = 0; depth < COMPACT_CHAIN_LIMIT && folder.path !== "" && listing.entries.length === 1 && listing.entries[0].kind === "dir" && !listing.truncated; depth++) {
        const only = listing.entries[0];
        const inner = await this.read(folder.root, joinPath(folder.path, only.name));
        folder.name = `${folder.name}${NAME_JOIN}${only.name}`;
        folder.path = joinPath(folder.path, only.name);
        listing = inner;
      }
      const ids = listing.entries.map(entry => this.remember(folder, entry));
      this.onFolder(id, { error: null, empty: ids.length === 0, truncated: listing.truncated });
      return ids;
    } catch (e: unknown) {
      this.failed.add(id);
      if (e instanceof HttpError && GONE_STATUSES.has(e.status)) this.gone.add(id);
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
