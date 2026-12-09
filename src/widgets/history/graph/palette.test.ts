import { describe, expect, it } from "vitest";
import { luminance, parseCssColor, readPalette } from "./palette";

describe("parseCssColor", () => {
  it("reads hex, short hex, rgb and rgba", () => {
    expect(parseCssColor("#ff0000")).toEqual({ r: 1, g: 0, b: 0 });
    expect(parseCssColor("#0f0")).toEqual({ r: 0, g: 1, b: 0 });
    expect(parseCssColor(" rgb(0, 0, 255) ")).toEqual({ r: 0, g: 0, b: 1 });
    expect(parseCssColor("rgba(255, 255, 255, 0.5)")).toEqual({ r: 1, g: 1, b: 1 });
  });

  it("answers null for what it cannot read", () => {
    for (const bad of ["", "red", "var(--x)", "#12", "rgb(1,2)", "rgb(a, b, c)"]) expect(parseCssColor(bad)).toBeNull();
  });
});

describe("luminance", () => {
  it("is 0 for black and 1 for white, and green weighs more than blue", () => {
    expect(luminance({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(luminance({ r: 1, g: 1, b: 1 })).toBeCloseTo(1, 5);
    expect(luminance({ r: 0, g: 1, b: 0 })).toBeGreaterThan(luminance({ r: 0, g: 0, b: 1 }));
  });
});

/** The variables of a theme as a lookup. */
const theme = (vars: Record<string, string>) => (name: string) => vars[name] ?? "";

const DARK = theme({
  "--bg-void": "#131313", "--text-primary": "#d4d4d4", "--accent-bright": "#4db6f0", "--hw-lesson": "#9cdcfe",
  "--hw-review": "#f5b461", "--hw-decision": "#4db6f0", "--hw-other": "#a3a3a3",
});
const LIGHT = theme({
  "--bg-void": "#edede9", "--text-primary": "#252422", "--accent-bright": "#888888", "--hw-lesson": "#026397",
  "--hw-review": "#8a5300", "--hw-decision": "#0d6495", "--hw-other": "#5f5f5f",
});

describe("readPalette", () => {
  it("adds light on a dark stage, with the accent for the edges", () => {
    const p = readPalette(DARK);
    expect(p.additive).toBe(true);
    expect(p.background).toBe("#131313");
    expect(p.line).toBe("#4db6f0");
    expect(p.hot).toBe("#d4d4d4");
    expect(p.attention).toBe("#f5b461");
    expect(p.kinds.decision).toBe("#4db6f0");
  });

  it("uses ink on a light stage, whatever the theme is called", () => {
    const p = readPalette(LIGHT);
    expect(p.additive).toBe(false);
    expect(p.line).toBe("#252422");
    expect(p.particle).toBe("#252422");
    expect(p.attention).toBe("#8a5300");
    expect(p.kinds.decision).toBe("#0d6495");
  });

  it("falls back to the neutral colour for a kind the theme does not colour", () => {
    expect(readPalette(DARK).kinds.task).toBe("#a3a3a3");
  });

  it("falls back to a dark stage when the variables are missing or unreadable", () => {
    const p = readPalette(theme({ "--bg-void": "var(--nope)" }));
    expect(p.additive).toBe(true);
    expect(p.background).toBe("#131313");
  });

  it("does not list commits among the kinds", () => {
    expect(Object.keys(readPalette(DARK).kinds)).not.toContain("commits");
  });
});
