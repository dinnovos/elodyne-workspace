// Where each step, arrow and lane of a diagram goes. The spec has no coordinates: this works them out with ELK
// (the layered algorithm, arrows routed at right angles). ELK has no swimlanes, so a diagram with lanes is
// laid out in two passes: a first one on the steps alone gives their columns; each step is then put in its
// lane's band, and a second pass, told to keep those positions, only routes the arrows between them.
// `elk` is handed in: the app gives it one that runs in a Web Worker (`elkClient.ts`), tests give a plain one.

import type { ELK, ElkNode, ElkExtendedEdge } from "elkjs/lib/elk-api";
import type { DiagramSpec, Role, Shape, SpecNode } from "./spec";

export interface Point { x: number; y: number }

export interface NodeBox {
  id: string;
  shape: Shape;
  x: number; y: number; w: number; h: number;
  /** The label, broken into lines that fit the box. */
  lines: string[];
  detailLines: string[];
}

export interface EdgePath {
  id: string;
  from: string;
  to: string;
  role: Role;
  points: Point[];
  label: { text: string; x: number; y: number; w: number; h: number } | null;
}

export interface LaneBand { id: string; label: string; y: number; h: number }

export interface DiagramLayout {
  width: number;
  height: number;
  nodes: NodeBox[];
  edges: EdgePath[];
  lanes: LaneBand[];
}

// Measures of the text as the viewer draws it (12.5 px bold labels, 10.5 px details, 10 px arrow labels).
const LABEL_CHAR_W = 7;
const DETAIL_CHAR_W = 5.8;
const EDGE_LABEL_CHAR_W = 5.8;
export const LABEL_LINE_H = 16;
export const DETAIL_LINE_H = 13;
/** The widest a text block grows before it breaks into another line. */
export const MAX_TEXT_W = 240;
const PAD_X = 16;
const PAD_Y = 12;
const MIN_W = 110;
const MIN_H = 44;
const EDGE_LABEL_H = 14;
const EDGE_LABEL_PAD = 8;
/** Space between a step's label and its detail. */
export const DETAIL_GAP = 3;
/** What a cylinder's lid and a page's wavy foot take from a box, which both the sizing and the drawing need. */
export const CYLINDER_LID = 7;
export const DOCUMENT_FOOT = 8;
// How much more room each shape asks for than a rectangle, because its outline leaves less inside.
const DIAMOND_W_GROWTH = 1.6;
const DIAMOND_H_GROWTH = 1.7;
const CLOUD_W_GROWTH = 1.2;
const CLOUD_H_GROWTH = 1.3;
const EDGE_NODE_GAP = 20;
/** Coordinates closer than this are the same one. */
const EPSILON = 1e-6;

const NODE_GAP = 22;
const LAYER_GAP = 56;
const EDGE_GAP = 14;
const MARGIN = 24;
const LANE_TOP = 30;
const LANE_BOTTOM = 14;
const LANE_GAP = 12;
const LANE_MARGIN = 8;
/** A layout that takes longer than this is given up (ELK in a worker cannot be interrupted from here). */
const LAYOUT_TIMEOUT_MS = 20_000;

/** Breaks `text` into lines of at most `max` characters, at spaces; a longer word is cut. */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (rest.length > max) {
      if (line) { lines.push(line); line = ""; }
      lines.push(rest.slice(0, max));
      rest = rest.slice(max);
    }
    if (!line) line = rest;
    else if (line.length + 1 + rest.length <= max) line += ` ${rest}`;
    else { lines.push(line); line = rest; }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

const widest = (lines: string[], charW: number) => Math.max(...lines.map(l => l.length)) * charW;

