// How the steps of a diagram lead to one another, without a screen: which arrows leave and reach each step and
// which steps and arrows a given step belongs to the path of. Pure, so it is tested; the canvas only shows it.

/** The least a diagram has to be for this: steps and the arrows between them (a spec and a layout both are). */
export interface FlowGraph {
  nodes: ReadonlyArray<{ id: string }>;
  edges: ReadonlyArray<{ id: string; from: string; to: string }>;
}

interface Hop { edge: string; step: string }

export interface FlowIndex {
  /** Per step, the arrows that leave it and the step each reaches. */
  outgoing: ReadonlyMap<string, Hop[]>;
  /** Per step, the arrows that reach it and the step each comes from. */
  incoming: ReadonlyMap<string, Hop[]>;
}

export function buildFlowIndex(graph: FlowGraph): FlowIndex {
  const outgoing = new Map<string, Hop[]>();
  const incoming = new Map<string, Hop[]>();
  for (const node of graph.nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }
  for (const edge of graph.edges) {
    outgoing.get(edge.from)?.push({ edge: edge.id, step: edge.to });
    incoming.get(edge.to)?.push({ edge: edge.id, step: edge.from });
  }
  return { outgoing, incoming };
}

export interface FlowPath {
  nodes: Set<string>;
  edges: Set<string>;
}

/** Everything reachable from `start` by following `next` (loops are followed once), `start` included. */
function reach(start: string, next: ReadonlyMap<string, Hop[]>, into: FlowPath): void {
  into.nodes.add(start);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const hop of next.get(queue[i]) ?? []) {
      into.edges.add(hop.edge);
      if (!into.nodes.has(hop.step)) {
        into.nodes.add(hop.step);
        queue.push(hop.step);
      }
    }
  }
}

/**
 * The path a step is on: every step that leads to it, every step it leads to, and the arrows between them.
 * A step that is not in the diagram has no path (empty sets).
 */
export function pathThrough(index: FlowIndex, id: string): FlowPath {
  const path: FlowPath = { nodes: new Set(), edges: new Set() };
  if (!index.outgoing.has(id)) return path;
  reach(id, index.outgoing, path);
  reach(id, index.incoming, path);
  return path;
}
