// Types and calls of the Sources widget (routes in elodyne-core/src/routes/sources.rs).

import { apiGet, apiPost, apiPostBinary } from "../../lib/api/client";
import type { Project } from "../../lib/types/project";
import type { Entity } from "../history/api";

export interface SourceItem {
  entity: Entity;
  /** How many things (decisions, tasks...) came out of it: zero means it is still to be analysed. */
  derived: number;
}

export interface SourceList {
  sources: SourceItem[];
  /** The largest file the server takes, in bytes. */
  max_bytes: number;
}

export interface UploadedSource {
  entity: Entity;
  file: { root: string; name: string; bytes: number; hash: string };
}

const project = (id: string) => `/api/v1/projects/${encodeURIComponent(id)}`;

export function fetchSources(projectId: string): Promise<SourceList> {
  return apiGet<SourceList>(`${project(projectId)}/sources`);
}

export function fetchProject(projectId: string): Promise<Project> {
  return apiGet<Project>(project(projectId));
}

/** Registers a folder of the project that holds documents. */
export function addDocumentsFolder(projectId: string, path: string): Promise<unknown> {
  return apiPost(`${project(projectId)}/roots`, { path, role: "documents" });
}

/** Copies a text file into one of the project's documents folders and saves it as a source. */
export function uploadSource(projectId: string, root: string, file: File, subtype: string): Promise<UploadedSource> {
  const query = new URLSearchParams({ root, name: file.name, subtype });
  return apiPostBinary<UploadedSource>(`${project(projectId)}/sources?${query.toString()}`, file, "text/plain");
}