/** The box a step needs for its text, bigger for the shapes that leave less room inside. */
export function sizeNode(node: SpecNode): Pick<NodeBox, "w" | "h" | "lines" | "detailLines"> {
  const lines = wrapText(node.label, Math.floor(MAX_TEXT_W / LABEL_CHAR_W));
  const detailLines = node.detail ? wrapText(node.detail, Math.floor(MAX_TEXT_W / DETAIL_CHAR_W)) : [];
  const textW = Math.max(widest(lines, LABEL_CHAR_W), detailLines.length ? widest(detailLines, DETAIL_CHAR_W) : 0);
  const textH = lines.length * LABEL_LINE_H + (detailLines.length ? DETAIL_GAP + detailLines.length * DETAIL_LINE_H : 0);
  let w = textW + 2 * PAD_X;
  let h = textH + 2 * PAD_Y;
  switch (node.shape) {
    case "diamond": w *= DIAMOND_W_GROWTH; h *= DIAMOND_H_GROWTH; break;
    case "pill": w += h / 2; break;
    case "database": h += 2 * CYLINDER_LID; break;
    case "document": h += DOCUMENT_FOOT; break;
    case "cloud": w *= CLOUD_W_GROWTH; h *= CLOUD_H_GROWTH; break;
    default: break;
  }
  return { w: Math.ceil(Math.max(MIN_W, w)), h: Math.ceil(Math.max(MIN_H, h)), lines, detailLines };
}

/** The size of a step, which `layoutDiagram` has worked out for every step of the spec before anything asks. */
function sizeOf(sized: Map<string, Sized>, id: string): { width: number; height: number } {
  const s = sized.get(id);
  return { width: s?.w ?? MIN_W, height: s?.h ?? MIN_H };
}

/** How far a step was moved from where ELK left it. */
interface Shift { dx: number; dy: number }

interface Sized extends Pick<NodeBox, "w" | "h" | "lines" | "detailLines"> { node: SpecNode }

function baseOptions(): Record<string, string> {
  return {
    "elk.algorithm": "layered",
    "elk.direction": "RIGHT",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.spacing.nodeNode": String(NODE_GAP),
    "elk.layered.spacing.nodeNodeBetweenLayers": String(LAYER_GAP),
    "elk.layered.spacing.edgeNodeBetweenLayers": String(EDGE_NODE_GAP),
    "elk.spacing.edgeEdge": String(EDGE_GAP),
    "elk.padding": `[top=${MARGIN},left=${MARGIN},bottom=${MARGIN},right=${MARGIN}]`,
  };
}

function elkEdges(spec: DiagramSpec): ElkExtendedEdge[] {
  return spec.edges.map(e => ({
    id: `edge:${e.id}`,
    sources: [e.from],
    targets: [e.to],
    labels: e.label ? [{ text: e.label, width: e.label.length * EDGE_LABEL_CHAR_W + EDGE_LABEL_PAD, height: EDGE_LABEL_H }] : [],
  }));
}

/** The layout did not finish in time: the ELK that was given it is still busy and should be discarded. */
export class LayoutTimeoutError extends Error {
  constructor() {
    super("el diagrama tardó demasiado en acomodarse");
    this.name = "LayoutTimeoutError";
  }
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LayoutTimeoutError()), LAYOUT_TIMEOUT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function layoutDiagram(spec: DiagramSpec, elk: ELK): Promise<DiagramLayout> {
  const sized = new Map<string, Sized>(spec.nodes.map(node => [node.id, { node, ...sizeNode(node) }]));
  if (spec.nodes.length === 0) return { width: 2 * MARGIN, height: 2 * MARGIN, nodes: [], edges: [], lanes: [] };
  return withTimeout(spec.lanes.length > 0 ? layoutWithLanes(spec, elk, sized) : layoutFlat(spec, elk, sized));
}

async function layoutFlat(spec: DiagramSpec, elk: ELK, sized: Map<string, Sized>): Promise<DiagramLayout> {
  const graph: ElkNode = {
    id: "root",
    layoutOptions: baseOptions(),
    children: spec.nodes.map(n => ({ id: n.id, ...sizeOf(sized, n.id) })),
    edges: elkEdges(spec),
  };
  const out = await elk.layout(graph);
  return collect(spec, sized, out, []);
}

