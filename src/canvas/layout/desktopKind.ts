import type { CanvasTab } from "./types";

/**
 * The three kinds of desktop:
 * - `main`: the hub for working on several projects at once (home of the Projects widget).
 *   There is exactly one and it can never be closed.
 * - `free`: not tied to a project; for anything outside code (a family budget, say).
 * - `project`: bound to one project; offers only what is useful inside a project.
 */
export type DesktopKind = "main" | "free" | "project";

/** Id of the main desktop. The one place that decides which desktop is the main one. */
export const MAIN_CANVAS_ID = "main";

/** Id the main desktop had before it was named: layouts saved by older versions use it. */
const LEGACY_MAIN_CANVAS_ID = "canvas-1";

export const MAIN_CANVAS_LABEL = "Principal";

export function desktopKind(canvas: Pick<CanvasTab, "id" | "projectId">): DesktopKind {
  if (canvas.id === MAIN_CANVAS_ID) return "main";
  return canvas.projectId ? "project" : "free";
}

export function emptyCanvas(id: string, label: string): CanvasTab {
  return { id, label, widgets: [], viewport: { x: 0, y: 0, zoom: 1 }, maxZ: 10 };
}

/**
 * Makes a saved list of desktops satisfy the rule "the main desktop always exists, is the
 * first tab and is never hidden". It is idempotent: a list that already satisfies it comes
 * back unchanged in content.
 *
 * - An older layout's first desktop (`canvas-1`) becomes `main`, keeping its widgets, label
 *   and background; the active desktop follows the rename.
 * - Without either, an empty main desktop is created.
 * - If both exist, `main` wins and the old one stays as an ordinary free desktop.
 */
export function withMainDesktop(
  canvases: CanvasTab[],
  activeCanvasId: string | undefined,
): { canvases: CanvasTab[]; activeCanvasId: string | undefined } {
  const hasMain = canvases.some(c => c.id === MAIN_CANVAS_ID);
  const legacy = hasMain ? undefined : canvases.find(c => c.id === LEGACY_MAIN_CANVAS_ID && !c.projectId);

  const renamed = legacy
    ? canvases.map(c => (c === legacy ? { ...c, id: MAIN_CANVAS_ID } : c))
    : canvases;
  const nextActive = legacy && activeCanvasId === LEGACY_MAIN_CANVAS_ID ? MAIN_CANVAS_ID : activeCanvasId;

  const main = renamed.find(c => c.id === MAIN_CANVAS_ID)
    ?? emptyCanvas(MAIN_CANVAS_ID, MAIN_CANVAS_LABEL);
  const rest = renamed.filter(c => c.id !== MAIN_CANVAS_ID);
  return { canvases: [{ ...main, hidden: false }, ...rest], activeCanvasId: nextActive };
}
