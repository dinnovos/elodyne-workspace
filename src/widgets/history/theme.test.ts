// The widgets' colors, read from the real stylesheets: every text color must be readable in both
// themes, and nothing may paint white text on a light surface. Found in the audit: type labels at
// 1.4:1 on the light theme, and item titles that were white on white. The History widget and the
// review widget share their colors (semantic-colors.css) and both are checked here.

import { describe, expect, it } from "vitest";
import semantic from "../semantic-colors.css?raw";
import { KIND_KEYS, kindColorVariable } from "../kinds";
import historyCss from "./HistoryWidget.css?raw";
import reviewCss from "../review/ReviewWidget.css?raw";
import badgeCss from "../review/ReviewBadge.css?raw";
import conversationsCss from "../conversations/ConversationsWidget.css?raw";
import tokens from "../../design/tokens.css?raw";
import formatSource from "./format.ts?raw";
import timelineSource from "./Timeline.tsx?raw";
import activityMapSource from "./ActivityMap.tsx?raw";
import relationsGraphSource from "./RelationsGraph.tsx?raw";
import relationsViewSource from "./RelationsView.tsx?raw";
import attentionBandSource from "./AttentionBand.tsx?raw";
import graphScene2dSource from "./graph/scene2d.ts?raw";
import graphSceneSource from "./graph/scene.ts?raw";
import widgetSource from "./HistoryWidget.tsx?raw";
import detailSource from "./Detail.tsx?raw";
import searchSource from "./EntitySearch.tsx?raw";
import filterMenuSource from "./FilterMenu.tsx?raw";
import iconsSource from "./icons.tsx?raw";
import reviewCardSource from "../review/ReviewCard.tsx?raw";
import reviewWidgetSource from "../review/ReviewWidget.tsx?raw";
import reviewBadgeSource from "../review/ReviewBadge.tsx?raw";
import conversationsSource from "../conversations/ConversationsWidget.tsx?raw";

const MIN_TEXT = 4.5;
const MIN_GRAPHIC = 3;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The custom properties in the body of a rule. */
function propertiesOf(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** The selector and properties of the first rule of a sheet whose selector satisfies `test`. */
function ruleWhere(source: string, test: (selector: string) => boolean): { selector: string; props: Record<string, string> } {
  for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (test(selector)) return { selector, props: propertiesOf(m[2]) };
  }
  throw new Error("no such rule");
}

/** The themes of the app, each with the custom properties its rule in tokens.css declares. */
function themeTokens(): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  out.set("dark", ruleWhere(tokens, s => s === ":root").props);
  for (const m of tokens.matchAll(/(?:^|\n)\.theme-([\w-]+)\s*\{([^}]*)\}/g)) out.set(m[1], propertiesOf(m[2]));
  return out;
}

/** `#rrggbb` or `rgba(r, g, b, a)` as [r, g, b, alpha], channels on 0-255 and alpha on 0-1. */
function parseColor(value: string): [number, number, number, number] {
  const hex = /^#([0-9a-fA-F]{6})$/.exec(value);
  if (hex) {
    const [r, g, b] = [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16));
    return [r, g, b, 1];
  }
  const rgba = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/.exec(value);
  if (!rgba) throw new Error(`not a color: ${value}`);
  return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
}

/** A background as an opaque `#rrggbb`: a translucent one is laid over the theme's void. */
function opaque(value: string, theme: string): string {
  const [r, g, b, a] = parseColor(value);
  const [vr, vg, vb] = parseColor(theme);
  const mix = (top: number, under: number) => Math.round(top * a + under * (1 - a));
  return "#" + [mix(r, vr), mix(g, vg), mix(b, vb)].map(c => c.toString(16).padStart(2, "0")).join("");
}

