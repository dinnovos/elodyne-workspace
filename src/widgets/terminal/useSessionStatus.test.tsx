// The readings of a widget's shells: asked at once, then every few seconds, and thrown away when they
// arrive late. The network is a mock.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api/client", () => ({ apiGet: vi.fn() }));

import { apiGet } from "../../lib/api/client";
import { deferred } from "../history/fixtures";
import { flush } from "../history/testing";
import { STATUS_POLL_MS, useSessionStatus } from "./useSessionStatus";

const get = vi.mocked(apiGet);

const reading = (key: string, output_ago_ms: number | null) => ({ key, alive: output_ago_ms !== null, output_ago_ms });

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset();
  get.mockResolvedValue({ items: [] });
});
afterEach(() => vi.useRealTimers());

describe("the status of a widget's shells", () => {
  it("asks for all the keys at once and answers by key", async () => {
    get.mockResolvedValue({ items: [reading("a", 100), reading("b", null)] });
    const { result } = renderHook(() => useSessionStatus(["a", "b"]));
    await flush();
    expect(get).toHaveBeenCalledWith("/api/v1/terminal/session-status", { keys: "a,b" });
    expect(result.current.a.output_ago_ms).toBe(100);
    expect(result.current.b.alive).toBe(false);
  });

  it("asks again every few seconds", async () => {
    renderHook(() => useSessionStatus(["a"]));
    await flush();
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 2); });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("a new array with the same keys does not restart the poll", async () => {
    const { rerender } = renderHook(({ keys }) => useSessionStatus(keys), { initialProps: { keys: ["a"] } });
    await flush();
    rerender({ keys: ["a"] });
    await flush();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("asks again at once when the keys change", async () => {
    const { rerender } = renderHook(({ keys }) => useSessionStatus(keys), { initialProps: { keys: ["a"] } });
    await flush();
    rerender({ keys: ["a", "b"] });
    await flush();
    expect(get).toHaveBeenLastCalledWith("/api/v1/terminal/session-status", { keys: "a,b" });
  });

  it("does not ask with no keys, or when it is off", async () => {
    renderHook(() => useSessionStatus([]));
    renderHook(() => useSessionStatus(["a"], false));
    await flush();
    expect(get).not.toHaveBeenCalled();
  });

  it("keeps what it knew when a reading fails", async () => {
    get.mockResolvedValueOnce({ items: [reading("a", 100)] });
    const { result } = renderHook(() => useSessionStatus(["a"]));
    await flush();
    get.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_POLL_MS); });
    expect(result.current.a.output_ago_ms).toBe(100);
  });

  it("throws away an old answer that arrives after a newer one", async () => {
    const slow = deferred<{ items: ReturnType<typeof reading>[] }>();
    get.mockReturnValueOnce(slow.promise);
    get.mockResolvedValueOnce({ items: [reading("a", 9_000)] });
    const { result } = renderHook(() => useSessionStatus(["a"]));
    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_POLL_MS); });
    expect(result.current.a.output_ago_ms).toBe(9_000);
    slow.resolve({ items: [reading("a", 1)] });
    await flush();
    expect(result.current.a.output_ago_ms).toBe(9_000);
  });
});
