// Which timeline items belong to a lit thread.

import type { TimelineItem } from "./api";
import { MIN_SHA_PREFIX, commitShaPart } from "./format";

/** The sha prefixes of the commits in a thread (a commit group is in it when one of its commits is). */
export function threadCommitPrefixes(thread: Set<string> | null): string[] {
  if (!thread) return [];
  const out: string[] = [];
  for (const ref of thread) {
    const part = commitShaPart(ref);
    if (part && part.length >= MIN_SHA_PREFIX) out.push(part);
  }
  return out;
}

export function inThread(item: TimelineItem, thread: Set<string> | null, commitPrefixes: string[]): boolean {
  if (!thread) return true;
  if (item.type === "entity") return thread.has(item.entity.id);
  if (thread.has(item.id)) return true;
  return commitPrefixes.length > 0 && item.commits.some(c => commitPrefixes.some(p => c.sha.toLowerCase().startsWith(p)));
}
