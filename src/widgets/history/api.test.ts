import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api/client", () => ({ apiGet: vi.fn(), apiPatch: vi.fn() }));

import { apiGet, apiPatch } from "../../lib/api/client";
import { currentTz, fetchGraph, fetchSummary, fetchTimeline, itemId, itemInstant, itemTime, setOccurredAt } from "./api";
import { commitItem, entityItem } from "./fixtures";

const get = vi.mocked(apiGet);
const patch = vi.mocked(apiPatch);

beforeEach(() => {
  get.mockReset();
  patch.mockReset();
});

describe("what waits for someone", () => {
  it("asks the timeline only for it, and gives the last visit only for what is new", async () => {
    get.mockResolvedValue({});
    await fetchTimeline("p1", { kinds: null, person: null, q: "", attention: "review", since: "2026-11-01T00:00:00Z" });
    await fetchTimeline("p1", { kinds: null, person: null, q: "", attention: "new", since: "2026-11-01T00:00:00Z" });
    await fetchTimeline("p1", { kinds: null, person: null, q: "" });
    const [review, fresh, plain] = get.mock.calls.map(c => c[1] as Record<string, unknown>);
    expect(review).toMatchObject({ attention: "review" });
    expect(review).not.toHaveProperty("since");
    expect(fresh).toMatchObject({ attention: "new", since: "2026-11-01T00:00:00Z" });
    expect(plain).not.toHaveProperty("attention");
  });

  it("gives the summary the last visit, when there is one", async () => {
    get.mockResolvedValue({});
    await fetchSummary("p1", "2026-11-01T00:00:00Z");
    await fetchSummary("p1");
    expect(get.mock.calls[0][1]).toMatchObject({ since: "2026-11-01T00:00:00Z" });
    expect(get.mock.calls[1][1]).not.toHaveProperty("since");
  });
});

describe("what the viewer's zone sends the server", () => {
  it("is read on every request, east of UTC in minutes", () => {
    expect(currentTz()).toBe(-300); // Bogota
  });

  it("goes with the timeline and the summary", async () => {
    get.mockResolvedValue({});
    await fetchTimeline("p1", { kinds: null, person: null, q: "" });
    await fetchSummary("p1");
    expect(get.mock.calls[0][1]).toMatchObject({ tz: -300 });
    expect(get.mock.calls[1][1]).toMatchObject({ tz: -300, weeks: 26 });
  });
});

describe("the timeline request", () => {
  it("sends only the filters that are set", async () => {
    get.mockResolvedValue({});
    await fetchTimeline("p1", { kinds: null, person: null, q: "   " });
    expect(get.mock.calls[0][1]).toEqual({ tz: -300 });

    await fetchTimeline("p1", { kinds: ["decision", "commits"], person: "entity:7", q: " zona " }, "2026-11-01T00:00:00+00:00");
    expect(get.mock.calls[1][1]).toEqual({
      tz: -300, before: "2026-11-01T00:00:00+00:00", kinds: "decision,commits", person: "entity:7", q: "zona",
    });
  });

  it("escapes the project in the path", async () => {
    get.mockResolvedValue({});
    await fetchTimeline("a/b c", { kinds: null, person: null, q: "" });
    expect(get.mock.calls[0][0]).toBe("/api/v1/projects/a%2Fb%20c/timeline");
  });
});

describe("dating a fact", () => {
  it("sends a bare day as it is", async () => {
    patch.mockResolvedValue({});
    await setOccurredAt("entity:abc", "2026-11-10", null);
    expect(patch).toHaveBeenCalledWith("/api/v1/entities/entity%3Aabc", { occurred_at: "2026-11-10" });
  });

  it("sends a time with the offset the viewer had that day", async () => {
    patch.mockResolvedValue({});
    await setOccurredAt("entity:abc", "2026-11-10", "11:15");
    expect(patch).toHaveBeenCalledWith("/api/v1/entities/entity%3Aabc", { occurred_at: "2026-11-10T11:15:00-05:00" });
  });
});

describe("what an item says about when", () => {
  it("never turns a missing or broken date into NaN", () => {
    expect(itemInstant(entityItem("a", "a", null))).toBe(0);
    expect(itemTime(entityItem("a", "a", null))).toBe("");
    expect(itemInstant(entityItem("a", "a", "not a date"))).toBe(0);
    expect(itemInstant(entityItem("a", "a", "2026-11-10T16:15:00+00:00"))).toBe(Date.parse("2026-11-10T16:15:00Z"));
  });

  it("has an id for both kinds of item", () => {
    expect(itemId(entityItem("a", "a", null))).toBe("entity:a");
    expect(itemId(commitItem("2026-11-25", "ana", ["a".repeat(40)], "2026-11-25T10:00:00+00:00"))).toBe("commits:2026-11-25:ana");
  });
});

describe("the graph request", () => {
  it("sends the hops asked for, encodes the id and adds archived only when asked", async () => {
    get.mockResolvedValue({});
    await fetchGraph("entity:a/b", 2);
    await fetchGraph("entity:a", 3, true);
    expect(get.mock.calls[0]).toEqual(["/api/v1/entities/entity%3Aa%2Fb/graph", { depth: "2" }]);
    expect(get.mock.calls[1]).toEqual(["/api/v1/entities/entity%3Aa/graph", { depth: "3", archived: "true" }]);
  });
});
