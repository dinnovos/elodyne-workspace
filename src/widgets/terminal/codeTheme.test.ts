import { describe, expect, it } from "vitest";
import { editorThemeOf } from "./codeTheme";

const theme = (vars: Record<string, string>) => editorThemeOf(name => vars[name] ?? "");
const DARK = { "--bg-raised": "rgba(37, 37, 38, 0.94)", "--text-primary": "#d4d4d4", "--accent": "#007acc" };
const LIGHT = { "--bg-raised": "#FFFFFF", "--text-primary": "#1f1f1f", "--accent": "#0066b8" };
const COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/;

describe("the editor's theme", () => {
  it("takes the editor's page and ink from the widget's variables", () => {
    const dark = theme(DARK);
    expect(dark.base).toBe("vs-dark");
    expect(dark.colors["editor.background"]).toBe("#252526");
    expect(dark.colors["editor.foreground"]).toBe("#d4d4d4");
    const light = theme(LIGHT);
    expect(light.base).toBe("vs");
    expect(light.colors["editor.background"]).toBe("#ffffff");
    expect(light.colors["editor.foreground"]).toBe("#1f1f1f");
  });

  it("is light or dark by the background's luminance, so a theme that was never listed is followed too", () => {
    expect(theme({ ...DARK, "--bg-raised": "#0b1020" }).base).toBe("vs-dark");
    expect(theme({ ...LIGHT, "--bg-raised": "#fdf6e3" }).base).toBe("vs");
  });

  it("gives every colour in a form Monaco accepts, in either theme", () => {
    for (const vars of [DARK, LIGHT]) {
      for (const [key, value] of Object.entries(theme(vars).colors)) expect(value, key).toMatch(COLOR);
    }
  });

  it("marks the selection and the matches with the accent, translucent, so the text stays readable", () => {
    const { colors } = theme(DARK);
    expect(colors["editor.selectionBackground"]).toBe("#007acc59");
    expect(colors["editor.findMatchBackground"]).toBe("#007acc66");
  });

  it("falls back to a dark editor when the variables cannot be read", () => {
    const empty = theme({});
    expect(empty.base).toBe("vs-dark");
    for (const value of Object.values(empty.colors)) expect(value).toMatch(COLOR);
  });
});
