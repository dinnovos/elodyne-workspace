// The project's files over the sidecar's REST: one folder of the tree, and a file's bytes.

import { apiGet, apiGetBlob } from "../../lib/api/client";

/** One child of a folder, as the explorer shows it. */
export interface TreeEntry {
  name: string;
  kind: "dir" | "file";
  /** Bytes; 0 for a folder. */
  size: number;
  /** The viewer can show its type. */
  viewable: boolean;
  /** The manual save accepts its type. */
  editable: boolean;
}

export interface TreeListing {
  entries: TreeEntry[];
  /** There were more entries than were listed. */
  truncated: boolean;
}

/** The direct children of `path` inside the project folder `root` (`""` is the folder itself). */
export function fetchTree(projectId: string, root: string, path: string): Promise<TreeListing> {
  const query = new URLSearchParams({ root, path });
  return apiGet<TreeListing>(`/api/v1/projects/${encodeURIComponent(projectId)}/tree?${query.toString()}`);
}

/** A file of one of the project's folders. A fetch, not a link: it carries the app's origin like every other call. */
export function fetchProjectFile(projectId: string, root: string, path: string): Promise<Blob> {
  const query = new URLSearchParams({ root, path });
  return apiGetBlob(`/api/v1/projects/${encodeURIComponent(projectId)}/files?${query.toString()}`);
}
