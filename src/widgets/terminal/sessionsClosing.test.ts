import { describe, expect, it } from "vitest";
import type { SavedSummary } from "./savedSummary";
import { closingNoteOfSessions } from "./sessionsClosing";

const none: SavedSummary = { open: 0, waiting: new Map(), doubts: 0 };
const tasks = (n: number): SavedSummary => ({ open: n, waiting: new Map([["task", n]]), doubts: 0 });

describe("closingNoteOfSessions", () => {
  it("asks nothing for one shell with nothing waiting", () => {
    expect(closingNoteOfSessions([none], 1)).toBeNull();
    expect(closingNoteOfSessions([], 0)).toBeNull();
  });

  it("says what waits for one shell, like the single terminal does", () => {
    expect(closingNoteOfSessions([tasks(2)], 1)).toContain("quedan 2 pendientes");
  });

  it("warns that several running sessions all end, even when nothing waits", () => {
    const note = closingNoteOfSessions([none, none, none], 3);
    expect(note).toContain("3 sesiones en marcha");
    expect(note).toContain("las termina todas");
  });

  it("adds up what waits across sessions", () => {
    const note = closingNoteOfSessions([tasks(1), tasks(2), none], 3);
    expect(note).toContain("3 sesiones en marcha");
    expect(note).toContain("quedan 3 pendientes");
  });

  it("counts doubts of every session", () => {
    const note = closingNoteOfSessions([{ ...none, doubts: 1 }, { ...none, doubts: 2 }], 2);
    expect(note).toContain("hay 3 guardados sin confirmar");
  });
});
