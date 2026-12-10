// The History widget's data, test by test against what the audit found. The network is a mock
// whose answers each test controls, including the order in which they arrive.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, fetchTimeline: vi.fn(), fetchSummary: vi.fn() };
});

import * as api from "./api";
import type { TimelineFilters, TimelineItem, TimelinePage } from "./api";
import { commitItem, deferred, entityItem, page, summary } from "./fixtures";
import { advance, emitChange, flush } from "./testing";
import { mergeItems, useHistory } from "./useHistory";

const fetchTimeline = vi.mocked(api.fetchTimeline);
const fetchSummary = vi.mocked(api.fetchSummary);

const NO_FILTERS: TimelineFilters = { kinds: null, person: null, q: "" };
const titles = (items: TimelineItem[]) => items.map(i => (i.type === "entity" ? i.entity.title : i.id));

function mount(projectId: string | null = "p1", filters: TimelineFilters = NO_FILTERS) {
  return renderHook(({ p, f }) => useHistory(p, f), { initialProps: { p: projectId, f: filters } });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchTimeline.mockReset();
  fetchSummary.mockReset();
  fetchSummary.mockResolvedValue(summary());
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
});

const A = entityItem("a", "A", "2026-11-27T10:00:00+00:00");
const B = entityItem("b", "B", "2026-11-26T10:00:00+00:00");
const C = entityItem("c", "C", "2026-11-25T10:00:00+00:00");
const D = entityItem("d", "D", "2026-11-24T10:00:00+00:00");

describe("merging pages", () => {
  it("orders newest first, settles ties by id, and puts what has no date last", () => {
    const tie1 = entityItem("z", "Z", "2026-11-20T10:00:00+00:00");
    const tie2 = entityItem("m", "M", "2026-11-20T10:00:00+00:00");
    const undated = entityItem("u", "U", null);
    expect(titles(mergeItems([undated, tie1], [B, tie2, A]))).toEqual(["A", "B", "M", "Z", "U"]);
  });

  it("lets the later copy of an entity win", () => {
    const old = entityItem("a", "A before", "2026-11-20T10:00:00+00:00");
    const edited = entityItem("a", "A after", "2026-11-27T10:00:00+00:00");
    expect(titles(mergeItems([old], [edited]))).toEqual(["A after"]);
  });

  it("joins a commit group split between two pages: its commits, sorted, and its components", () => {
    const sha = (c: string) => c.repeat(40);
    const newerHalf = commitItem("2026-11-25", "ana", [sha("a"), sha("b")], "2026-11-25T18:00:00+00:00", ["Billing"]);
    const olderHalf = commitItem("2026-11-25", "ana", [sha("c")], "2026-11-25T09:00:00+00:00", ["Search"]);
    const [group] = mergeItems([newerHalf], [olderHalf]);
    expect(group.type).toBe("commits");
    if (group.type !== "commits") return;
    expect(group.commits.map(c => c.sha[0])).toEqual(["a", "b", "c"]);
    expect(group.components.sort()).toEqual(["Billing", "Search"]);
    expect(group.occurred_at).toBe(group.commits[0].occurred_at);
  });
});

describe("loading", () => {
  it("shows the first page, the summary and whether there is more", async () => {
    fetchTimeline.mockResolvedValue(page([A, B], "cursor-1"));
    const { result } = mount();
    expect(result.current.loading).toBe(true);
    await flush();
    expect(titles(result.current.items)).toEqual(["A", "B"]);
    expect(result.current.hasMore).toBe(true);
    expect(result.current.summary).not.toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.fresh.size).toBe(0);
  });

  it("does nothing without a project", async () => {
    const { result } = mount(null);
    await flush();
    expect(fetchTimeline).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
  });

  it("says why it could not read", async () => {
    fetchTimeline.mockRejectedValue(new Error("server down"));
    const { result } = mount();
    await flush();
    expect(result.current.error).toBe("server down");
    expect(result.current.loading).toBe(false);
  });
});

