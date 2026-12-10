// What a screen reader is told apart from the selection: a notice that stays in a live region for a
// while. The region is emptied for a moment before each notice, so the same words said twice are
// read twice (a live region only speaks when its text changes).

import { useCallback, useEffect, useRef, useState } from "react";

/** How long a notice stays. */
export const ANNOUNCE_MS = 8000;
/** The pause between emptying the region and filling it again. */
export const REREAD_GAP_MS = 120;

export function useAnnouncement(): [string, (text: string) => void] {
  const [text, setText] = useState("");
  const timers = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    timers.current.forEach(id => window.clearTimeout(id));
    timers.current = [];
  }, []);

  const announce = useCallback((next: string) => {
    clearTimers();
    setText("");
    timers.current.push(
      window.setTimeout(() => setText(next), REREAD_GAP_MS),
      window.setTimeout(() => setText(""), REREAD_GAP_MS + ANNOUNCE_MS),
    );
  }, [clearTimers]);

  useEffect(() => clearTimers, [clearTimers]);
  return [text, announce];
}
