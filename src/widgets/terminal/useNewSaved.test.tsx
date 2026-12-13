import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { entity } from "../history/fixtures";
import { NEW_SAVED_MS, useNewSaved } from "./useNewSaved";

const a = entity("a", "A", null);
const b = entity("b", "B", null);
const c = entity("c", "C", null);

beforeEach(() => { vi.useFakeTimers(); });

describe("what is new in the saved items", () => {
  it("is not news what was there at the first reading, and is what comes after", () => {
    const { result, rerender } = renderHook(({ items }) => useNewSaved(items, "k"), { initialProps: { items: null as typeof a[] | null } });
    rerender({ items: [a] });
    expect(result.current.fresh).toEqual([]);
    rerender({ items: [a, b] });
    expect(result.current.fresh.map(e => e.id)).toEqual(["entity:b"]);
    rerender({ items: [a, b, c] });
    expect(result.current.fresh.map(e => e.id)).toEqual(["entity:b", "entity:c"]);
  });

  it("does not repeat what was seen once, even if it goes away and comes back", () => {
    const { result, rerender } = renderHook(({ items }) => useNewSaved(items, "k"), { initialProps: { items: [a] as typeof a[] | null } });
    rerender({ items: [a, b] });
    act(() => result.current.dismiss());
    rerender({ items: [a] });
    rerender({ items: [a, b] });
    expect(result.current.fresh).toEqual([]);
  });

  it("goes by itself after a while, and starts over with another conversation", () => {
    const { result, rerender } = renderHook(({ items, key }) => useNewSaved(items, key), { initialProps: { items: [a] as typeof a[] | null, key: "k1" } });
    rerender({ items: [a, b], key: "k1" });
    expect(result.current.fresh).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(NEW_SAVED_MS + 10); });
    expect(result.current.fresh).toEqual([]);
    rerender({ items: [a, b], key: "k1" });
    rerender({ items: [c], key: "k2" });
    expect(result.current.fresh).toEqual([]);
    rerender({ items: [c, a], key: "k2" });
    expect(result.current.fresh.map(e => e.id)).toEqual(["entity:a"]);
  });
});
