import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_VISIT_MS, readVisit, useLastVisit, writeVisit } from "./useLastVisit";

const NOW = new Date("2026-11-20T12:00:00.000Z");

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); localStorage.clear(); vi.restoreAllMocks(); });

describe("the last visit", () => {
  it("is now the first time: nothing is new yet, and it is remembered", () => {
    const { result } = renderHook(() => useLastVisit("p1"));
    expect(result.current.since).toBe(NOW.toISOString());
    expect(readVisit("p1")).toBe(NOW.toISOString());
  });

  it("is what was saved the next time, per project", () => {
    writeVisit("p1", "2026-11-01T08:00:00.000Z");
    expect(renderHook(() => useLastVisit("p1")).result.current.since).toBe("2026-11-01T08:00:00.000Z");
    expect(renderHook(() => useLastVisit("p2")).result.current.since).toBe(NOW.toISOString());
  });

  it("follows the project when it changes, with no moment of the old one", () => {
    writeVisit("p1", "2026-11-01T08:00:00.000Z");
    writeVisit("p2", "2026-11-10T08:00:00.000Z");
    const { result, rerender } = renderHook(({ id }) => useLastVisit(id), { initialProps: { id: "p1" as string | null } });
    expect(result.current.since).toBe("2026-11-01T08:00:00.000Z");
    rerender({ id: "p2" });
    expect(result.current.since).toBe("2026-11-10T08:00:00.000Z");
    rerender({ id: null });
    expect(result.current.since).toBeNull();
  });

  it("ignores something stored that is not an instant", () => {
    localStorage.setItem("elodyne:history-visit:p1", "ayer");
    expect(readVisit("p1")).toBeNull();
    // Dates the browser reads but the server would refuse are not marks either.
    for (const odd of ["2020-01-01", "2020", "Nov 10 2026", "2026-11-01T08:00:00Z"]) {
      localStorage.setItem("elodyne:history-visit:p1", odd);
      expect(readVisit("p1"), odd).toBeNull();
    }
    expect(renderHook(() => useLastVisit("p1")).result.current.since).toBe(NOW.toISOString());
  });

  it("moves to now when everything is marked as seen, and can be put back for a while", () => {
    writeVisit("p1", "2026-11-01T08:00:00.000Z");
    const { result } = renderHook(() => useLastVisit("p1"));
    expect(result.current.undo).toBeNull();
    vi.setSystemTime(new Date("2026-11-21T09:00:00.000Z"));
    act(() => result.current.markSeen());
    expect(result.current.since).toBe("2026-11-21T09:00:00.000Z");
    expect(readVisit("p1")).toBe("2026-11-21T09:00:00.000Z");
    expect(result.current.undo).not.toBeNull();
    act(() => result.current.undo?.());
    expect(result.current.since).toBe("2026-11-01T08:00:00.000Z");
    expect(readVisit("p1")).toBe("2026-11-01T08:00:00.000Z");
    expect(result.current.undo).toBeNull();
  });

  it("stops offering to undo after a few seconds", () => {
    const { result } = renderHook(() => useLastVisit("p1"));
    act(() => result.current.markSeen());
    expect(result.current.undo).not.toBeNull();
    act(() => { vi.advanceTimersByTime(UNDO_VISIT_MS + 10); });
    expect(result.current.undo).toBeNull();
  });

  it("offers nothing to undo in another project", () => {
    const { result, rerender } = renderHook(({ id }) => useLastVisit(id), { initialProps: { id: "p1" } });
    act(() => result.current.markSeen());
    rerender({ id: "p2" });
    expect(result.current.undo).toBeNull();
  });

  it("works with storage that is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const { result } = renderHook(() => useLastVisit("p1"));
    expect(result.current.since).toBe(NOW.toISOString());
    expect(() => act(() => result.current.markSeen())).not.toThrow();
  });
});
