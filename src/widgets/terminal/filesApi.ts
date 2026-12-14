// The project's files over the sidecar's REST: what a conversation touched, and a file's bytes.

import { apiGet, apiGetBlob } from "../../lib/api/client";

/** The strongest thing the conversation did to a file. */
export type FileChange = "read" | "edited" | "created";

export interface TouchedFile {
  /** The id of the project folder the file is in. */
  root: string;
  /** Where it is inside that folder, with `/`. */
  path: string;
  change: FileChange;
  /** It is still there. */
  exists: boolean;
  /** The viewer can show its type. */
  viewable: boolean;
}

export function fetchTouchedFiles(projectId: string, session: string): Promise<TouchedFile[]> {
  return apiGet<{ items: TouchedFile[] }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(session)}/touched-files`,
  ).then(answer => answer.items);
}

/** A file of one of the project's folders. A fetch, not a link: it carries the app's origin like every other call. */
export function fetchProjectFile(projectId: string, root: string, path: string): Promise<Blob> {
  const query = new URLSearchParams({ root, path });
  return apiGetBlob(`/api/v1/projects/${encodeURIComponent(projectId)}/files?${query.toString()}`);
}
