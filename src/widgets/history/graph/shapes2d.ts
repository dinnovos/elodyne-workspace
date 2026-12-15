// One flat shape per kind of entity, as an SVG path around the origin with a radius of about 1, so a
// kind is told apart by its shape and not only by its colour (the same rule as the 3D solids).

import type { EntityKindKey } from "../../kinds";
import { own } from "../format";

export interface Shape2D {
  /** SVG path data. */
  d: string;
  /** Holes are drawn with the even-odd rule (the ring of a component). */
  evenOdd: boolean;
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/** A closed polygon through the points. */
function polygon(points: readonly (readonly [number, number])[]): string {
  return `M${points.map(([x, y]) => `${round(x)} ${round(y)}`).join(" L")} Z`;
}

/** A regular polygon with a vertex at the top. */
function regular(sides: number, radius: number): string {
  return polygon(Array.from({ length: sides }, (_, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius] as const;
  }));
}

const circle = (r: number): string => `M${-r} 0 a${r} ${r} 0 1 0 ${2 * r} 0 a${r} ${r} 0 1 0 ${-2 * r} 0 Z`;

const SHAPES: Record<EntityKindKey, Shape2D> = {
  decision: { d: polygon([[0, -1.25], [1.25, 0], [0, 1.25], [-1.25, 0]]), evenOdd: false },
  task: { d: polygon([[-0.95, -0.95], [0.95, -0.95], [0.95, 0.95], [-0.95, 0.95]]), evenOdd: false },
  error: { d: polygon([[0, -1.2], [1.15, 0.85], [-1.15, 0.85]]), evenOdd: false },
  idea: { d: regular(6, 1.1), evenOdd: false },
  plan: { d: regular(8, 1.15), evenOdd: false },
  // A page with a folded corner.
  source: { d: polygon([[-0.9, -1], [0.45, -1], [0.9, -0.55], [0.9, 1], [-0.9, 1]]), evenOdd: false },
  question: { d: regular(5, 1.15), evenOdd: false },
  requirement: { d: polygon([[-1.45, -0.7], [1.45, -0.7], [1.45, 0.7], [-1.45, 0.7]]), evenOdd: false },
  lesson: { d: polygon([[-1.15, -0.85], [1.15, -0.85], [0, 1.2]]), evenOdd: false },
  // A wide box with a notch, like a block of a flow.
  diagram: { d: polygon([[-1.3, -0.8], [1.3, -0.8], [1.3, 0.8], [0.3, 0.8], [0, 1.2], [-0.3, 0.8], [-1.3, 0.8]]), evenOdd: false },
  component: { d: `${circle(1)} ${circle(0.5)}`, evenOdd: true },
  person: { d: circle(1), evenOdd: false },
};

const OTHER: Shape2D = { d: circle(0.8), evenOdd: false };

export function shapeOf2d(kind: string): Shape2D {
  return own(SHAPES, kind) ?? OTHER;
}