async function layoutWithLanes(spec: DiagramSpec, elk: ELK, sized: Map<string, Sized>): Promise<DiagramLayout> {
  const pass1x = await firstPass(elk, spec, sized);

  // The steps of a lane are packed into rows: a step goes in the first row where nothing already there overlaps it
  // sideways, so steps that sit side by side share a row and steps over one another get their own. A row is as tall as
  // its tallest step and a lane as tall as its rows.
  const place = new Map<string, { offset: number }>();
  const bands: LaneBand[] = [];
  let y = LANE_MARGIN;
  for (const lane of spec.lanes) {
    const members = spec.nodes.filter(node => node.lane === lane.id)
      .sort((a, b) => (pass1x.get(a.id) ?? 0) - (pass1x.get(b.id) ?? 0));
    const rows: { ends: number; height: number; members: string[] }[] = [];
    for (const n of members) {
      const x = pass1x.get(n.id) ?? 0;
      const size = sizeOf(sized, n.id);
      // Members come in order of x, so a row's last end is the only one that can overlap this step.
      const row = rows.find(r => r.ends + NODE_GAP <= x) ?? rows[rows.push({ ends: -Infinity, height: 0, members: [] }) - 1];
      row.ends = x + size.width;
      row.height = Math.max(row.height, size.height);
      row.members.push(n.id);
    }
    let used = 0;
    for (const row of rows) {
      for (const id of row.members) place.set(id, { offset: used });
      used += row.height + NODE_GAP;
    }
    const h = LANE_TOP + Math.max(0, used - NODE_GAP) + LANE_BOTTOM;
    bands.push({ id: lane.id, label: lane.label, y, h });
    y += h + LANE_GAP;
  }

  // The first pass's x is kept (it already clears the arrows' room); only y is decided here.
  const bandOf = new Map(bands.map(b => [b.id, b]));
  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      ...baseOptions(),
      "elk.layered.layering.strategy": "INTERACTIVE",
      "elk.layered.crossingMinimization.semiInteractive": "true",
      "elk.layered.nodePlacement.strategy": "INTERACTIVE",
    },
    children: spec.nodes.map(n => {
      const size = sizeOf(sized, n.id);
      const p = place.get(n.id);
      const band = bandOf.get(n.lane ?? "");
      const nx = pass1x.get(n.id) ?? 0;
      const ny = (band?.y ?? 0) + LANE_TOP + (p?.offset ?? 0);
      return { id: n.id, ...size, x: nx, y: ny, layoutOptions: { "elk.position": `(${nx}, ${ny})` } };
    }),
    edges: elkEdges(spec),
  };
  const out = await elk.layout(graph);
  return fitLanes(spec, sized, out);
}

/**
 * The second pass is told to keep the positions it was given, but ELK may still nudge a step when arrows crowd a
 * column. So the bands are drawn around the steps where ELK left them, not the other way round: lane by lane, a band
 * starts where its first step needs it, never above the end of the band before; if the steps sit higher than that,
 * the whole lane moves down together (nothing in it can then overlap) and the ends of its arrows follow.
 */
function fitLanes(spec: DiagramSpec, sized: Map<string, Sized>, out: ElkNode): DiagramLayout {
  const children = new Map((out.children ?? []).map(c => [c.id, c]));
  const bands: LaneBand[] = [];
  const moved = new Map<string, Shift>();
  let cursor = LANE_MARGIN;
  for (const lane of spec.lanes) {
    const members = spec.nodes.filter(n => n.lane === lane.id).map(n => children.get(n.id)).filter(c => c !== undefined);
    const tops = members.map(c => c.y ?? 0);
    const bottoms = members.map(c => (c.y ?? 0) + (c.height ?? sizeOf(sized, c.id).height));
    const minTop = tops.length > 0 ? Math.min(...tops) : cursor + LANE_TOP;
    const top = Math.max(cursor, minTop - LANE_TOP);
    const dy = Math.max(0, top + LANE_TOP - minTop);
    for (const c of members) {
      if (dy > 0) {
        moved.set(c.id, { dx: 0, dy });
        c.y = (c.y ?? 0) + dy;
      }
    }
    const bottom = (bottoms.length > 0 ? Math.max(...bottoms) + dy : top + LANE_TOP) + LANE_BOTTOM;
    bands.push({ id: lane.id, label: lane.label, y: top, h: bottom - top });
    cursor = bottom + LANE_GAP;
  }
  return collect(spec, sized, out, bands, moved);
}

/** Pass one for a diagram with lanes: the steps alone, in lane order, to learn the x each one gets. */
async function firstPass(elk: ELK, spec: DiagramSpec, sized: Map<string, Sized>): Promise<Map<string, number>> {
  const laneIndex = new Map(spec.lanes.map((l, i) => [l.id, i]));
  const ordered = [...spec.nodes].sort((a, b) => (laneIndex.get(a.lane ?? "") ?? 0) - (laneIndex.get(b.lane ?? "") ?? 0));
  const out = await elk.layout({
    id: "pass1",
    layoutOptions: {
      ...baseOptions(),
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
    },
    children: ordered.map(n => ({ id: n.id, ...sizeOf(sized, n.id) })),
    edges: elkEdges(spec).map(e => ({ ...e, labels: [] })),
  });
  return new Map((out.children ?? []).map(c => [c.id, c.x ?? 0]));
}

