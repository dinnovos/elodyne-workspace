import { describe, expect, it } from "vitest";
import { entity, graphOf } from "../fixtures";
import { NO_FILTERS, indexGraph, visibleIds } from "./model";
import { inRange, instantAtStep, instantOf, rangeBetween, stepAt, timeBuckets, timeSpan } from "./time";

const DAY = 86_400_000;
const START = Date.parse("2026-11-01T12:00:00Z");
const at = (days: number) => new Date(START + days * DAY).toISOString();

const nodes = [
  entity("a", "A", at(0)),
  entity("b", "B", at(1)),
  entity("c", "C", at(9)),
  entity("d", "D", at(10)),
  entity("p", "Ana", null, { kind: "person" }),
];
const index = indexGraph(graphOf(nodes, [["a", "b"], ["b", "c"], ["c", "d"], ["a", "p"]]));

describe("timeSpan", () => {
  it("runs from the earliest to the latest dated node", () => {
    expect(timeSpan(index)).toEqual({ min: START, max: START + 10 * DAY });
  });

  it("is nothing when there is no choice to make", () => {
    expect(timeSpan(indexGraph(graphOf([entity("a", "A", at(0)), entity("p", "Ana", null)], [])))).toBeNull();
    expect(timeSpan(indexGraph(graphOf([entity("a", "A", at(0)), entity("b", "B", at(0))], [])))).toBeNull();
  });

  it("ignores a date that cannot be read", () => {
    expect(instantOf(entity("x", "X", "not a date"))).toBeNull();
    expect(instantOf(entity("x", "X", null))).toBeNull();
  });
});

describe("timeBuckets", () => {
  it("counts the dated nodes in each slice, the end of the span in the last one", () => {
    const span = timeSpan(index)!;
    expect(timeBuckets(index, span, 2)).toEqual([2, 2]);
    expect(timeBuckets(index, span, 10)).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 2]);
  });
});

describe("steps and ranges", () => {
  const span = { min: 0, max: 1000 };

  it("map a step to an instant and back", () => {
    expect(instantAtStep(span, 10, 0)).toBe(0);
    expect(instantAtStep(span, 10, 5)).toBe(500);
    expect(instantAtStep(span, 10, 10)).toBe(1000);
    expect(stepAt(span, 10, 500)).toBe(5);
    expect(stepAt(span, 10, -50)).toBe(0);
    expect(stepAt(span, 10, 5000)).toBe(10);
  });

  it("make a range, in either order, and none when it takes in everything", () => {
    expect(rangeBetween(span, 10, 2, 6)).toEqual({ from: 200, to: 600 });
    expect(rangeBetween(span, 10, 6, 2)).toEqual({ from: 200, to: 600 });
    expect(rangeBetween(span, 10, 0, 10)).toBeNull();
    expect(rangeBetween(span, 10, 0, 9)).toEqual({ from: 0, to: 900 });
  });
});

describe("the range as a filter", () => {
  it("keeps what is inside, both ends included, and what has no date", () => {
    const range = { from: START + DAY, to: START + 9 * DAY };
    expect(inRange(nodes[0], range)).toBe(false);
    expect(inRange(nodes[1], range)).toBe(true);
    expect(inRange(nodes[2], range)).toBe(true);
    expect(inRange(nodes[3], range)).toBe(false);
    expect(inRange(nodes[4], range)).toBe(true);
  });

  it("hides the rest from the graph, but never the selected node", () => {
    const filters = { ...NO_FILTERS, range: { from: START + DAY, to: START + 9 * DAY } };
    expect([...visibleIds(index, filters, null)].sort()).toEqual(["entity:b", "entity:c", "entity:p"]);
    expect(visibleIds(index, filters, "entity:a").has("entity:a")).toBe(true);
  });
});
