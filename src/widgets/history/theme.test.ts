// The widgets' colors, read from the real stylesheets: every text color must be readable in both
// themes, and nothing may paint white text on a light surface. Found in the audit: type labels at
// 1.4:1 on the light theme, and item titles that were white on white. The History widget and the
// review widget share their colors (semantic-colors.css) and both are checked here.

import { describe, expect, it } from "vitest";
import semantic from "../semantic-colors.css?raw";
import historyCss from "./HistoryWidget.css?raw";
import reviewCss from "../review/ReviewWidget.css?raw";
import badgeCss from "../review/ReviewBadge.css?raw";
import conversationsCss from "../conversations/ConversationsWidget.css?raw";
import tokens from "../../design/tokens.css?raw";
import formatSource from "./format.ts?raw";
import timelineSource from "./Timeline.tsx?raw";
import relationsSource from "./Relations.tsx?raw";
import relationsGraphSource from "./RelationsGraph.tsx?raw";
import relationsViewSource from "./RelationsView.tsx?raw";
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

/** The custom properties declared in the first rule that has this selector. */
function declarations(source: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(source);
  if (!rule) throw new Error(`no rule for ${selector}`);
  const out: Record<string, string> = {};
  for (const m of rule[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const dark = declarations(semantic, ".hw-root, .rv-root, .cv-root");
const light = declarations(semantic, ".theme-light .hw-root, .theme-light .rv-root, .theme-light .cv-root");
const accentDark = /--accent:\s*(#[0-9a-fA-F]{6})/.exec(tokens)![1];

// Backgrounds a widget can have: focused and idle, in each theme.
const DARK_BACKGROUNDS = ["#252526", "#1e1e1e"];
const LIGHT_BACKGROUNDS = ["#ffffff", "#edede9", "#e2ddd7"];

const NOT_TEXT = new Set(["--hw-on-accent-bg", "--hw-bar", "--hw-warn-line", "--hw-warn-wash"]);
const textColors = Object.keys(dark).filter(name => name.startsWith("--hw-") && !NOT_TEXT.has(name));

describe("the colors that carry meaning", () => {
  it("are defined for both themes, the same set", () => {
    expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort());
    expect(textColors.length).toBeGreaterThan(12);
  });

  it.each(textColors)("%s can be read in the dark theme", name => {
    for (const bg of DARK_BACKGROUNDS) {
      expect(contrast(dark[name], bg), `${name} ${dark[name]} on ${bg}`).toBeGreaterThanOrEqual(MIN_TEXT);
    }
  });

  it.each(textColors)("%s can be read in the light theme, also on an idle widget", name => {
    for (const bg of LIGHT_BACKGROUNDS) {
      expect(contrast(light[name], bg), `${name} ${light[name]} on ${bg}`).toBeGreaterThanOrEqual(MIN_TEXT);
    }
  });

  it("make white text readable where it sits on the accent (tabs, buttons, the new-items pill, counters)", () => {
    expect(contrast("#ffffff", accentDark)).toBeGreaterThanOrEqual(MIN_TEXT);
    expect(dark["--hw-on-accent-bg"]).toBe("var(--accent)");
    expect(contrast("#ffffff", light["--hw-on-accent-bg"])).toBeGreaterThanOrEqual(MIN_TEXT);
  });

  it("keep the activity bars, which are data, visible against the light surfaces", () => {
    for (const bg of LIGHT_BACKGROUNDS) {
      expect(contrast(light["--hw-bar"], bg), `bars on ${bg}`).toBeGreaterThanOrEqual(MIN_GRAPHIC);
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
    ["format.ts", formatSource], ["Timeline.tsx", timelineSource], ["Relations.tsx", relationsSource], ["RelationsGraph.tsx", relationsGraphSource], ["RelationsView.tsx", relationsViewSource], ["graph/scene.ts", graphSceneSource], ["HistoryWidget.tsx", widgetSource], ["Detail.tsx", detailSource], ["EntitySearch.tsx", searchSource], ["FilterMenu.tsx", filterMenuSource], ["icons.tsx", iconsSource],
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
    expect(used.size).toBeGreaterThan(10);
    for (const name of used) {
      expect(Object.keys(dark), `${name} (dark)`).toContain(name);
      expect(Object.keys(light), `${name} (light)`).toContain(name);
    }
  });
});
