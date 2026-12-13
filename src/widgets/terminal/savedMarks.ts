// Which messages of the conversation produced something that was saved: the other way round of
// "Ver dónde se dijo". A selection saved from the reader knows its message (`origin.seq`); something an
// agent saved only knows the words that justify it (`origin.quote`), found here among the messages that
// are loaded (the newest one that has them). Nothing is searched on the server and an item that knows
// neither is not marked.

import type { Entity } from "../history/api";
import { jumpTargetOf } from "./originJump";
import type { Message } from "./transcriptApi";

/** Messages that name a saved item, by their place in the conversation. */
export type MarksBySeq = ReadonlyMap<number, Entity[]>;

/** The words as the server keeps them for a quote: whitespace collapsed. */
function collapsed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function marksBySeq(items: readonly Entity[], messages: readonly Message[]): MarksBySeq {
  const marks = new Map<number, Entity[]>();
  const readable = messages
    .filter(m => m.kind === "message")
    .map(m => ({ seq: m.seq, text: collapsed(m.text) }));
  for (const entity of items) {
    const target = jumpTargetOf(entity);
    if (!target) continue;
    let seq = target.seq;
    if (seq === undefined && target.quote) {
      const quote = collapsed(target.quote);
      // From the newest: the conversation may repeat itself, and the latest mention is the one in view.
      seq = [...readable].reverse().find(m => m.text.includes(quote))?.seq;
    }
    if (seq === undefined) continue;
    marks.set(seq, [...(marks.get(seq) ?? []), entity]);
  }
  return marks;
}

/** Two lists of marks draw the same: the same items, with the same title and state. */
export function sameMarks(a: readonly Entity[] | undefined, b: readonly Entity[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((entity, i) => entity.id === b[i].id && entity.title === b[i].title && entity.status === b[i].status && entity.kind === b[i].kind);
}
