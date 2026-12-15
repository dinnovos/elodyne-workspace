// One solid per kind of entity, so a kind is told apart by its shape and not only by its colour.

import * as THREE from "three";
import type { EntityKindKey } from "../../kinds";
import { own } from "../format";

const SHAPES: Record<EntityKindKey, () => THREE.BufferGeometry> = {
  decision: () => new THREE.OctahedronGeometry(1),
  task: () => new THREE.BoxGeometry(1.4, 1.4, 1.4),
  error: () => new THREE.TetrahedronGeometry(1.3),
  idea: () => new THREE.IcosahedronGeometry(1),
  plan: () => new THREE.CylinderGeometry(1, 1, 0.55, 8),
  source: () => new THREE.CylinderGeometry(0.9, 0.9, 1.4, 16),
  question: () => new THREE.DodecahedronGeometry(1),
  requirement: () => new THREE.BoxGeometry(1.9, 0.9, 1.2),
  lesson: () => new THREE.ConeGeometry(1, 1.7, 5),
  diagram: () => new THREE.BoxGeometry(1.8, 1.1, 0.5),
  component: () => new THREE.TorusGeometry(0.85, 0.34, 10, 24),
  person: () => new THREE.SphereGeometry(0.95, 20, 14),
};

const OTHER_SHAPE = (): THREE.BufferGeometry => new THREE.SphereGeometry(0.8, 12, 10);

/** A new geometry for the kind; the caller owns it and disposes it. */
export function shapeOf(kind: string): THREE.BufferGeometry {
  return (own(SHAPES, kind) ?? OTHER_SHAPE)();
}
