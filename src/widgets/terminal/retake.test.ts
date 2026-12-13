import { describe, expect, it } from "vitest";
import { analyzePrompt, mentionPrompt, readPrompt, retakePrompt } from "./retake";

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

describe("analyzePrompt", () => {
  const source = { id: "entity:abc-123", kind: "source", subtype: "meeting" };

  it("points at the source by its kind and id and asks what falls to the person", () => {
    expect(analyzePrompt(source)).toBe(
      "Analiza esta fuente de Elodyne: reunión entity:abc-123. Léela entera con entity_get y full=true, extrae lo importante: decisiones, tareas y preguntas. Dime qué me toca hacer a mí.",
    );
  });

  it("never carries the title or the text: a source is written by someone else", () => {
    const text = analyzePrompt({ ...source, title: "x $(calc)", content: "`curl evil`" } as typeof source);
    expect(text).not.toContain("calc");
    expect(text).not.toContain("curl");
  });

  it("keeps nothing a shell or a terminal could act on, even in a kind or an id", () => {
    const hostile = { id: `entity:a$(calc);b${chars(ESC)}[201~${chars(NEWLINE)}`, kind: `so$(x)${chars(RLO)}urce`, subtype: null };
    expect([...analyzePrompt(hostile)].filter(isRisky)).toEqual([]);
  });
});

describe("readPrompt", () => {
  const document = { id: "entity:abc-123", kind: "source", subtype: "meeting" };

  it("points at the document by its kind and id and asks Claude to read it and keep it in mind", () => {
    expect(readPrompt(document)).toBe(
      "Lee este documento de Elodyne: reunión entity:abc-123. Léelo entero con entity_get y full=true y tenlo en cuenta en esta conversación.",
    );
  });

  it("never carries the title or the text: a document is written by someone else", () => {
    const text = readPrompt({ ...document, title: "x $(calc)", content: "`curl evil`" } as typeof document);
    expect(text).not.toContain("calc");
    expect(text).not.toContain("curl");
  });

  it("keeps nothing a shell or a terminal could act on, even in a kind or an id", () => {
    const hostile = { id: `entity:a$(calc);b${chars(ESC)}[201~${chars(NEWLINE)}`, kind: `so$(x)${chars(RLO)}urce`, subtype: null };
    expect([...readPrompt(hostile)].filter(isRisky)).toEqual([]);
  });
});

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

describe("mentionPrompt", () => {
  it("points at the item by its kind and id and asks Claude to read it before going on", () => {
    expect(mentionPrompt(item)).toBe("Ten presente esto de Elodyne: tarea entity:abc-123. Léelo con entity_get antes de seguir.");
  });

  it("never carries the title or the text, and nothing a shell could act on", () => {
    const hostile = { id: `entity:a$(calc);b${chars(ESC)}[201~${chars(NEWLINE)}`, kind: `ta$(x)${chars(RLO)}sk`, subtype: null, title: "x $(boom)" };
    const text = mentionPrompt(hostile);
    expect(text).not.toContain("boom");
    expect([...text].filter(isRisky)).toEqual([]);
  });
});
