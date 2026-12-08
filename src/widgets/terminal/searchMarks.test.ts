import { describe, expect, it } from "vitest";
import { markMatches } from "./searchMarks";

const marked = (text: string, query: string) => markMatches(text, query).filter(p => p.match).map(p => p.text);

describe("markMatches", () => {
  it("marks the words of the search wherever they are, without caring about case or accents", () => {
    expect(marked("Decidimos el Separador de línea", "separador LINEA")).toEqual(["Separador", "línea"]);
  });

  it("keeps the text whole and in order", () => {
    const pieces = markMatches("uno dos tres", "dos");
    expect(pieces.map(p => p.text).join("")).toBe("uno dos tres");
    expect(pieces).toEqual([{ text: "uno ", match: false }, { text: "dos", match: true }, { text: " tres", match: false }]);
  });

  it("marks every appearance and nothing when there is none", () => {
    expect(marked("sí, sí y no", "si")).toEqual(["sí", "sí"]);
    expect(markMatches("nada aquí", "zzz")).toEqual([{ text: "nada aquí", match: false }]);
    expect(markMatches("texto", "  ")).toEqual([{ text: "texto", match: false }]);
  });

  it("does not break on characters made of two code units", () => {
    expect(markMatches("a 😀 b", "b").map(p => p.text).join("")).toBe("a 😀 b");
  });
});
