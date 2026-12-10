// Which way the relations graph is drawn: flat (SVG) or in 3D (WebGL). The person's choice is
// remembered on this machine; without WebGL only the flat one exists.

export type GraphMode = "2d" | "3d";

export const GRAPH_MODE_KEY = "elodyne:graph-mode";

/** What was chosen last time, if anything readable is stored (storage may be blocked or hold something else). */
export function savedMode(): GraphMode | null {
  try {
    const value = localStorage.getItem(GRAPH_MODE_KEY);
    return value === "2d" || value === "3d" ? value : null;
  } catch {
    return null;
  }
}

export function saveMode(mode: GraphMode): void {
  try {
    localStorage.setItem(GRAPH_MODE_KEY, mode);
  } catch {
    // The choice just is not remembered.
  }
}

/** The saved choice, 3D when nothing was chosen, and always flat where 3D cannot be drawn. */
export function initialMode(canDraw3d: boolean): GraphMode {
  if (!canDraw3d) return "2d";
  return savedMode() ?? "3d";
}
