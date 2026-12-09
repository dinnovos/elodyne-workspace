// Where in the conversation a saved item was said. The panel's "Ver dónde se dijo" uses it: a saved
// selection knows the exact message (`seq`); something an agent saved only knows the words that
// justify it (`quote`), which are searched for in Elodyne's copy of the conversation when asked.

import type { Entity } from "../history/api";
import { SEARCH_MAX_CHARS } from "./transcriptApi";

export interface JumpTarget {
  /** The message's place in the conversation, from 0. */
  seq?: number;
  /** Words copied from the conversation. */
  quote?: string;
}

export function jumpTargetOf(entity: Pick<Entity, "origin">): JumpTarget | null {
  const origin = entity.origin;
  if (!origin) return null;
  const seq = typeof origin.seq === "number" && Number.isSafeInteger(origin.seq) && origin.seq >= 0 ? origin.seq : undefined;
  const quote = typeof origin.quote === "string" ? origin.quote.trim().slice(0, SEARCH_MAX_CHARS) : "";
  if (seq === undefined && quote === "") return null;
  return { ...(seq !== undefined ? { seq } : {}), ...(quote !== "" ? { quote } : {}) };
}
