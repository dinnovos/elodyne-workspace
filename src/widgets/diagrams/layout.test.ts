// The layout with the real ELK (its plain build runs in Node, so no worker is needed): nothing overlaps, every
// arrow has a route, and each step of a diagram with lanes sits inside its lane.

import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
import { clipToDiamond, layoutDiagram, sizeNode, wrapText, MAX_TEXT_W, type DiagramLayout } from "./layout";
import { parseSpec, type DiagramSpec } from "./spec";

const elk = new ELK();
const spec = (v: unknown): DiagramSpec => parseSpec(JSON.stringify(v)) as DiagramSpec;

const overlap = (a: DiagramLayout["nodes"][number], b: DiagramLayout["nodes"][number]) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const noOverlaps = (l: DiagramLayout) => {
  for (let i = 0; i < l.nodes.length; i++) for (let j = i + 1; j < l.nodes.length; j++) {
    expect(overlap(l.nodes[i], l.nodes[j]), `${l.nodes[i].id} and ${l.nodes[j].id}`).toBe(false);
  }
};

const chain = (n: number) => ({
  nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `Paso ${i}` })),
  edges: Array.from({ length: n - 1 }, (_, i) => ({ id: `e${i}`, from: `n${i}`, to: `n${i + 1}` })),
});

describe("text", () => {
  it("breaks at spaces and cuts a word longer than a line", () => {
    expect(wrapText("uno dos tres", 7)).toEqual(["uno dos", "tres"]);
    expect(wrapText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapText("", 5)).toEqual([""]);
  });

  it("never makes a box wider than the text block it allows, plus its padding and shape", () => {
    const long = parseSpec(JSON.stringify({ nodes: [{ id: "a", label: "palabra ".repeat(11), detail: "x ".repeat(60) }] }))!.nodes[0];
    const { w, lines, detailLines } = sizeNode(long);
    expect(w).toBeLessThanOrEqual(MAX_TEXT_W + 40);
    expect(lines.length).toBeGreaterThan(1);
    expect(detailLines.length).toBeGreaterThan(1);
  });

  it("gives a diamond more room than a rectangle for the same text", () => {
    const rect = sizeNode({ id: "a", lane: null, shape: "rect", label: "¿Pago aprobado?", detail: null });
    const diamond = sizeNode({ id: "a", lane: null, shape: "diamond", label: "¿Pago aprobado?", detail: null });
    expect(diamond.w).toBeGreaterThan(rect.w);
    expect(diamond.h).toBeGreaterThan(rect.h);
  });
});

