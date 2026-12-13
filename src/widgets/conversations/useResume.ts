// Resuming a conversation always opens a NEW terminal that continues it: a terminal that is already
// in use may be in the middle of something. Shared by the conversations widget, the History and the
// "Proyectos" widget (which also opens fresh sessions, for a project that is not the desktop's).

import { useCallback, useRef } from "react";
import { registry } from "../../canvas/registry/registry";
import { useDesktopStore } from "../../canvas/layout/store";

/** Where the terminal appears: near the middle, a little off each time. */
const TERMINAL_OFFSET_STEP = 28;
const TERMINAL_OFFSET_CYCLE = 6;

export interface TerminalRequest {
  /** The project whose folder the shell opens in; omitted, the desktop's own project is used. */
  projectId?: string;
  /** A Claude Code conversation to continue; omitted, the terminal starts a plain shell. */
  sessionId?: string;
  /** Continue the conversation as a copy. */
  fork?: boolean;
}

export function useOpenTerminal(): (request: TerminalRequest) => void {
  const addWidget = useDesktopStore(s => s.addWidget);
  const opened = useRef(0);
  return useCallback((request: TerminalRequest) => {
    const size = registry.get("terminal")?.defaultSize ?? [1100, 600];
    const shift = (opened.current++ % TERMINAL_OFFSET_CYCLE) * TERMINAL_OFFSET_STEP;
    // The base is kept on screen first, so a window narrower than the terminal still offsets each one.
    const x = Math.max(40, Math.round((window.innerWidth - size[0]) / 2)) + shift;
    const y = Math.max(40, Math.round((window.innerHeight - size[1]) / 2)) + shift;
    const config: Record<string, unknown> = {};
    if (request.projectId) config.projectId = request.projectId;
    if (request.sessionId) {
      config.resumeSessionId = request.sessionId;
      config.resumeFork = request.fork === true;
    }
    addWidget("terminal", [x, y], size, config);
  }, [addWidget]);
}

export function useResume(): (sessionId: string, fork: boolean) => void {
  const open = useOpenTerminal();
  return useCallback((sessionId: string, fork: boolean) => open({ sessionId, fork }), [open]);
}
