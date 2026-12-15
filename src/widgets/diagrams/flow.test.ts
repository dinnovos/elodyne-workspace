import { describe, expect, it } from "vitest";
import { buildFlowIndex, pathThrough, type FlowGraph } from "./flow";

const graph = (nodes: string[], edges: [string, string, string][]): FlowGraph => ({
  nodes: nodes.map(id => ({ id })),
  edges: edges.map(([id, from, to]) => ({ id, from, to })),
});
const ids = (set: Set<string>) => [...set].sort();

// a → b → c → e,  b → d → e,  x → y (apart)
const FLOW = graph(["a", "b", "c", "d", "e", "x", "y"], [
  ["1", "a", "b"], ["2", "b", "c"], ["3", "c", "e"], ["4", "b", "d"], ["5", "d", "e"], ["6", "x", "y"],
]);

describe("the path through a step", () => {
  const index = buildFlowIndex(FLOW);

  it("holds what leads to it, what it leads to, and the arrows between", () => {
    const path = pathThrough(index, "c");
    expect(ids(path.nodes)).toEqual(["a", "b", "c", "e"]);
    expect(ids(path.edges)).toEqual(["1", "2", "3"]);
  });

  it("does not hold the other branch or what is apart", () => {
    const path = pathThrough(index, "c");
    expect(path.nodes.has("d")).toBe(false);
    expect(path.nodes.has("x")).toBe(false);
    expect(path.edges.has("4")).toBe(false);
  });

  it("of a start reaches everything after it, of an end everything before it", () => {
    expect(ids(pathThrough(index, "a").nodes)).toEqual(["a", "b", "c", "d", "e"]);
    expect(ids(pathThrough(index, "e").nodes)).toEqual(["a", "b", "c", "d", "e"]);
    expect(ids(pathThrough(index, "y").nodes)).toEqual(["x", "y"]);
  });

  it("is only the step itself when nothing touches it", () => {
    const alone = pathThrough(buildFlowIndex(graph(["a"], [])), "a");
    expect(ids(alone.nodes)).toEqual(["a"]);
    expect(alone.edges.size).toBe(0);
  });

  it("is empty for a step that is not in the diagram", () => {
    const path = pathThrough(index, "zz");
    expect(path.nodes.size).toBe(0);
    expect(path.edges.size).toBe(0);
  });

  it("goes round a loop once and ends", () => {
    const loop = buildFlowIndex(graph(["a", "b", "c"], [["1", "a", "b"], ["2", "b", "c"], ["3", "c", "a"]]));
    const path = pathThrough(loop, "b");
    expect(ids(path.nodes)).toEqual(["a", "b", "c"]);
    expect(ids(path.edges)).toEqual(["1", "2", "3"]);
  });

  it("copes with an arrow to a step that is not there", () => {
    const odd = buildFlowIndex(graph(["a"], [["1", "a", "ghost"]]));
    expect(ids(pathThrough(odd, "a").nodes)).toEqual(["a", "ghost"]);
  });
});
