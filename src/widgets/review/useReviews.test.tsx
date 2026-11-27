import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchReviews: vi.fn() };
});

import * as api from "./api";
import type { ReviewList } from "./api";
import { deferred } from "../history/fixtures";
import { advance, emitChange, flush } from "../history/testing";
import { reviewItem, reviewList } from "./fixtures";
import { useReviews } from "./useReviews";

const fetchReviews = vi.mocked(api.fetchReviews);
const ids = (items: { id: string }[]) => items.map(i => i.id);

beforeEach(() => {
  vi.useFakeTimers();
  fetchReviews.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("loading", () => {
  it("shows the project's open items and its components", async () => {
    fetchReviews.mockResolvedValue(reviewList([reviewItem("a"), reviewItem("b")]));
    const { result } = renderHook(() => useReviews("p1"));
    expect(result.current.loading).toBe(true);
    await flush();
    expect(ids(result.current.items)).toEqual(["a", "b"]);
    expect(result.current.components.map(c => c.title)).toEqual(["Reportes Superset", "Billing", "Search"]);
    expect(result.current.loading).toBe(false);
    expect(fetchReviews).toHaveBeenCalledWith("p1");
  });

  it("asks nothing without a project", async () => {
    const { result } = renderHook(() => useReviews(null));
    await flush();
    expect(fetchReviews).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
  });

  it("says why it could not read, and reads again on request", async () => {
    fetchReviews.mockRejectedValueOnce(new Error("server down"));
    const { result } = renderHook(() => useReviews("p1"));
    await flush();
    expect(result.current.error).toBe("server down");

    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("a")]));
    act(() => result.current.reload());
    await flush();
    expect(result.current.error).toBeNull();
    expect(ids(result.current.items)).toEqual(["a"]);
  });

  it("takes an item off the list once it is resolved", async () => {
    fetchReviews.mockResolvedValue(reviewList([reviewItem("a"), reviewItem("b")]));
    const { result } = renderHook(() => useReviews("p1"));
    await flush();
    act(() => result.current.remove("a"));
    expect(ids(result.current.items)).toEqual(["b"]);
  });
});

describe("live updates", () => {
  it("show what Claude saved with a doubt, after the changes pause", async () => {
    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("a")]));
    const { result } = renderHook(() => useReviews("p1"));
    await flush();

    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("new"), reviewItem("a")]));
    emitChange("reviews");
    await advance(500);
    expect(ids(result.current.items)).toEqual(["a"]); // still waiting for the pause
    await advance(400);
    expect(ids(result.current.items)).toEqual(["new", "a"]);
  });

  it("turn a burst into one read, and ignore what is not about reviews", async () => {
    fetchReviews.mockResolvedValue(reviewList([reviewItem("a")]));
    renderHook(() => useReviews("p1"));
    await flush();
    for (let i = 0; i < 6; i++) {
      emitChange("memory");
      await advance(100);
    }
    await advance(1_000);
    expect(fetchReviews).toHaveBeenCalledTimes(2);

    emitChange("projects");
    emitChange("people");
    await advance(2_000);
    expect(fetchReviews).toHaveBeenCalledTimes(2);
  });

  it("never let an older answer overwrite a newer one", async () => {
    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("a")]));
    const { result } = renderHook(() => useReviews("p1"));
    await flush();

    const first = deferred<ReviewList>();
    const second = deferred<ReviewList>();
    fetchReviews.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    emitChange("reviews");
    await advance(900);
    emitChange("reviews");
    await advance(900);

    await act(async () => { second.resolve(reviewList([reviewItem("newest")])); });
    await flush();
    expect(ids(result.current.items)).toEqual(["newest"]);
    await act(async () => { first.resolve(reviewList([reviewItem("stale")])); });
    await flush();
    expect(ids(result.current.items)).toEqual(["newest"]);
  });

  it("stop listening when the widget goes away", async () => {
    fetchReviews.mockResolvedValue(reviewList([]));
    const { unmount } = renderHook(() => useReviews("p1"));
    await flush();
    unmount();
    emitChange("reviews");
    await advance(2_000);
    expect(fetchReviews).toHaveBeenCalledTimes(1);
  });
});

describe("changing project", () => {
  it("leaves nothing of the last one behind, and drops its late answers", async () => {
    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("old")]));
    const { result, rerender } = renderHook(({ p }) => useReviews(p), { initialProps: { p: "p1" } });
    await flush();

    const late = deferred<ReviewList>();
    fetchReviews.mockReturnValueOnce(late.promise);
    rerender({ p: "p2" });
    await flush();
    expect(result.current.items).toEqual([]);
    expect(result.current.components).toEqual([]);

    fetchReviews.mockResolvedValueOnce(reviewList([reviewItem("new")]));
    emitChange("reviews");
    await advance(900);
    await act(async () => { late.resolve(reviewList([reviewItem("from-the-old-load")])); });
    await flush();
    expect(ids(result.current.items)).toEqual(["new"]);
  });

  it("does not carry an error over", async () => {
    fetchReviews.mockRejectedValueOnce(new Error("boom"));
    const { result, rerender } = renderHook(({ p }) => useReviews(p), { initialProps: { p: "p1" } });
    await flush();
    expect(result.current.error).toBe("boom");
    fetchReviews.mockReturnValueOnce(deferred<ReviewList>().promise);
    rerender({ p: "p2" });
    await flush();
    expect(result.current.error).toBeNull();
  });
});
