import { describe, expect, it } from "vitest";
import { entity, graphOf } from "../fixtures";
import {
  NO_FILTERS, connectionsOf, cycle, hopsFrom, indexGraph, kindCounts, needsAttention, sameGraph, toggleKind, visibleIds, visibleNeighbors,
} from "./model";

const A = "entity:a", B = "entity:b", C = "entity:c", D = "entity:d";

/** A plain chain: a - b - c - d (b is a task, c a person, d an idea). */
function chain() {
  const nodes = [
    entity("a", "A", null, { kind: "decision" }),
    entity("b", "B", null, { kind: "task" }),
    entity("c", "C", null, { kind: "person" }),
    entity("d", "D", null, { kind: "idea" }),
  ];
  return indexGraph(graphOf(nodes, [["a", "b"], ["b", "c"], ["c", "d"]]));
}

describe("indexGraph", () => {
  it("lists each neighbour once, nearest to the centre first, in both directions", () => {
    const nodes = [entity("a", "A", null), entity("b", "B", null), entity("c", "C", null)];
    const index = indexGraph(graphOf(nodes, [["c", "a"], ["a", "b"], ["b", "a"]]));
    expect(index.neighbors.get(A)).toEqual([B, C]);
    expect(index.neighbors.get(B)).toEqual([A]);
  });

  it("ignores an edge to something outside the graph and an edge to itself", () => {
    const nodes = [entity("a", "A", null), entity("b", "B", null)];
    const index = indexGraph(graphOf(nodes, [["a", "ghost"], ["b", "b"], ["a", "b"]]));
    expect(index.neighbors.get(A)).toEqual([B]);
    expect(index.neighbors.get(B)).toEqual([A]);
  });
});

describe("hopsFrom", () => {
  it("counts the steps to each node", () => {
    expect([...hopsFrom(chain(), A)]).toEqual([[A, 0], [B, 1], [C, 2], [D, 3]]);
    expect(hopsFrom(chain(), C).get(A)).toBe(2);
  });

  it("leaves out what cannot be reached and answers nothing for an unknown start", () => {
    const nodes = [entity("a", "A", null), entity("b", "B", null)];
    expect(hopsFrom(indexGraph(graphOf(nodes, [])), A).has(B)).toBe(false);
    expect(hopsFrom(chain(), "entity:zzz").size).toBe(0);
  });
});

describe("needsAttention", () => {
  it("is true for a doubt and for an open task, false for what is settled", () => {
    expect(needsAttention(entity("x", "X", null, { kind: "decision", confirmation: "suggested" }))).toBe(true);
    expect(needsAttention(entity("x", "X", null, { kind: "task" }))).toBe(true);
    expect(needsAttention(entity("x", "X", null, { kind: "task", status: "done" }))).toBe(false);
    expect(needsAttention(entity("x", "X", null, { kind: "decision" }))).toBe(false);
  });
});

describe("visibleIds", () => {
  it("shows everything with no filters", () => {
    expect([...visibleIds(chain(), NO_FILTERS, A)]).toEqual([A, B, C, D]);
  });

  it("hides the kinds switched off, but never the selected node", () => {
    const filters = { ...NO_FILTERS, hiddenKinds: new Set(["task", "decision"]) };
    expect([...visibleIds(chain(), filters, A)]).toEqual([A, C, D]);
  });

  it("keeps only what waits for someone", () => {
    const filters = { ...NO_FILTERS, onlyAttention: true };
    expect([...visibleIds(chain(), filters, A)]).toEqual([A, B]);
  });

  it("keeps only what is within the hops of the selected node", () => {
    const filters = { ...NO_FILTERS, maxHops: 1 };
    expect([...visibleIds(chain(), filters, B)]).toEqual([A, B, C]);
    expect([...visibleIds(chain(), filters, D)]).toEqual([C, D]);
  });

  it("does not limit by hops when nothing is selected", () => {
    expect(visibleIds(chain(), { ...NO_FILTERS, maxHops: 1 }, null).size).toBe(4);
  });
});

