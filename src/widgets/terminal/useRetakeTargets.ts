// The terminals of the desktop on screen where an item of `projectId` can be taken up: the ones of
// that project that are mounted. A terminal of another project is left out: Claude there would be
// working in a different folder.

import { useDesktopStore } from "../../canvas/layout/store";
import { hasTerminalTyper } from "./terminalTypers";
import { projectFrom } from "./projectFrom";

export interface RetakeTarget {
  id: string;
  label: string;
}

export function useRetakeTargets(projectId: string | null): RetakeTarget[] {
  const widgets = useDesktopStore(s => s.widgets);
  const desktopProjectId = useDesktopStore(s => s.canvases.find(c => c.id === s.activeCanvasId)?.projectId ?? null);
  if (!projectId) return [];
  const mine = widgets.filter(w => w.type === "terminal" && (projectFrom(w.config) ?? desktopProjectId) === projectId && hasTerminalTyper(w.id));
  return mine.map((w, i) => ({ id: w.id, label: mine.length === 1 ? "Terminal" : `Terminal ${i + 1}` }));
}
