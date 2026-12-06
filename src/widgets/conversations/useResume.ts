// Resuming a conversation always opens a NEW terminal that continues it: a terminal that is already
// in use may be in the middle of something. Shared by the conversations widget and the History.

import { useCallback, useRef } from "react";
import { registry } from "../../canvas/registry/registry";
import { useDesktopStore } from "../../canvas/layout/store";

/** Where the terminal appears: near the middle, a little off each time. */
const TERMINAL_OFFSET_STEP = 28;
const TERMINAL_OFFSET_CYCLE = 6;

export function useResume(): (sessionId: string, fork: boolean) => void {
  const addWidget = useDesktopStore(s => s.addWidget);
  const opened = useRef(0);
  return useCallback((sessionId: string, fork: boolean) => {
    const size = registry.get("terminal")?.defaultSize ?? [790, 460];
    const shift = (opened.current++ % TERMINAL_OFFSET_CYCLE) * TERMINAL_OFFSET_STEP;
    const x = Math.max(40, Math.round((window.innerWidth - size[0]) / 2) + shift);
    const y = Math.max(40, Math.round((window.innerHeight - size[1]) / 2) + shift);
    addWidget("terminal", [x, y], size, { resumeSessionId: sessionId, resumeFork: fork });
  }, [addWidget]);
}
