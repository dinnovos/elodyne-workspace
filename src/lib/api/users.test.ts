import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookupUserWaiting } from "./users";

const USER = { id: "u1", name: "Ana", onboarding_completed: true };

function answer(status: number, body: unknown = USER): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("lookupUserWaiting", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps asking while the server starts and returns the user once it answers", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(answer(200));
    vi.stubGlobal("fetch", fetchMock);

    const pending = lookupUserWaiting(10_000);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await pending).toMatchObject({ state: "found" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up as unreachable when the server stays silent", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const pending = lookupUserWaiting(2_000);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(await pending).toEqual({ state: "unreachable", reason: "Failed to fetch" });
  });

  it("does not wait when the server says there is no user yet", async () => {
    const fetchMock = vi.fn().mockResolvedValue(answer(404, {}));
    vi.stubGlobal("fetch", fetchMock);

    expect(await lookupUserWaiting(10_000)).toEqual({ state: "none" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
