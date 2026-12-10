// The Relations graph without a screen: who is next to whom, what the filters leave visible, and
// where the arrow keys go. Pure, so it is tested without WebGL; the scene only draws its answers.

import type { Entity, Graph, GraphEdge } from "../api";
import { KIND_LABEL, stateChip } from "../format";
import { inRange, type TimeRange } from "./time";

export interface GraphIndex {
  graph: Graph;
  byId: ReadonlyMap<string, Entity>;
  /** Neighbours of each node, nearest to the centre first, each once. */
  neighbors: ReadonlyMap<string, readonly string[]>;
}

/** Waiting for someone: saved with a doubt, or open and not attended to yet. */
export function needsAttention(entity: Entity): boolean {
  return entity.confirmation === "suggested" || stateChip(entity, false)?.tone === "open";
}

export function indexGraph(graph: Graph): GraphIndex {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const rank = new Map(graph.nodes.map((n, i) => [n.id, i]));
  const sets = new Map<string, Set<string>>(graph.nodes.map(n => [n.id, new Set()]));
  for (const e of graph.edges) {
    // An edge to something that is not in the graph (or to itself) draws nothing.
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    sets.get(e.from)?.add(e.to);
    sets.get(e.to)?.add(e.from);
  }
  const neighbors = new Map<string, string[]>();
  for (const [id, set] of sets) neighbors.set(id, [...set].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)));
  return { graph, byId, neighbors };
}

/** Hops from `id` to every node it can reach (itself is 0); what it cannot reach is absent. */
export function hopsFrom(index: GraphIndex, id: string): Map<string, number> {
  const hops = new Map<string, number>();
  if (!index.byId.has(id)) return hops;
  hops.set(id, 0);
  let frontier = [id];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const current of frontier) {
      const distance = hops.get(current) ?? 0;
      for (const other of index.neighbors.get(current) ?? []) {
        if (hops.has(other)) continue;
        hops.set(other, distance + 1);
        next.push(other);
      }
    }
    frontier = next;
  }
  return hops;
}

export interface GraphFilters {
  hiddenKinds: ReadonlySet<string>;
  onlyAttention: boolean;
  /** Only what is this many hops from the selected node; null shows everything. */
  maxHops: number | null;
  /** Only what happened between these dates (what has no date stays); null shows all dates. */
  range: TimeRange | null;
}

export const NO_FILTERS: GraphFilters = { hiddenKinds: new Set(), onlyAttention: false, maxHops: null, range: null };

/** What the filters leave on screen. The selected node never disappears: it is where the person is. */
export function visibleIds(index: GraphIndex, filters: GraphFilters, selectedId: string | null): Set<string> {
  const hops = filters.maxHops !== null && selectedId !== null ? hopsFrom(index, selectedId) : null;
  const visible = new Set<string>();
  for (const node of index.graph.nodes) {
    if (node.id === selectedId) { visible.add(node.id); continue; }
    if (filters.hiddenKinds.has(node.kind)) continue;
    if (filters.onlyAttention && !needsAttention(node)) continue;
    if (filters.range && !inRange(node, filters.range)) continue;
    if (hops && filters.maxHops !== null && (hops.get(node.id) ?? Infinity) > filters.maxHops) continue;
    visible.add(node.id);
  }
  return visible;
}

/** What the legend lists: each kind present, how many, in the widget's usual order. */
export function kindCounts(index: GraphIndex): { kind: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const n of index.graph.nodes) counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
  const known = Object.keys(KIND_LABEL).filter(k => counts.has(k));
  const unknown = [...counts.keys()].filter(k => !known.includes(k)).sort();
  return [...known, ...unknown].map(kind => ({ kind, count: counts.get(kind) ?? 0 }));
}

export function visibleNeighbors(index: GraphIndex, id: string, visible: ReadonlySet<string>): string[] {
  return (index.neighbors.get(id) ?? []).filter(n => visible.has(n));
}

/** The next (1) or previous (-1) of a ring, wrapping around; from nothing it starts at an end. */
export function cycle(ring: readonly string[], current: string | null, direction: 1 | -1): string | null {
  if (ring.length === 0) return null;
  const at = current === null ? -1 : ring.indexOf(current);
  if (at === -1) return direction === 1 ? ring[0] : ring[ring.length - 1];
  return ring[(at + direction + ring.length) % ring.length];
}

export interface GraphConnection {
  edge: GraphEdge;
  other: Entity;
  /** Seen from the node asked about: did the relation leave it or arrive at it. */
  direction: "outgoing" | "incoming";
}

/** The relations a node has with other nodes of the graph, nearest neighbour first. */
export function connectionsOf(index: GraphIndex, id: string): GraphConnection[] {
  const rank = new Map(index.graph.nodes.map((n, i) => [n.id, i]));
  const found: GraphConnection[] = [];
  for (const edge of index.graph.edges) {
    if (edge.from !== id && edge.to !== id) continue;
    const outgoing = edge.from === id;
    const other = index.byId.get(outgoing ? edge.to : edge.from);
    if (other && other.id !== id) found.push({ edge, other, direction: outgoing ? "outgoing" : "incoming" });
  }
  return found.sort((a, b) => (rank.get(a.other.id) ?? 0) - (rank.get(b.other.id) ?? 0));
}

/** The kinds left hidden after a click on one in the legend; with `solo`, only that one stays shown. */
export function toggleKind(hidden: ReadonlySet<string>, kind: string, allKinds: readonly string[], solo: boolean): Set<string> {
  if (!solo) {
    const next = new Set(hidden);
    if (!next.delete(kind)) next.add(kind);
    return next;
  }
  const alreadyAlone = !hidden.has(kind) && allKinds.every(k => k === kind || hidden.has(k));
  return alreadyAlone ? new Set() : new Set(allKinds.filter(k => k !== kind));
}

/** Do two readings of a neighbourhood say the same? Used to keep the scene still when nothing changed. */
export function sameGraph(a: Graph, b: Graph): boolean {
  return a.center === b.center && a.truncated === b.truncated && a.depth === b.depth
    && JSON.stringify(a.nodes) === JSON.stringify(b.nodes) && JSON.stringify(a.edges) === JSON.stringify(b.edges);
}
