// Calls of the Diagrams widget. A diagram is an entity of kind `diagram`: the list is the project's search
// narrowed to that kind (no text of the spec comes with it) and the spec is read on its own when one is opened.

import { apiGet } from "../../lib/api/client";
import type { Entity } from "../history/api";

/** The most diagrams one list shows (the server's own cap for a search). */
const DIAGRAMS_LIMIT = 50;
const DIAGRAM_KIND = "diagram";

export interface DiagramList {
  items: Entity[];
  /** There were more than it shows. */
  truncated: boolean;
}

export function fetchDiagrams(projectId: string): Promise<DiagramList> {
  return apiGet<DiagramList>(`/api/v1/projects/${encodeURIComponent(projectId)}/entities`, {
    kind: DIAGRAM_KIND,
    limit: String(DIAGRAMS_LIMIT),
  });
}

/** What the list says about a diagram, read from the counts the server keeps in `fields`. */
export function stepCount(entity: Entity): number {
  const n = entity.fields.nodes;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}
