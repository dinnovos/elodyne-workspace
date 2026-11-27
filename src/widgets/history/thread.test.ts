import { describe, expect, it } from "vitest";
import { inThread, threadCommitPrefixes } from "./thread";
import { commitItem, entityItem } from "./fixtures";

const SHA_A = "abc1234def5678abc1234def5678abc1234def56";
const SHA_B = "9999999aaaaaaa9999999aaaaaaa9999999aaaaa";

describe("the sha prefixes of a thread", () => {
  it("come from its commit references in either format and skip anything too short", () => {
    const thread = new Set(["entity:1", "commit:abc1234", "commit:albi:9999999aa", "commit:abc"]);
    expect(threadCommitPrefixes(thread).sort()).toEqual(["9999999aa", "abc1234"]);
    expect(threadCommitPrefixes(null)).toEqual([]);
  });
});

describe("what belongs to a lit thread", () => {
  const decision = entityItem("1", "in", "2026-11-10T10:00:00+00:00");
  const other = entityItem("2", "out", "2026-11-11T10:00:00+00:00");
  const group = commitItem("2026-11-12", "ana", [SHA_A], "2026-11-12T10:00:00+00:00");
  const stranger = commitItem("2026-11-12", "luis", [SHA_B], "2026-11-12T11:00:00+00:00");

  it("is everything when nothing is selected", () => {
    for (const item of [decision, other, group, stranger]) expect(inThread(item, null, [])).toBe(true);
  });

  it("keeps entities in the set and dims the rest", () => {
    const thread = new Set(["entity:1"]);
    expect(inThread(decision, thread, [])).toBe(true);
    expect(inThread(other, thread, [])).toBe(false);
  });

  it("keeps a commit group when one of its commits is in the thread", () => {
    const thread = new Set(["entity:1", "commit:abc1234"]);
    const prefixes = threadCommitPrefixes(thread);
    expect(inThread(group, thread, prefixes)).toBe(true);
    expect(inThread(stranger, thread, prefixes)).toBe(false);
  });

  it("keeps a group selected as a whole", () => {
    expect(inThread(group, new Set([group.type === "commits" ? group.id : ""]), [])).toBe(true);
  });
});
