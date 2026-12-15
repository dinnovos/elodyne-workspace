// The two orders of the list, and what happens when a date is missing or the storage is not there.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation } from "./conversationsApi";
import { readOrder, saveOrder, sortConversations } from "./conversationOrder";

function conversation(id: string, started: string | null, last: string): Conversation {
  return { id, title: id, first_prompt: id, last_prompt: null, started_at: started, last_activity: last, git_branch: null, size_bytes: 1, entity_id: null, linked: 0 };
}

// Created first but talked in last, and the other way round.
const old = conversation("old-but-active", "2026-11-01T10:00:00Z", "2026-12-05T10:00:00Z");
const fresh = conversation("new-but-quiet", "2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z");
const unknown = conversation("no-start", null, "2026-12-06T10:00:00Z");
const ids = (items: Conversation[]) => items.map(c => c.id);

describe("sortConversations", () => {
  it("puts the one talked in most recently first by last message", () => {
    expect(ids(sortConversations([fresh, old], "last"))).toEqual(["old-but-active", "new-but-quiet"]);
  });

  it("puts the newest first by creation, whatever happened afterwards", () => {
    expect(ids(sortConversations([old, fresh], "created"))).toEqual(["new-but-quiet", "old-but-active"]);
  });

  it("leaves those without a start date last when ordering by creation, but not by last message", () => {
    expect(ids(sortConversations([unknown, fresh, old], "created"))).toEqual(["new-but-quiet", "old-but-active", "no-start"]);
    expect(ids(sortConversations([fresh, unknown, old], "last"))[0]).toBe("no-start");
  });

  it("keeps a fixed order for equal dates and does not change what it is given", () => {
    const a = conversation("a", "2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z");
    const b = conversation("b", "2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z");
    const input = [b, a];
    expect(ids(sortConversations(input, "last"))).toEqual(["a", "b"]);
    expect(ids(input)).toEqual(["b", "a"]);
  });
});

describe("the remembered order", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("is the last message until the person chooses another", () => {
    expect(readOrder()).toBe("last");
    saveOrder("created");
    expect(readOrder()).toBe("created");
    saveOrder("last");
    expect(readOrder()).toBe("last");
  });

  it("ignores anything else that was stored", () => {
    window.localStorage.setItem("elodyne.conversations.order", "<script>");
    expect(readOrder()).toBe("last");
  });

  it("works without storage: it falls back and never throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(readOrder()).toBe("last");
    expect(() => saveOrder("created")).not.toThrow();
  });
});
