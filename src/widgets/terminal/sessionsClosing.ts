// What the person is told before closing an Agente widget that holds several sessions. Closing the
// widget ends every shell it owns, so the question covers all of them, not only the one on screen.

import { closingNote, type SavedSummary } from "./savedSummary";

function merge(summaries: readonly SavedSummary[]): SavedSummary {
  const waiting = new Map<string, number>();
  let open = 0;
  let doubts = 0;
  for (const summary of summaries) {
    open += summary.open;
    doubts += summary.doubts;
    for (const [kind, n] of summary.waiting) waiting.set(kind, (waiting.get(kind) ?? 0) + n);
  }
  return { open, waiting, doubts };
}

/**
 * `summaries`: what each session's conversation left; `running`: how many shells are alive.
 * Null when closing loses nothing to ask about: one shell and nothing waiting.
 */
export function closingNoteOfSessions(summaries: readonly SavedSummary[], running: number): string | null {
  const pending = closingNote(merge(summaries));
  if (running <= 1) return pending;
  const intro = `Hay ${running} sesiones en marcha y cerrar el widget las termina todas.`;
  return pending === null ? intro : `${intro} ${pending.replace("En esta conversación", "Entre ellas")}`;
}