describe("a flow without lanes", () => {
  it("places every step without overlap and routes every arrow", async () => {
    const l = await layoutDiagram(spec(chain(12)), elk);
    expect(l.nodes).toHaveLength(12);
    expect(l.edges).toHaveLength(11);
    expect(l.lanes).toEqual([]);
    noOverlaps(l);
    for (const e of l.edges) expect(e.points.length).toBeGreaterThanOrEqual(2);
    expect(l.width).toBeGreaterThan(0);
    for (const n of l.nodes) expect(n.x + n.w).toBeLessThanOrEqual(l.width);
  });

  it("keeps the label of an arrow and the role it was given", async () => {
    const l = await layoutDiagram(spec({
      nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      edges: [{ id: "e", from: "a", to: "b", label: "sí", role: "error" }],
    }), elk);
    expect(l.edges[0].label?.text).toBe("sí");
    expect(l.edges[0].role).toBe("error");
  });

  it("handles an empty diagram, a loop and a branch that rejoins", async () => {
    expect((await layoutDiagram(spec({ nodes: [] }), elk)).nodes).toEqual([]);
    const l = await layoutDiagram(spec({
      nodes: [{ id: "a", label: "A" }, { id: "b", label: "B", shape: "diamond" }, { id: "c", label: "C" }, { id: "d", label: "D" }],
      edges: [
        { id: "1", from: "a", to: "b" }, { id: "2", from: "b", to: "c", label: "sí" },
        { id: "3", from: "b", to: "d", label: "no" }, { id: "4", from: "c", to: "d" }, { id: "5", from: "d", to: "a", role: "return" },
      ],
    }), elk);
    expect(l.edges).toHaveLength(5);
    noOverlaps(l);
  });

  it("lays out the largest diagram the server allows well within the time limit", async () => {
    const nodes = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, label: `Paso número ${i}`, detail: "detalle" }));
    const edges = Array.from({ length: 150 }, (_, i) => ({ id: `e${i}`, from: `n${i % 100}`, to: `n${(i * 7 + 3) % 100}` })).filter(e => e.from !== e.to);
    const started = Date.now();
    const l = await layoutDiagram(spec({ nodes, edges }), elk);
    expect(l.nodes).toHaveLength(100);
    noOverlaps(l);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe("a flow with lanes", () => {
  const lanes = [{ id: "user", label: "Persona" }, { id: "app", label: "App" }, { id: "db", label: "Datos" }];
  const nodes = [
    { id: "a", lane: "user", label: "Pide" }, { id: "b", lane: "app", label: "Valida" }, { id: "c", lane: "app", label: "Cobra" },
    { id: "d", lane: "db", label: "Guarda", shape: "database" }, { id: "e", lane: "user", label: "Recibe" },
  ];
  const edges = [
    { id: "1", from: "a", to: "b" }, { id: "2", from: "b", to: "c" }, { id: "3", from: "b", to: "d" },
    { id: "4", from: "c", to: "d" }, { id: "5", from: "d", to: "e" },
  ];

  it("keeps each step inside its lane, lanes in order and apart", async () => {
    const l = await layoutDiagram(spec({ lanes, nodes, edges }), elk);
    expect(l.lanes.map(b => b.id)).toEqual(["user", "app", "db"]);
    for (let i = 1; i < l.lanes.length; i++) expect(l.lanes[i].y).toBeGreaterThanOrEqual(l.lanes[i - 1].y + l.lanes[i - 1].h);
    for (const n of l.nodes) {
      const lane = l.lanes.find(b => b.id === nodes.find(x => x.id === n.id)?.lane)!;
      expect(n.y, n.id).toBeGreaterThanOrEqual(lane.y);
      expect(n.y + n.h, n.id).toBeLessThanOrEqual(lane.y + lane.h);
    }
    noOverlaps(l);
    expect(l.edges).toHaveLength(5);
    expect(l.height).toBeGreaterThanOrEqual(l.lanes[2].y + l.lanes[2].h);
  });

  it("keeps every step in its lane whatever the arrows between lanes, for many shapes of graph", async () => {
    // A small seeded generator: the same graphs on every run.
    let seed = 7;
    const next = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let round = 0; round < 12; round++) {
      const laneCount = 2 + Math.floor(next() * 5);
      const count = 6 + Math.floor(next() * 30);
      const laneList = Array.from({ length: laneCount }, (_, i) => ({ id: `l${i}`, label: `Carril ${i}` }));
      const nodeList = Array.from({ length: count }, (_, i) => ({ id: `n${i}`, lane: `l${Math.floor(next() * laneCount)}`, label: `Paso ${i}` }));
      const edgeList = Array.from({ length: Math.floor(count * 1.6) }, (_, i) => ({ id: `e${i}`, from: `n${Math.floor(next() * count)}`, to: `n${Math.floor(next() * count)}` }))
        .filter(e => e.from !== e.to);
      const l = await layoutDiagram(spec({ lanes: laneList, nodes: nodeList, edges: edgeList }), elk);
      noOverlaps(l);
      expect(l.edges.length, `round ${round}`).toBe(edgeList.length);
      // Every arrow still starts on its source's box and ends on its target's, and runs at right angles.
      const touches = (p: { x: number; y: number }, id: string) => {
        const b = l.nodes.find(n => n.id === id)!;
        const insideX = p.x >= b.x - 1 && p.x <= b.x + b.w + 1;
        const insideY = p.y >= b.y - 1 && p.y <= b.y + b.h + 1;
        const onSide = Math.abs(p.x - b.x) < 1 || Math.abs(p.x - (b.x + b.w)) < 1;
        const onEnd = Math.abs(p.y - b.y) < 1 || Math.abs(p.y - (b.y + b.h)) < 1;
        return insideX && insideY && (onSide || onEnd);
      };
      for (const e of l.edges) {
        expect(touches(e.points[0], e.from), `round ${round} edge ${e.id} start`).toBe(true);
        expect(touches(e.points[e.points.length - 1], e.to), `round ${round} edge ${e.id} end`).toBe(true);
        for (let i = 1; i < e.points.length; i++) {
          const straight = Math.abs(e.points[i].x - e.points[i - 1].x) < 1e-6 || Math.abs(e.points[i].y - e.points[i - 1].y) < 1e-6;
          expect(straight, `round ${round} edge ${e.id} segment ${i}`).toBe(true);
        }
      }
      for (const n of l.nodes) {
        const lane = l.lanes.find(b => b.id === nodeList.find(x => x.id === n.id)?.lane)!;
        expect(n.y, `round ${round} ${n.id}`).toBeGreaterThanOrEqual(lane.y);
        expect(n.y + n.h, `round ${round} ${n.id}`).toBeLessThanOrEqual(lane.y + lane.h);
      }
    }
  });

  it("draws without lanes when a step has none", async () => {
    const l = await layoutDiagram(spec({ lanes, nodes: [...nodes.slice(0, 4), { id: "e", label: "Recibe" }], edges }), elk);
    expect(l.lanes).toEqual([]);
  });
});

