import { describe, expect, it } from "vitest";
import { blockId, blockTitle, splitBlocks } from "./blocks";

describe("splitBlocks", () => {
  it("cuts paragraphs, headings, each list item and keeps fenced code whole", () => {
    const text = [
      "## Plan", "", "First paragraph", "still the first.", "",
      "- one", "  nested detail", "- two", "1. three", "",
      "```ts", "const a = 1;", "", "const b = 2;", "```", "", "Last.",
    ].join("\n");
    const blocks = splitBlocks(text);
    expect(blocks.map(b => b.kind)).toEqual(["heading", "paragraph", "item", "item", "item", "code", "paragraph"]);
    expect(blocks[1].text).toBe("First paragraph\nstill the first.");
    expect(blocks[2].text).toBe("- one\n  nested detail");
    expect(blocks[5].text).toBe("```ts\nconst a = 1;\n\nconst b = 2;\n```");
    expect(blocks.map(b => b.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("keeps an unfinished code fence as one block and drops blank text", () => {
    expect(splitBlocks("```\nopen\nforever").map(b => b.kind)).toEqual(["code"]);
    expect(splitBlocks("  \n\n")).toEqual([]);
  });

  it("names blocks by message and position", () => {
    expect(blockId("abc-1", 3)).toBe("abc-1#3");
  });
});

describe("blockTitle", () => {
  it("drops list markers, hashes and emphasis and cuts a long line", () => {
    expect(blockTitle("- **Usar** `puntaje` ponderado")).toBe("Usar puntaje ponderado");
    expect(blockTitle("## Título")).toBe("Título");
    const long = blockTitle("x".repeat(200));
    expect(long.length).toBe(80);
    expect(long.endsWith("…")).toBe(true);
  });
});
