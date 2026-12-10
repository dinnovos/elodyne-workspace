// Ways of moving through a graph that need no screen: finding a node by what it is called, the
// order of a guided tour and what arrived since the last reading. Pure, so it is tested without
// WebGL; the screen only shows its answers.

import type { Entity } from "../api";
import { kindLabel } from "../format";
import { hopsFrom, type GraphIndex } from "./model";

/** Results the search offers. */
export const SEARCH_LIMIT = 8;

function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * The nodes whose title (or kind) holds every word typed, accents and case aside. Those whose title
 * starts with the first word come first, then those with a word that does, then the rest; each
 * group in the order of the graph (nearest to the centre first).
 */
export function searchNodes(index: GraphIndex, query: string, limit = SEARCH_LIMIT): Entity[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const ranked: { entity: Entity; rank: number }[] = [];
  for (const entity of index.graph.nodes) {
    const title = plain(entity.title);
    const text = `${title} ${plain(kindLabel(entity.kind, entity.subtype))}`;
    if (!words.every(w => text.includes(w))) continue;
    const rank = title.startsWith(words[0]) ? 0 : title.split(/\s+/).some(t => t.startsWith(words[0])) ? 1 : 2;
    ranked.push({ entity, rank });
  }
  // Array.sort is stable: ties keep the order of the graph.
  return ranked.sort((a, b) => a.rank - b.rank).slice(0, limit).map(r => r.entity);
}

/** The visible nodes in the order a tour visits them: the centre, then outwards hop by hop. */
export function tourOrder(index: GraphIndex, centerId: string, visible: ReadonlySet<string>): string[] {
  const hops = hopsFrom(index, centerId);
  return index.graph.nodes
    .filter(n => visible.has(n.id))
    .map((n, order) => ({ id: n.id, hops: hops.get(n.id) ?? Infinity, order }))
    .sort((a, b) => a.hops - b.hops || a.order - b.order)
    .map(n => n.id);
}

/** Ids in `next` that were not in `previous`, when both are readings of the same neighbourhood. */
export function newNodes(previous: GraphIndex | null, next: GraphIndex): string[] {
  if (!previous || previous.graph.center !== next.graph.center) return [];
  return next.graph.nodes.filter(n => !previous.byId.has(n.id)).map(n => n.id);
}
