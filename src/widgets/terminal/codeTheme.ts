// The code editor's colours, read from the theme the widget is in (CSS variables), so every theme, present or
// future, is followed without a table of themes here. Pure: the caller says how to read a variable.

import { luminance, parseCssColor, type Rgb } from "../history/graph/palette";

export interface EditorTheme {
  /** Monaco's built-in theme the colours below are laid over. */
  base: "vs" | "vs-dark";
  /** Monaco colour keys, each `#rrggbb` or `#rrggbbaa`. */
  colors: Record<string, string>;
}

/** Below this luminance the editor's background is dark. */
const DARK_BELOW = 0.18;
const FALLBACK = { background: "#1e1e1e", text: "#d4d4d4", accent: "#007acc" };

function hex({ r, g, b }: Rgb, alpha = 1): string {
  const byte = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}${alpha >= 1 ? "" : byte(alpha)}`;
}

export function editorThemeOf(read: (name: string) => string): EditorTheme {
  const color = (name: string, fallback: string): Rgb => parseCssColor(read(name)) ?? (parseCssColor(fallback) as Rgb);
  const background = color("--bg-raised", FALLBACK.background);
  const text = color("--text-primary", FALLBACK.text);
  const accent = color("--accent", FALLBACK.accent);
  return {
    base: luminance(background) < DARK_BELOW ? "vs-dark" : "vs",
    colors: {
      "editor.background": hex(background),
      "editor.foreground": hex(text),
      "editorGutter.background": hex(background),
      "editorLineNumber.foreground": hex(text, 0.45),
      "editorLineNumber.activeForeground": hex(text, 0.85),
      "editor.lineHighlightBackground": hex(text, 0.06),
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": hex(accent, 0.35),
      "editor.inactiveSelectionBackground": hex(accent, 0.2),
      "editor.findMatchBackground": hex(accent, 0.4),
      "editor.findMatchHighlightBackground": hex(accent, 0.2),
      "editorCursor.foreground": hex(text),
      "editorBracketMatch.background": hex(accent, 0.25),
      "editorBracketMatch.border": hex(accent, 0.6),
      "editorIndentGuide.background1": hex(text, 0.12),
      "editorIndentGuide.activeBackground1": hex(text, 0.3),
      "editorWidget.background": hex(background),
      "editorWidget.border": hex(text, 0.2),
      "input.background": hex(text, 0.08),
      "input.foreground": hex(text),
      "focusBorder": hex(accent),
      "scrollbarSlider.background": hex(text, 0.2),
      "scrollbarSlider.hoverBackground": hex(text, 0.3),
      "scrollbarSlider.activeBackground": hex(text, 0.4),
    },
  };
}