describe("arrows and a diamond", () => {
  const box = { x: 0, y: 0, w: 100, h: 60 };

  it("reach the outline of the diamond, not its box", () => {
    // At the middle of the right side the outline is the box's corner point; higher up it is further in.
    expect(clipToDiamond({ x: 100, y: 30 }, { x: 140, y: 30 }, box)).toEqual({ x: 100, y: 30 });
    expect(clipToDiamond({ x: 100, y: 15 }, { x: 140, y: 15 }, box)).toEqual({ x: 75, y: 15 });
    expect(clipToDiamond({ x: 0, y: 15 }, { x: -40, y: 15 }, box)).toEqual({ x: 25, y: 15 });
    expect(clipToDiamond({ x: 25, y: 60 }, { x: 25, y: 100 }, box)).toEqual({ x: 25, y: 45 });
    expect(clipToDiamond({ x: 50, y: 0 }, { x: 50, y: -40 }, box)).toEqual({ x: 50, y: 0 });
  });

  it("are routed that way for the diamonds of a diagram", async () => {
    const l = await layoutDiagram(spec({
      nodes: [{ id: "a", label: "A" }, { id: "d", label: "¿Sigue?", shape: "diamond" }, { id: "b", label: "B" }, { id: "c", label: "C" }],
      edges: [{ id: "1", from: "a", to: "d" }, { id: "2", from: "d", to: "b" }, { id: "3", from: "d", to: "c" }],
    }), elk);
    const d = l.nodes.find(n => n.id === "d")!;
    const onOutline = (p: { x: number; y: number }) =>
      Math.abs(Math.abs(p.x - (d.x + d.w / 2)) / (d.w / 2) + Math.abs(p.y - (d.y + d.h / 2)) / (d.h / 2) - 1) < 1e-6;
    expect(onOutline(l.edges[0].points[l.edges[0].points.length - 1])).toBe(true);
    expect(onOutline(l.edges[1].points[0])).toBe(true);
    expect(onOutline(l.edges[2].points[0])).toBe(true);
  });
});
