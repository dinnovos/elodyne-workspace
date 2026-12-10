// How big a node is drawn, the same in the 3D scene and in the flat one: pure, so neither needs the other.

/** Kinds everything touches: drawn a little larger so they read as hubs. */
const HUB_KINDS = new Set(["person", "component"]);
const HUB_SCALE = 1.25;

/** Scene units per node: the widget is small, so the shapes are large enough to be told apart at the distance the view keeps. */
const NODE_SCALE = 1.7;

/** How big a node is drawn: more connections, a little bigger; hubs bigger still. */
export function nodeSize(kind: string, degree: number): number {
  return NODE_SCALE * (HUB_KINDS.has(kind) ? HUB_SCALE : 1) * (0.85 + 0.2 * Math.sqrt(Math.max(1, degree)));
}
