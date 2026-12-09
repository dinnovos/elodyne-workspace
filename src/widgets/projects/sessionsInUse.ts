// Which conversations already have a terminal, and on which desktop. A conversation can only be
// continued from one terminal at a time (two `claude --resume` on the same file would write over
// each other), so the "Proyectos" widget offers to go to that terminal instead of opening another.
// A terminal that continues a conversation as a copy does not count: it writes to a new one.
// Only terminals opened to continue a conversation are known: a conversation started by typing
// `claude` inside a plain terminal is not recorded in the layout.

import type { CanvasTab } from "../../canvas/layout/types";
import { resumeFrom } from "../terminal/useTerminal";

export interface SessionInUse {
  canvasId: string;
  canvasLabel: string;
  widgetId: string;
}

export function sessionsInUse(canvases: CanvasTab[]): Map<string, SessionInUse> {
  const found = new Map<string, SessionInUse>();
  for (const canvas of canvases) {
    for (const widget of canvas.widgets) {
      if (widget.type !== "terminal") continue;
      const resume = resumeFrom(widget.config);
      if (resume && !resume.fork && !found.has(resume.id)) {
        found.set(resume.id, { canvasId: canvas.id, canvasLabel: canvas.label, widgetId: widget.id });
      }
    }
  }
  return found;
}
