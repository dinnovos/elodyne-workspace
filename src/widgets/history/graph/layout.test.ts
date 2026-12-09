import { describe, expect, it } from "vitest";
import { entity, graphOf } from "../fixtures";
import { LINK_DISTANCE, layoutGraph } from "./layout";

function star(leaves: number) {
  const nodes = [entity("hub", "Hub", null), ...Array.from({ length: leaves }, (_, i) => entity(`l${i}`, `L${i}`, null))];
  return graphOf(nodes, nodes.slice(1).map(n => ["hub", n.id.replace("entity:", "")]));
}

const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("layoutGraph", () => {
  it("pins the centre at the origin", () => {
    expect(layoutGraph(star(5)).get("entity:hub")).toEqual([0, 0, 0]);
  });

  it("gives every node finite coordinates, in space", () => {
    const placed = layoutGraph(star(30));
    expect(placed.size).toBe(31);
    for (const p of placed.values()) expect(p.every(Number.isFinite)).toBe(true);
    expect([...placed.values()].some(p => Math.abs(p[2]) > 1)).toBe(true);
  });

  it("lands in the same place every time", () => {
    expect([...layoutGraph(star(12))]).toEqual([...layoutGraph(star(12))]);
  });

  it("keeps linked nodes near the link distance and unlinked ones apart", () => {
    const placed = layoutGraph(star(8));
    const hub = placed.get("entity:hub") ?? [0, 0, 0];
    for (let i = 0; i < 8; i++) {
      const leaf = placed.get(`entity:l${i}`) ?? hub;
      expect(distance(hub, leaf)).toBeGreaterThan(LINK_DISTANCE * 0.5);
      expect(distance(hub, leaf)).toBeLessThan(LINK_DISTANCE * 3);
    }
    const [a, b] = [placed.get("entity:l0"), placed.get("entity:l1")];
    expect(distance(a ?? hub, b ?? hub)).toBeGreaterThan(5);
  });

  it("ignores an edge to a node that is not there", () => {
    const g = graphOf([entity("a", "A", null), entity("b", "B", null)], [["a", "b"], ["a", "ghost"]]);
    expect(layoutGraph(g).size).toBe(2);
  });

  it("starts from the previous positions, so one more node leaves the rest where they were", () => {
    const first = layoutGraph(star(10));
    const bigger = layoutGraph(star(11), first);
    for (let i = 0; i < 10; i++) {
      const before = first.get(`entity:l${i}`) ?? [0, 0, 0];
      const after = bigger.get(`entity:l${i}`) ?? [0, 0, 0];
      expect(distance(before, after)).toBeLessThan(LINK_DISTANCE);
    }
    const reshuffled = layoutGraph(star(11));
    const moved = (m: Map<string, readonly [number, number, number]>) => {
      let total = 0;
      for (let i = 0; i < 10; i++) total += distance(first.get(`entity:l${i}`) ?? [0, 0, 0], m.get(`entity:l${i}`) ?? [0, 0, 0]);
      return total;
    };
    expect(moved(bigger)).toBeLessThan(moved(reshuffled));
  });

  it("handles a graph of one node", () => {
    expect(layoutGraph(graphOf([entity("a", "A", null)], [])).get("entity:a")).toEqual([0, 0, 0]);
  });
});