/** What a widget of a theme can be painted over: the void and the surfaces, focused and idle. */
const SURFACES = ["--bg-void", "--bg-surface", "--bg-raised", "--bg-overlay", "--glass-active-bg", "--glass-idle-bg"];
function backgroundsOf(theme: Record<string, string>): string[] {
  const found = SURFACES.flatMap(name => (/^(#|rgba?\()/.test(theme[name] ?? "") ? [opaque(theme[name], theme["--bg-void"])] : []));
  return [...new Set(found)];
}

/** A theme is light when its void is, the same rule the graph's scene uses to pick its stage. */
const LIGHT_VOID = 0.18;
const THEMES = themeTokens();
const isLight = (theme: Record<string, string>) => luminance(theme["--bg-void"]) >= LIGHT_VOID;

const darkRule = ruleWhere(semantic, selector => selector === ".hw-root, .rv-root, .cv-root");
const lightRule = ruleWhere(semantic, selector => selector.includes(".theme-"));
const dark = darkRule.props;
const light = lightRule.props;

const MIN_THEMES = 10;
const NOT_TEXT = new Set(["--hw-on-accent-bg", "--hw-bar", "--hw-warn-line", "--hw-warn-wash"]);
const textColors = Object.keys(dark).filter(name => name.startsWith("--hw-") && !NOT_TEXT.has(name));
const themeNames = [...THEMES.keys()];
const lightThemes = themeNames.filter(name => isLight(THEMES.get(name)!));

describe("the colors that carry meaning", () => {
  it("are defined for both sets, the same ones", () => {
    expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort());
    expect(textColors.length).toBeGreaterThan(12);
  });

  it("see every theme of the app (a theme missing from the scan would go unchecked)", () => {
    expect(themeNames.length).toBeGreaterThanOrEqual(MIN_THEMES);
    expect(lightThemes).toContain("light");
    expect(lightThemes.length).toBeGreaterThan(1);
  });

  it("give the light set to exactly the light themes, and the dark set to the rest", () => {
    const given = [...lightRule.selector.matchAll(/\.theme-([\w-]+) \.hw-root/g)].map(m => m[1]);
    expect(given.sort()).toEqual([...lightThemes].sort());
    for (const klass of [".rv-root", ".cv-root"]) {
      for (const name of lightThemes) expect(lightRule.selector, `${name} ${klass}`).toContain(`.theme-${name} ${klass}`);
    }
  });

  describe.each(themeNames)("in the %s theme", name => {
    const theme = THEMES.get(name)!;
    const colors = isLight(theme) ? light : dark;
    const backgrounds = backgroundsOf(theme);

    it("has surfaces to check against", () => {
      expect(backgrounds.length).toBeGreaterThanOrEqual(2);
    });

    it.each(textColors)("%s can be read, also on an idle widget", color => {
      for (const bg of backgrounds) {
        expect(contrast(colors[color], bg), `${color} ${colors[color]} on ${bg}`).toBeGreaterThanOrEqual(MIN_TEXT);
      }
    });

    it("keeps the activity bars, which are data, visible against its surfaces", () => {
      if (!isLight(theme)) return;
      for (const bg of backgrounds) {
        expect(contrast(colors["--hw-bar"], bg), `bars on ${bg}`).toBeGreaterThanOrEqual(MIN_GRAPHIC);
      }
    });
  });

  it("makes white text readable where it sits on the accent (tabs, buttons, the new-items pill, counters), in every theme", () => {
    expect(dark["--hw-on-accent-bg"]).toBe("var(--accent)");
    for (const name of themeNames) {
      const theme = THEMES.get(name)!;
      // A theme's own rule wins over the set its brightness gives it.
      const own = [...semantic.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(m => m[1].includes(`.theme-${name} .hw-root`) && !m[1].includes(".theme-light"))
        .map(m => propertiesOf(m[2])["--hw-on-accent-bg"])
        .find(Boolean);
      const set = own ?? (isLight(theme) ? light : dark)["--hw-on-accent-bg"];
      const onAccent = set === "var(--accent)" ? theme["--accent"] : set;
      expect(contrast("#ffffff", onAccent), `${name}: white on ${onAccent}`).toBeGreaterThanOrEqual(MIN_TEXT);
    }
  });
});

const STYLESHEETS: [string, string][] = [["HistoryWidget.css", historyCss], ["ReviewWidget.css", reviewCss], ["ReviewBadge.css", badgeCss], ["ConversationsWidget.css", conversationsCss]];

describe.each(STYLESHEETS)("%s", (_name, css) => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));

  it("is really read (an empty import would make every check below pass)", () => {
    expect(rules.length).toBeGreaterThanOrEqual(2);
  });

  it("never paints text white except on the accent background", () => {
    const offenders = rules
      .filter(r => /(^|[\s;])color:\s*var\(--color-white\)/.test(r.body))
      .filter(r => !r.body.includes("var(--hw-on-accent-bg)"))
      .map(r => r.selector);
    expect(offenders).toEqual([]);
  });

  it("has no fixed text colors of its own", () => {
    const fixed = rules.filter(r => /(^|[\s;])color:\s*(#|rgb)/.test(r.body)).map(r => r.selector);
    expect(fixed).toEqual([]);
  });

  it("only uses colors the shared sheet defines", () => {
    const used = new Set([...css.matchAll(/var\((--hw-[\w-]+)\)/g)].map(m => m[1]));
    for (const name of used) expect(Object.keys(dark), name).toContain(name);
  });
});

describe("the code", () => {
  const SOURCES: [string, string][] = [
    ["format.ts", formatSource], ["Timeline.tsx", timelineSource], ["ActivityMap.tsx", activityMapSource], ["RelationsGraph.tsx", relationsGraphSource], ["RelationsView.tsx", relationsViewSource], ["AttentionBand.tsx", attentionBandSource], ["graph/scene.ts", graphSceneSource], ["graph/scene2d.ts", graphScene2dSource], ["HistoryWidget.tsx", widgetSource], ["Detail.tsx", detailSource], ["EntitySearch.tsx", searchSource], ["FilterMenu.tsx", filterMenuSource], ["icons.tsx", iconsSource],
    ["ReviewCard.tsx", reviewCardSource], ["ReviewWidget.tsx", reviewWidgetSource], ["ReviewBadge.tsx", reviewBadgeSource],
    ["ConversationsWidget.tsx", conversationsSource],
  ];

  it("has no fixed colors: they come from the variables", () => {
    for (const [file, source] of SOURCES) {
      expect(source.match(/#[0-9a-fA-F]{6}\b/g), `${file} has fixed colors`).toBeNull();
    }
  });

  it("only names variables that exist in both themes", () => {
    const used = new Set(SOURCES.flatMap(([, s]) => [...s.matchAll(/var\((--hw-[\w-]+)\)/g)].map(m => m[1])));
    // The colour of each kind is built from its name (kinds.ts), so those are named here, not read from the code.
    for (const kind of KIND_KEYS) used.add(/var\((--hw-[\w-]+)\)/.exec(kindColorVariable(kind))?.[1] ?? "");
    expect(used.size).toBeGreaterThan(10);
    for (const name of used) {
      expect(Object.keys(dark), `${name} (dark)`).toContain(name);
      expect(Object.keys(light), `${name} (light)`).toContain(name);
    }
  });
});
