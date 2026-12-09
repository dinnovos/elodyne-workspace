// The colours of the scene, read from the theme the widget is in (CSS variables), so any theme,
// present or future, is followed without a table of themes here.

import { KIND_LABEL } from "../format";

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** `#rgb`, `#rrggbb`, `rgb(...)` or `rgba(...)` as 0-1 channels; null for anything else. */
export function parseCssColor(text: string): Rgb | null {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map(c => c + c).join("") : hex[1];
    return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255 };
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/.exec(value);
  if (!fn) return null;
  const [r, g, b] = [fn[1], fn[2], fn[3]].map(c => Math.min(255, Number(c)) / 255);
  return [r, g, b].every(Number.isFinite) ? { r, g, b } : null;
}

/** Relative luminance, 0 (black) to 1 (white). */
export function luminance({ r, g, b }: Rgb): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Below this the stage is dark: light adds to it. Above, it is paper: ink fades into it. */
const DARK_STAGE_BELOW = 0.18;

export interface GraphPalette {
  /** The stage. */
  background: string;
  /** Edges at rest. */
  line: string;
  /** Edges of the selected node. */
  hot: string;
  particle: string;
  /** What waits for someone ("por revisar", "abierta"). */
  attention: string;
  kinds: Readonly<Record<string, string>>;
  other: string;
  /** Dark stage: colours add light to it. Light stage: they are ink over it. */
  additive: boolean;
}

/** Stand-ins for a variable that is missing or unreadable (a dark stage). The only colours written out in the graph. */
export const FALLBACK_COLORS = {
  background: "#131313", ink: "#d4d4d4", line: "#4db6f0", particle: "#9cdcfe", attention: "#f5b461", other: "#a3a3a3",
};

const KIND_VARIABLES = Object.keys(KIND_LABEL).filter(k => k !== "commits");

/** `read` gives the computed value of a CSS variable (`--bg-void`...), or "" when it has none. */
export function readPalette(read: (name: string) => string): GraphPalette {
  const get = (name: string, fallback: string): string => (parseCssColor(read(name)) ? read(name).trim() : fallback);
  const background = get("--bg-void", FALLBACK_COLORS.background);
  const bg = parseCssColor(background) ?? { r: 0, g: 0, b: 0 };
  const additive = luminance(bg) < DARK_STAGE_BELOW;
  const ink = get("--text-primary", FALLBACK_COLORS.ink);
  const other = get("--hw-other", FALLBACK_COLORS.other);
  const kinds: Record<string, string> = {};
  for (const kind of KIND_VARIABLES) kinds[kind] = get(`--hw-${kind}`, other);
  return {
    background,
    line: additive ? get("--accent-bright", FALLBACK_COLORS.line) : ink,
    hot: ink,
    particle: additive ? get("--hw-lesson", FALLBACK_COLORS.particle) : ink,
    attention: get("--hw-review", FALLBACK_COLORS.attention),
    kinds,
    other,
    additive,
  };
}

/** The palette of the theme an element is in. */
export function readPaletteOf(element: Element): GraphPalette {
  const style = getComputedStyle(element);
  return readPalette(name => style.getPropertyValue(name));
}