/** Moves the end of an arrow (`points[at]`) as its step was moved. */
function followMovedEnd(points: Point[], at: number, by: Shift | undefined): void {
  if (by) points[at] = { x: points[at].x + by.dx, y: points[at].y + by.dy };
}

/** Where an end was moved, a segment can end up slanted; a bend at a right angle replaces each slant. */
function squareUp(points: Point[]): void {
  for (let i = points.length - 1; i > 0; i--) {
    const from = points[i - 1];
    const to = points[i];
    if (Math.abs(from.x - to.x) > EPSILON && Math.abs(from.y - to.y) > EPSILON) points.splice(i, 0, { x: to.x, y: from.y });
  }
}

/**
 * ELK routes to the edge of a step's box; a diamond's own outline is further in everywhere but its four points, so
 * an arrow would stop short of it. The end `p` of a straight segment (`q` is the point next to it) is moved along
 * that segment to the outline, so the segment stays at a right angle. Other shapes are close enough to their box.
 */
export function clipToDiamond(p: Point, q: Point, box: Pick<NodeBox, "x" | "y" | "w" | "h">): Point {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  if (p.y === q.y && p.x !== q.x) {
    const inset = (box.w / 2) * (1 - Math.min(1, Math.abs(p.y - cy) / (box.h / 2)));
    return { x: p.x >= cx ? cx + inset : cx - inset, y: p.y };
  }
  if (p.x === q.x && p.y !== q.y) {
    const inset = (box.h / 2) * (1 - Math.min(1, Math.abs(p.x - cx) / (box.w / 2)));
    return { x: p.x, y: p.y >= cy ? cy + inset : cy - inset };
  }
  return p;
}

function collect(spec: DiagramSpec, sized: Map<string, Sized>, out: ElkNode, bands: LaneBand[], moved: Map<string, Shift> = new Map()): DiagramLayout {
  const placed = new Map((out.children ?? []).map(c => [c.id, c]));
  const nodes: NodeBox[] = [];
  for (const n of spec.nodes) {
    const c = placed.get(n.id);
    const s = sized.get(n.id);
    if (!c || !s) continue;
    nodes.push({ id: n.id, shape: n.shape, x: c.x ?? 0, y: c.y ?? 0, w: s.w, h: s.h, lines: s.lines, detailLines: s.detailLines });
  }
  const routed = new Map(((out.edges ?? []) as ElkExtendedEdge[]).map(e => [e.id, e]));
  const edges: EdgePath[] = [];
  for (const e of spec.edges) {
    const r = routed.get(`edge:${e.id}`);
    const section = r?.sections?.[0];
    if (!section) continue;
    const label = r?.labels?.[0];
    const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map(p => ({ x: p.x, y: p.y }));
    followMovedEnd(points, 0, moved.get(e.from));
    followMovedEnd(points, points.length - 1, moved.get(e.to));
    squareUp(points);
    const source = nodes.find(n => n.id === e.from);
    const target = nodes.find(n => n.id === e.to);
    if (points.length >= 2 && source?.shape === "diamond") points[0] = clipToDiamond(points[0], points[1], source);
    if (points.length >= 2 && target?.shape === "diamond") points[points.length - 1] = clipToDiamond(points[points.length - 1], points[points.length - 2], target);
    edges.push({
      id: e.id, from: e.from, to: e.to, role: e.role,
      points,
      label: label && e.label ? { text: e.label, x: label.x ?? 0, y: label.y ?? 0, w: label.width ?? 0, h: label.height ?? EDGE_LABEL_H } : null,
    });
  }
  let width = Math.max(out.width ?? 0, ...nodes.map(n => n.x + n.w + MARGIN));
  const bottom = bands.length > 0 ? bands[bands.length - 1].y + bands[bands.length - 1].h + LANE_MARGIN : 0;
  const height = Math.max(out.height ?? 0, bottom, ...nodes.map(n => n.y + n.h + MARGIN));
  width = Math.max(width, 2 * MARGIN);
  return { width, height, nodes, edges, lanes: bands };
}