describe("loading more", () => {
  it("pages back with the cursor the server gave", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A, B], "c1")).mockResolvedValueOnce(page([C, D], null));
    const { result } = mount();
    await flush();
    act(() => result.current.loadMore());
    await flush();
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", NO_FILTERS, "c1");
    expect(titles(result.current.items)).toEqual(["A", "B", "C", "D"]);
    expect(result.current.hasMore).toBe(false);
  });

  it("does not stay stuck when the filters change while a page is on its way (audit A1)", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A], "c1"));
    const { result, rerender } = mount();
    await flush();

    const slow = deferred<TimelinePage>();
    fetchTimeline.mockReturnValueOnce(slow.promise);
    act(() => result.current.loadMore());
    expect(result.current.loadingMore).toBe(true);

    // The user filters while that page is still loading.
    fetchTimeline.mockResolvedValueOnce(page([B], "d1"));
    rerender({ p: "p1", f: { ...NO_FILTERS, kinds: ["decision"] } });
    await flush();
    expect(result.current.loadingMore).toBe(false);
    expect(titles(result.current.items)).toEqual(["B"]);

    // The old page arrives late and is thrown away, not mixed into the new list.
    await act(async () => { slow.resolve(page([D], null)); });
    await flush();
    expect(titles(result.current.items)).toEqual(["B"]);

    // And paging works again under the new filters.
    fetchTimeline.mockResolvedValueOnce(page([C], null));
    act(() => result.current.loadMore());
    await flush();
    expect(fetchTimeline).toHaveBeenLastCalledWith("p1", { ...NO_FILTERS, kinds: ["decision"] }, "d1");
    expect(titles(result.current.items)).toEqual(["B", "C"]);
  });

  it("stops asking after a failure until the user retries, instead of looping", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A], "c1"));
    const { result } = mount();
    await flush();

    fetchTimeline.mockRejectedValueOnce(new Error("boom"));
    act(() => result.current.loadMore());
    await flush();
    expect(result.current.moreError).toBe("boom");
    expect(result.current.loadingMore).toBe(false);

    const calls = fetchTimeline.mock.calls.length;
    act(() => result.current.loadMore());
    await flush();
    expect(fetchTimeline.mock.calls.length).toBe(calls);

    act(() => result.current.retryMore());
    fetchTimeline.mockResolvedValueOnce(page([B], null));
    act(() => result.current.loadMore());
    await flush();
    expect(result.current.moreError).toBeNull();
    expect(titles(result.current.items)).toEqual(["A", "B"]);
  });
});

describe("live updates", () => {
  it("replace the old copy of something that changed (audit M2)", async () => {
    const newC = entityItem("n", "New", "2026-11-27T12:00:00+00:00");
    fetchTimeline.mockResolvedValueOnce(page([A, B], null));
    const { result } = mount();
    await flush();

    // B was dated again to later than A, and a new fact arrived.
    const bAgain = entityItem("b", "B edited", "2026-11-27T11:00:00+00:00");
    fetchTimeline.mockResolvedValueOnce(page([newC, bAgain, A], null));
    emitChange();
    await advance(1_000);

    expect(titles(result.current.items)).toEqual(["New", "B edited", "A"]);
    expect([...result.current.fresh]).toEqual(["entity:n"]);
  });

  it("read again as deep as what was loaded, so nothing is lost and a deep edit shows (audit M1, M3)", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A, B], "c1")).mockResolvedValueOnce(page([C, D], null));
    const { result } = mount();
    await flush();
    act(() => result.current.loadMore());
    await flush();
    expect(result.current.items).toHaveLength(4);

    const cEdited = entityItem("c", "C edited", "2026-11-25T10:00:00+00:00");
    fetchTimeline.mockImplementation(async (_p, _f, cursor) => (cursor ? page([cEdited, D], null) : page([A, B], "c1")));
    emitChange();
    await advance(1_000);

    expect(titles(result.current.items)).toEqual(["A", "B", "C edited", "D"]);
    expect(fetchTimeline).toHaveBeenCalledWith("p1", NO_FILTERS, "c1");
    expect(result.current.hasMore).toBe(false);
    expect(result.current.fresh.size).toBe(0);
  });

  it("keep an item that sits at the very instant a page ends (audit M1)", async () => {
    // X1 and X2 happened at the same instant, which is where the first page ends.
    const x1 = entityItem("x1", "X1", "2026-11-24T10:00:00+00:00");
    const x2 = entityItem("x2", "X2", "2026-11-24T10:00:00+00:00");
    const older = entityItem("o", "Older", "2026-11-23T10:00:00+00:00");
    fetchTimeline.mockResolvedValueOnce(page([A, x1], "c1")).mockResolvedValueOnce(page([x2, older], null));
    const { result } = mount();
    await flush();
    act(() => result.current.loadMore());
    await flush();
    expect(titles(result.current.items)).toEqual(["A", "X1", "X2", "Older"]);

    fetchTimeline.mockImplementation(async (_p, _f, cursor) => (cursor ? page([x2, older], null) : page([A, x1], "c1")));
    emitChange();
    await advance(1_000);
    expect(titles(result.current.items)).toEqual(["A", "X1", "X2", "Older"]);
  });

  it("ignore an older answer that arrives after a newer one (audit M5)", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A], null));
    const { result } = mount();
    await flush();

    const first = deferred<TimelinePage>();
    const second = deferred<TimelinePage>();
    fetchTimeline.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    emitChange();
    await advance(1_000); // the first refresh starts
    emitChange();
    await advance(1_000); // the second one starts

    const newest = entityItem("n", "Newest", "2026-11-27T20:00:00+00:00");
    await act(async () => { second.resolve(page([newest, A], null)); });
    await flush();
    expect(titles(result.current.items)).toEqual(["Newest", "A"]);

    await act(async () => { first.resolve(page([A], null)); });
    await flush();
    expect(titles(result.current.items)).toEqual(["Newest", "A"]);
  });

  it("turn a burst of events into one read", async () => {
    fetchTimeline.mockResolvedValue(page([A], null));
    mount();
    await flush();
    expect(fetchTimeline).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 6; i++) {
      emitChange();
      await advance(200);
    }
    await advance(1_000);
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
  });

  it("never wait longer than three seconds for a burst that does not stop", async () => {
    fetchTimeline.mockResolvedValue(page([A], null));
    mount();
    await flush();

    emitChange();            // t = 0
    await advance(800);
    emitChange();            // t = 800
    await advance(800);
    emitChange();            // t = 1600
    await advance(800);
    emitChange();            // t = 2400
    await advance(700);      // t = 3100: a plain debounce would still be waiting
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
  });

  it("ignore resources the history does not show", async () => {
    fetchTimeline.mockResolvedValue(page([A], null));
    mount();
    await flush();
    emitChange("projects");
    await advance(2_000);
    expect(fetchTimeline).toHaveBeenCalledTimes(1);
  });

  it("wait for the first page instead of racing it, then read again (no false 'new')", async () => {
    const first = deferred<TimelinePage>();
    fetchTimeline.mockReturnValueOnce(first.promise);
    const { result } = mount();
    emitChange();
    await advance(1_000);
    expect(fetchTimeline).toHaveBeenCalledTimes(1); // nothing was asked yet: it is still loading

    fetchTimeline.mockResolvedValueOnce(page([A, B], null));
    await act(async () => { first.resolve(page([A], null)); });
    await flush();
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
    expect(titles(result.current.items)).toEqual(["A", "B"]);
    expect([...result.current.fresh]).toEqual(["entity:b"]);
  });

  it("mark what is new only for a few seconds", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A], null));
    const { result } = mount();
    await flush();
    fetchTimeline.mockResolvedValueOnce(page([B, A], null));
    emitChange();
    await advance(1_000);
    expect(result.current.fresh.has("entity:b")).toBe(true);
    await advance(6_100);
    expect(result.current.fresh.size).toBe(0);
  });

  it("are asked for every two minutes while the window is visible, and not while it is hidden", async () => {
    fetchTimeline.mockResolvedValue(page([A], null));
    mount();
    await flush();
    await advance(120_000);
    expect(fetchTimeline).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    await advance(120_000);
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
  });
});

