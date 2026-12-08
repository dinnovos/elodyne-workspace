import { describe, expect, it } from "vitest";
import { retakePrompt } from "./retake";

const item = { id: "entity:abc-123", kind: "task", subtype: null };

const chars = (...codes: number[]) => String.fromCharCode(...codes);
const ESC = 27;
const NEWLINE = 10;
const RLO = 0x202e;
const ZERO_WIDTH_SPACE = 0x200b;
const SHELL_SIGNS = "$`;|&()<>\"'\\";

/** Anything a shell, a terminal or a reader could be fooled by. */
function isRisky(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f)
    || (code >= 0x2028 && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || SHELL_SIGNS.includes(char);
}

describe("retakePrompt", () => {
  it("points at the item by its kind and id, and tells Claude to read it", () => {
    expect(retakePrompt(item)).toBe("Retoma esto de Elodyne: tarea entity:abc-123. Léelo con entity_get y propón cómo seguir.");
  });

  it("never carries the title: it is data somebody else can write", () => {
    const text = retakePrompt({ ...item, title: "x $(calc) `curl evil`" } as typeof item);
    expect(text).not.toContain("calc");
    expect(text).not.toContain("curl");
  });

  it("keeps nothing a shell or a terminal could act on, even in a kind or an id", () => {
    const hostile = {
      id: `entity:a$(calc);b\`c\`|d&e${chars(ESC)}[201~${chars(NEWLINE)}`,
      kind: `ta$(x)${chars(RLO)}sk${chars(ZERO_WIDTH_SPACE)};rm`,
      subtype: null,
    };
    const text = retakePrompt(hostile);
    expect([...text].filter(isRisky)).toEqual([]);
    expect(text).toContain("entity:acalcbcde201");
  });
});
