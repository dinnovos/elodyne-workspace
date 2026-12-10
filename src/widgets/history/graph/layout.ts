// Where each node of the graph sits in space. The forces run to rest here, before anything is
// drawn, so the scene opens still. d3's own random source is a fixed sequence, so the same graph
// always lands in the same place (reopening a tab does not reshuffle it; a test holds it to
// that). The centre is pinned at the origin, which also keeps the rest from drifting: every node
// is connected to it through the others.

import { forceCollide, forceLink, forceManyBody, forceSimulation } from "d3-force-3d";
import type { SimulationLinkDatum, SimulationNodeDatum } from "d3-force-3d";
import type { Graph } from "../api";

/** Space between linked nodes, in scene units. */
export const LINK_DISTANCE = 14;
export const REPULSION = -45;
/** No two nodes closer than this (their shapes would overlap). */
export const NODE_RADIUS = 3.2;
/** Steps the forces run before the layout is handed over: enough for 150 nodes to settle. */
export const SETTLE_TICKS = 320;
/** When the nodes start from where they were (the graph was read again), far fewer are needed. */
export const REFRESH_TICKS = 100;

export type Point3 = readonly [number, number, number];

/** Space or plane: in a plane every node has z = 0. */
export type Dimensions = 2 | 3;

interface Body extends SimulationNodeDatum {
  id: string;
}

/**
 * Positions for every node, the centre fixed at the origin. Edges to nodes not in the graph are ignored.
 * With `previous` (the positions of the same graph before it was read again) the nodes that were there
 * start where they were, so one more node does not shuffle the whole scene. With `dimensions` 2 the forces act
 * only on x and y and every z is 0: a plane for the flat view (previous positions of the other kind are not reused).
 */
export function layoutGraph(graph: Graph, previous?: ReadonlyMap<string, Point3>, dimensions: Dimensions = 3): Map<string, Point3> {
  const ids = new Set(graph.nodes.map(n => n.id));
  const bodies: Body[] = graph.nodes.map(n => {
    if (n.id === graph.center) return { id: n.id, x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 0 };
    const before = previous?.get(n.id);
    return before ? { id: n.id, x: before[0], y: before[1], z: dimensions === 3 ? before[2] : 0 } : { id: n.id };
  });
  const links: SimulationLinkDatum<Body>[] = graph.edges
    .filter(e => e.from !== e.to && ids.has(e.from) && ids.has(e.to))
    .map(e => ({ source: e.from, target: e.to }));

  const simulation = forceSimulation<Body>(bodies, dimensions)
    .force("link", forceLink<Body, SimulationLinkDatum<Body>>(links).id(b => b.id).distance(LINK_DISTANCE))
    .force("charge", forceManyBody<Body>().strength(REPULSION))
    .force("collide", forceCollide<Body>(NODE_RADIUS))
    .stop();
  simulation.tick(previous ? REFRESH_TICKS : SETTLE_TICKS);

  const placed = new Map<string, Point3>();
  for (const b of bodies) placed.set(b.id, [b.x ?? 0, b.y ?? 0, dimensions === 3 ? b.z ?? 0 : 0]);
  return placed;
}
