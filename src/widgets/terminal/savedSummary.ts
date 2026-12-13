// What a conversation left, in numbers and in words: how much is still open, how much waits for someone
// and how much was saved with a doubt. The panel's tabs, the terminal's button, the notice of what was just
// saved and the warning when the terminal is closed all say it the same way.

import type { Entity } from "../history/api";
import { kindLabel } from "../history/format";
import { waitsForSomeone } from "../kinds";

/** Attended to, or replaced by another one: closed, but still worth seeing. */
export const CLOSED_STATUSES: ReadonlySet<string> = new Set(["done", "superseded"]);

export interface SavedSummary {
  /** Not closed or archived. */
  open: number;
  /** Open and of a kind that waits for someone (tasks, questions, plans, errors...), by kind. */
  waiting: ReadonlyMap<string, number>;
  /** Saved with a doubt, still unconfirmed. */
  doubts: number;
}

export function isOpen(status: string): boolean {
  return status !== "archived" && !CLOSED_STATUSES.has(status);
}

/** `statusOf` gives the status to show (the one just chosen, before the server's list catches up). */
export function summarize(items: readonly Entity[], statusOf: (entity: Entity) => string): SavedSummary {
  let open = 0;
  let doubts = 0;
  const waiting = new Map<string, number>();
  for (const entity of items) {
    if (!isOpen(statusOf(entity))) continue;
    open += 1;
    if (entity.confirmation === "suggested") doubts += 1;
    if (waitsForSomeone(entity.kind)) waiting.set(entity.kind, (waiting.get(entity.kind) ?? 0) + 1);
  }
  return { open, waiting, doubts };
}

export function waitingCount(summary: SavedSummary): number {
  let total = 0;
  for (const n of summary.waiting.values()) total += n;
  return total;
}

/** "2 tareas, 1 pregunta": what waits, by kind, as it reads. */
function waitingWords(summary: SavedSummary): string {
  return [...summary.waiting.entries()]
    .map(([kind, n]) => `${n} ${kindLabel(kind).toLowerCase()}${n === 1 ? "" : kind === "error" ? "es" : "s"}`)
    .join(", ");
}

/** What the person is told before closing a terminal whose conversation left things open; null when nothing waits. */
export function closingNote(summary: SavedSummary): string | null {
  const waiting = waitingCount(summary);
  if (waiting === 0 && summary.doubts === 0) return null;
  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting === 1 ? "queda 1 pendiente" : `quedan ${waiting} pendientes`} (${waitingWords(summary)})`);
  if (summary.doubts > 0) parts.push(`${summary.doubts === 1 ? "hay 1 guardado" : `hay ${summary.doubts} guardados`} sin confirmar`);
  return `En esta conversación ${parts.join(" y ")}. Cerrar la terminal termina la sesión de Claude; lo guardado sigue en Elodyne.`;
}

/** The notice of what was just saved: one item by name, several as a count. */
export function savedNotice(fresh: readonly Entity[]): string {
  if (fresh.length === 1) return `Se guardó: ${kindLabel(fresh[0].kind, fresh[0].subtype)} «${fresh[0].title}»`;
  const kinds = new Set(fresh.map(e => e.kind));
  return `Se guardaron ${fresh.length} elementos${kinds.size === 1 ? ` (${kindLabel([...kinds][0]).toLowerCase()})` : ""}`;
}
