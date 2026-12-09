// One solid per kind of entity, so a kind is told apart by its shape and not only by its colour.

import * as THREE from "three";

const SHAPES: Record<string, () => THREE.BufferGeometry> = {
  decision: () => new THREE.OctahedronGeometry(1),
  task: () => new THREE.BoxGeometry(1.4, 1.4, 1.4),
  error: () => new THREE.TetrahedronGeometry(1.3),
  idea: () => new THREE.IcosahedronGeometry(1),
  source: () => new THREE.CylinderGeometry(0.9, 0.9, 1.4, 16),
  question: () => new THREE.DodecahedronGeometry(1),
  requirement: () => new THREE.BoxGeometry(1.9, 0.9, 1.2),
  lesson: () => new THREE.ConeGeometry(1, 1.7, 5),
  component: () => new THREE.TorusGeometry(0.85, 0.34, 10, 24),
  person: () => new THREE.SphereGeometry(0.95, 20, 14),
};

const OTHER_SHAPE = (): THREE.BufferGeometry => new THREE.SphereGeometry(0.8, 12, 10);

/** Kinds everything touches: drawn a little larger so they read as hubs. */
const HUB_KINDS = new Set(["person", "component"]);
const HUB_SCALE = 1.25;

/** A new geometry for the kind; the caller owns it and disposes it. */
export function shapeOf(kind: string): THREE.BufferGeometry {
  return (Object.prototype.hasOwnProperty.call(SHAPES, kind) ? SHAPES[kind] : OTHER_SHAPE)();
}

/** Scene units per node: the widget is small, so the solids are large enough to be told apart at the distance the camera keeps. */
const NODE_SCALE = 1.7;

/** How big a node is drawn: more connections, a little bigger; hubs bigger still. */
export function nodeSize(kind: string, degree: number): number {
  return NODE_SCALE * (HUB_KINDS.has(kind) ? HUB_SCALE : 1) * (0.85 + 0.2 * Math.sqrt(Math.max(1, degree)));
}
