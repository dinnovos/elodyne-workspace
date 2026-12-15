import { describe, expect, it } from "vitest";
import catalogSource from "../../crates/elodyne-memory/src/catalog.rs?raw";
import { ENTITY_KIND_KEYS, KIND_KEYS, SAVE_KINDS, SAVE_LABEL, kindInfo, savedRank, waitsForSomeone } from "./kinds";

/** The server's table of what each built-in kind does (catalog.rs), read as text: `kind("task", true, true, true)`. */
function serverKinds(): { name: string; isOpen: boolean }[] {
  const rows = [...catalogSource.matchAll(/^\s*kind\("(\w+)",\s*(true|false),\s*(true|false),\s*(true|false)\),/gm)];
  return rows.map(m => ({ name: m[1], isOpen: m[4] === "true" }));
}

describe("the kinds the interface knows", () => {
  it("are the ones the server knows, and agree with it on which wait for someone", () => {
    const server = serverKinds();
    expect(server.length).toBeGreaterThan(5);
    expect([...ENTITY_KIND_KEYS].sort()).toEqual(server.map(k => k.name).sort());
    for (const { name, isOpen } of server) expect(waitsForSomeone(name), name).toBe(isOpen);
  });

  it("keep commits apart: they are drawn but are no entity", () => {
    expect(KIND_KEYS).toContain("commits");
    expect(ENTITY_KIND_KEYS).not.toContain("commits");
  });

  it("put what matters most to find again first in the saved cards, and the unknown last", () => {
    const byRank = [...ENTITY_KIND_KEYS].filter(k => kindInfo(k)?.savedRank !== undefined).sort((a, b) => savedRank(a) - savedRank(b));
    expect(byRank).toEqual(["decision", "task", "plan", "question", "error", "requirement", "idea", "lesson", "source", "diagram"]);
    expect(savedRank("person")).toBeGreaterThan(savedRank("diagram"));
    expect(savedRank("something-new")).toBe(savedRank("person"));
  });

  it("give the save buttons their order and names, the memory's lesson being a 'Conocimiento' there", () => {
    expect(SAVE_KINDS).toEqual(["idea", "decision", "question", "task", "plan", "error", "lesson"]);
    expect(SAVE_LABEL.lesson).toBe("Conocimiento");
  });

  it("know nothing about what every object inherits", () => {
    for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(kindInfo(key), key).toBeUndefined();
      expect(waitsForSomeone(key), key).toBe(false);
    }
    expect(kindInfo(null)).toBeUndefined();
  });
});