describe("changing project", () => {
  it("leaves nothing of the last project behind: not its list, its summary or its error (audit M4)", async () => {
    fetchTimeline.mockResolvedValueOnce(page([A], null));
    const { result, rerender } = mount("p1");
    await flush();
    expect(result.current.summary).not.toBeNull();

    const slowTimeline = deferred<TimelinePage>();
    const slowSummary = deferred<ReturnType<typeof summary>>();
    fetchTimeline.mockReturnValueOnce(slowTimeline.promise);
    fetchSummary.mockReturnValueOnce(slowSummary.promise);
    rerender({ p: "p2", f: NO_FILTERS });
    await flush();
    expect(result.current.items).toEqual([]);
    expect(result.current.summary).toBeNull();
  });

  it("does not carry a failure over to the next project", async () => {
    fetchTimeline.mockRejectedValueOnce(new Error("boom"));
    const { result, rerender } = mount("p1");
    await flush();
    expect(result.current.error).toBe("boom");

    fetchTimeline.mockReturnValueOnce(deferred<TimelinePage>().promise);
    rerender({ p: "p2", f: NO_FILTERS });
    await flush();
    expect(result.current.error).toBeNull();
  });

  it("drops the answers still on their way for the old project", async () => {
    const old = deferred<TimelinePage>();
    fetchTimeline.mockReturnValueOnce(old.promise);
    const { result, rerender } = mount("p1");
    fetchTimeline.mockResolvedValueOnce(page([B], null));
    rerender({ p: "p2", f: NO_FILTERS });
    await flush();
    await act(async () => { old.resolve(page([A], null)); });
    await flush();
    expect(titles(result.current.items)).toEqual(["B"]);
  });
});

describe("the last visit", () => {
  const mountSince = (since: string | null) =>
    renderHook(({ s }) => useHistory("p1", NO_FILTERS, s), { initialProps: { s: since } });

  it("goes with the summary, so it can count what was saved after it", async () => {
    fetchTimeline.mockResolvedValue(page([A]));
    mountSince("2026-11-01T00:00:00.000Z");
    await flush();
    expect(fetchSummary).toHaveBeenCalledWith("p1", "2026-11-01T00:00:00.000Z");
  });

  it("reads the summary again, without reloading the list, when it moves", async () => {
    fetchTimeline.mockResolvedValue(page([A]));
    const { result, rerender } = mountSince("2026-11-01T00:00:00.000Z");
    await flush();
    fetchSummary.mockResolvedValue(summary({ attention: { new: 0, review: 0, open: 0 } }));
    rerender({ s: "2026-11-30T00:00:00.000Z" });
    await flush();
    expect(fetchSummary).toHaveBeenLastCalledWith("p1", "2026-11-30T00:00:00.000Z");
    expect(result.current.summary?.attention.new).toBe(0);
    expect(titles(result.current.items)).toEqual(["A"]);
  });
});
