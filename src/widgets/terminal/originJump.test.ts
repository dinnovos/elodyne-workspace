import { describe, expect, it } from "vitest";
import { jumpTargetOf } from "./originJump";
import { SEARCH_MAX_CHARS } from "./transcriptApi";

describe("jumpTargetOf", () => {
  it("knows the exact message when the item kept its place", () => {
    expect(jumpTargetOf({ origin: { kind: "conversation", seq: 7 } })).toEqual({ seq: 7 });
  });

  it("knows the words when that is all an agent left", () => {
    expect(jumpTargetOf({ origin: { kind: "conversation", quote: "  vamos a usar puntaje  " } })).toEqual({ quote: "vamos a usar puntaje" });
  });

  it("keeps both, and cuts a quote down to what the search accepts", () => {
    const target = jumpTargetOf({ origin: { seq: 0, quote: "x".repeat(SEARCH_MAX_CHARS + 50) } });
    expect(target?.seq).toBe(0);
    expect(target?.quote).toHaveLength(SEARCH_MAX_CHARS);
  });

  it("has nowhere to go for an item with no origin, an empty quote or a place that is not a number", () => {
    expect(jumpTargetOf({ origin: null })).toBeNull();
    expect(jumpTargetOf({ origin: { kind: "app" } })).toBeNull();
    expect(jumpTargetOf({ origin: { quote: "   " } })).toBeNull();
    expect(jumpTargetOf({ origin: { seq: -1 } })).toBeNull();
    expect(jumpTargetOf({ origin: { seq: 1.5 } })).toBeNull();
    expect(jumpTargetOf({ origin: { seq: "7" as unknown as number } })).toBeNull();
  });
});
