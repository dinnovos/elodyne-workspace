import { describe, expect, it } from "vitest";
import { KIND_LABEL } from "../format";
import { shapeOf2d } from "./shapes2d";

/** The kinds of entity that are nodes (commits are not). */
const KINDS = Object.keys(KIND_LABEL).filter(k => k !== "commits");

describe("the flat shapes", () => {
  it("give every kind its own, so no two are told apart only by colour", () => {
    const paths = KINDS.map(k => shapeOf2d(k).d);
    expect(new Set(paths).size).toBe(KINDS.length);
    expect(paths).not.toContain(shapeOf2d("something-new").d);
  });

  it("are closed paths with numbers a browser can draw", () => {
    for (const kind of [...KINDS, "something-new"]) {
      const { d } = shapeOf2d(kind);
      expect(d, kind).toMatch(/^M/);
      expect(d.trim(), kind).toMatch(/Z$/);
      expect(d, kind).not.toMatch(/NaN|Infinity|undefined/);
    }
  });

  it("stay around the origin, within a radius a node's size can scale", () => {
    for (const kind of KINDS) {
      const numbers = [...shapeOf2d(kind).d.matchAll(/-?\d+(?:\.\d+)?/g)].map(m => Math.abs(Number(m[0])));
      expect(Math.max(...numbers), kind).toBeLessThanOrEqual(2);
    }
  });

  it("leaves the hole of a component to the even-odd rule, and nothing else needs it", () => {
    expect(shapeOf2d("component").evenOdd).toBe(true);
    for (const kind of KINDS.filter(k => k !== "component")) expect(shapeOf2d(kind).evenOdd, kind).toBe(false);
  });

  it("does not take a name like toString for a kind", () => {
    expect(shapeOf2d("toString")).toEqual(shapeOf2d("something-new"));
    expect(shapeOf2d("__proto__")).toEqual(shapeOf2d("something-new"));
  });
});