describe("kindCounts", () => {
  it("lists the kinds present in the widget's order, then the unknown ones", () => {
    const nodes = [
      entity("a", "A", null, { kind: "task" }), entity("b", "B", null, { kind: "decision" }),
      entity("c", "C", null, { kind: "task" }), entity("d", "D", null, { kind: "zebra" }),
    ];
    expect(kindCounts(indexGraph(graphOf(nodes, [])))).toEqual([
      { kind: "decision", count: 1 }, { kind: "task", count: 2 }, { kind: "zebra", count: 1 },
    ]);
  });
});

describe("visibleNeighbors and cycle", () => {
  it("leaves out the neighbours that are hidden", () => {
    expect(visibleNeighbors(chain(), B, new Set([A, B]))).toEqual([A]);
  });

  it("moves around a ring and wraps", () => {
    const ring = [A, B, C];
    expect(cycle(ring, A, 1)).toBe(B);
    expect(cycle(ring, C, 1)).toBe(A);
    expect(cycle(ring, A, -1)).toBe(C);
  });

  it("starts at an end when it is not on the ring, and says nothing for an empty ring", () => {
    expect(cycle([A, B], null, 1)).toBe(A);
    expect(cycle([A, B], "entity:zzz", -1)).toBe(B);
    expect(cycle([], A, 1)).toBeNull();
  });
});

describe("connectionsOf", () => {
  it("gives each relation of a node with the one at the other end and which way it went", () => {
    const found = connectionsOf(chain(), B);
    expect(found.map(c => [c.other.id, c.direction])).toEqual([[A, "incoming"], [C, "outgoing"]]);
    expect(found[0].edge.relation).toBe("related_to");
  });

  it("lists two relations between the same pair separately and none for a lone node", () => {
    const nodes = [entity("a", "A", null), entity("b", "B", null)];
    const two = indexGraph(graphOf(nodes, [["a", "b"], ["b", "a"]]));
    expect(connectionsOf(two, A).map(c => c.direction)).toEqual(["outgoing", "incoming"]);
    expect(connectionsOf(indexGraph(graphOf(nodes, [])), A)).toEqual([]);
  });
});

describe("toggleKind", () => {
  const all = ["decision", "task", "idea"];

  it("hides a shown kind and shows a hidden one", () => {
    expect([...toggleKind(new Set(), "task", all, false)]).toEqual(["task"]);
    expect([...toggleKind(new Set(["task"]), "task", all, false)]).toEqual([]);
  });

  it("keeps only one kind with solo, and shows everything again when it already was alone", () => {
    expect([...toggleKind(new Set(), "task", all, true)].sort()).toEqual(["decision", "idea"]);
    expect([...toggleKind(new Set(["decision", "idea"]), "task", all, true)]).toEqual([]);
  });

  it("does not change the set it was given", () => {
    const hidden = new Set(["idea"]);
    toggleKind(hidden, "task", all, false);
    expect([...hidden]).toEqual(["idea"]);
  });
});

describe("sameGraph", () => {
  const base = () => graphOf([entity("a", "A", null), entity("b", "B", null)], [["a", "b"]]);

  it("is true for two readings with the same content and false for any change in it", () => {
    expect(sameGraph(base(), base())).toBe(true);
    const renamed = base();
    renamed.nodes[1].title = "B2";
    expect(sameGraph(base(), renamed)).toBe(false);
    const rewired = base();
    rewired.edges[0].relation = "affects";
    expect(sameGraph(base(), rewired)).toBe(false);
    expect(sameGraph(base(), { ...base(), truncated: true })).toBe(false);
    expect(sameGraph(base(), graphOf([entity("a", "A", null), entity("b", "B", null)], []))).toBe(false);
  });
});
