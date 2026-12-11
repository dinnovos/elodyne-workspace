import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDays, commitShaPart, dayLabel, entityDate, itemDay, kindColor, kindLabel, localDay, localTime, own,
  fieldLabel, fieldValue, previousDay, refNamesCommit, relativeDayLabel, shortSha, statusLabel, stateChip, timeAgo,
} from "./format";
import { commitItem, entity, entityItem } from "./fixtures";

// The suite runs in America/Bogota (UTC-5, no daylight saving): see vitest.config.ts.

describe("tables indexed by what the server sends", () => {
  it("only answer for their own entries, never for what every object inherits", () => {
    const table = { a: 1 };
    expect(own(table, "a")).toBe(1);
    expect(own(table, "constructor")).toBeUndefined();
    expect(own(table, "toString")).toBeUndefined();
    expect(own(table, "__proto__")).toBeUndefined();
    expect(own(table, null)).toBeUndefined();
  });

  it("do not break the labels when a kind or status is odd", () => {
    expect(kindLabel("decision")).toBe("Decisión");
    expect(kindLabel("source", "meeting")).toBe("Reunión");
    expect(kindLabel("constructor")).toBe("constructor");
    expect(kindLabel("source", "toString")).toBe("Fuente");
    expect(kindColor("constructor")).toBe("var(--hw-other)");
    expect(kindColor(null)).toBe("var(--hw-other)");
    expect(statusLabel(entity("x", "t", null, { status: "constructor" }))).toBe("constructor");
  });
});

describe("days and times", () => {
  it("show the viewer's day for a real instant", () => {
    // 03:00 UTC is 22:00 of the day before in Bogota.
    expect(localDay("2026-11-26T03:00:00+00:00")).toBe("2026-11-25");
    expect(localTime("2026-11-26T03:00:00+00:00")).toBe("22:00");
  });

  it("keep a bare day on its own day and invent no hour", () => {
    expect(localDay("2026-09-02T12:00:00+00:00", true)).toBe("2026-09-02");
    expect(localTime("2026-09-02T12:00:00+00:00", true)).toBe("—");
  });

  it("do not turn a missing date into NaN", () => {
    expect(localDay("")).toBe("");
    expect(localTime("")).toBe("—");
    expect(dayLabel("")).toBe("sin fecha");
    expect(entityDate(entity("x", "t", null))).toBe("sin fecha");
  });

  it("label a day with its weekday", () => {
    expect(dayLabel("2026-11-10")).toMatch(/^mar 10 nov/);
  });

  it("describe an entity with its time, or only its day when that is all that is known", () => {
    expect(entityDate(entity("x", "t", "2026-11-10T16:15:00+00:00"))).toMatch(/^mar 10 nov · 11:15$/);
    expect(entityDate(entity("x", "t", "2026-11-10T12:00:00+00:00", { occurred_day_only: true }))).toMatch(/^mar 10 nov$/);
  });

  it("group an item under the right day", () => {
    expect(itemDay(entityItem("a", "a", "2026-09-02T12:00:00+00:00", { occurred_day_only: true }))).toBe("2026-09-02");
    expect(itemDay(commitItem("2026-11-25", "ana", ["a".repeat(40)], "2026-11-26T03:00:00+00:00"))).toBe("2026-11-25");
  });

  describe("today and yesterday", () => {
    afterEach(() => vi.useRealTimers());

    it("are named, older days are not", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-27T18:00:00Z"));
      expect(relativeDayLabel("2026-11-27")).toBe("Hoy");
      expect(relativeDayLabel("2026-11-26")).toBe("Ayer");
      expect(relativeDayLabel("2026-11-25")).toMatch(/^mié 25 nov/);
    });
  });
});

describe("commit references", () => {
  it("give the sha in both formats", () => {
    expect(commitShaPart("commit:abc1234def")).toBe("abc1234def");
    expect(commitShaPart("commit:albi:3F2A9C1D")).toBe("3f2a9c1d");
    expect(commitShaPart("entity:abc1234")).toBeNull();
  });

  it("name a commit by a prefix of at least 7 digits, whatever the case", () => {
    const sha = "abc1234def5678abc1234def5678abc1234def56";
    expect(refNamesCommit("commit:abc1234", sha)).toBe(true);
    expect(refNamesCommit("commit:ABC1234DEF", sha)).toBe(true);
    expect(refNamesCommit("commit:albi:abc1234def", sha)).toBe(true);
    expect(refNamesCommit("commit:abc123", sha)).toBe(false);
    expect(refNamesCommit("commit:abc1235", sha)).toBe(false);
    expect(refNamesCommit("entity:abc1234", sha)).toBe(false);
    expect(shortSha(sha)).toBe("abc1234");
  });
});

describe("status", () => {
  it("shows a decision as active, hides the default of the others and prefers the task's own state", () => {
    expect(statusLabel(entity("a", "d", null))).toBe("activa");
    expect(statusLabel(entity("a", "t", null, { kind: "task" }))).toBeNull();
    expect(statusLabel(entity("a", "t", null, { kind: "task", fields: { state: "todo" } }))).toBe("todo");
    expect(statusLabel(entity("a", "d", null, { status: "superseded" }))).toBe("reemplazada");
    expect(statusLabel(entity("a", "q", null, { kind: "question", status: "done" }))).toBe("atendido");
  });
});

describe("the state chip", () => {
  it("says what is open or done, and nothing about what is simply in force", () => {
    expect(stateChip(entity("a", "d", null), false)).toBeNull();
    expect(stateChip(entity("a", "i", null, { kind: "idea" }), false)).toBeNull();
    expect(stateChip(entity("a", "t", null, { kind: "task" }), false)).toEqual({ label: "abierta", tone: "open" });
    expect(stateChip(entity("a", "q", null, { kind: "question", status: "done" }), false)).toEqual({ label: "atendido", tone: "done" });
  });

  it("calls a decision another one replaced replaced, and an archived one muted", () => {
    expect(stateChip(entity("a", "d", null), true)).toEqual({ label: "reemplazada", tone: "muted" });
    expect(stateChip(entity("a", "d", null, { status: "superseded" }), false)).toEqual({ label: "reemplazada", tone: "muted" });
    expect(stateChip(entity("a", "t", null, { kind: "task", status: "archived" }), false)?.tone).toBe("muted");
    // Only a decision is called replaced because of a link; an idea keeps saying nothing.
    expect(stateChip(entity("a", "i", null, { kind: "idea" }), true)).toBeNull();
  });

  it("shows any other state as plain information", () => {
    expect(stateChip(entity("a", "t", null, { kind: "task", fields: { state: "bloqueada" } }), false)).toEqual({ label: "bloqueada", tone: "info" });
  });
});

describe("the day before", () => {
  it("crosses months, years and leap days", () => {
    expect(previousDay("2026-11-27")).toBe("2026-11-26");
    expect(previousDay("2026-03-01")).toBe("2026-02-28");
    expect(previousDay("2024-03-01")).toBe("2024-02-29");
    expect(previousDay("2026-01-01")).toBe("2025-12-31");
  });

  it("makes yesterday relative to the day it is given, not to the clock", () => {
    expect(relativeDayLabel("2026-11-27", "2026-11-28")).toBe("Ayer");
    expect(relativeDayLabel("2026-11-28", "2026-11-28")).toBe("Hoy");
    expect(relativeDayLabel("2026-11-26", "2026-11-28")).toMatch(/^jue 26 nov/);
  });
});

describe("an entity's own fields", () => {
  it("are named in Spanish when known, and tidied when not", () => {
    expect(fieldLabel("alternatives")).toBe("Alternativas descartadas");
    expect(fieldLabel("due")).toBe("Vence");
    expect(fieldLabel("path")).toBe("Archivo");
    expect(fieldLabel("original_name")).toBe("Nombre original");
    expect(fieldLabel("bytes")).toBe("Tamaño (bytes)");
    expect(fieldLabel("custom_thing")).toBe("Custom thing");
    expect(fieldLabel("some-other-key")).toBe("Some other key");
    expect(fieldLabel("constructor")).toBe("Constructor");
    expect(fieldLabel("__proto__")).toBe("Proto");
    expect(fieldLabel("")).toBe("");
  });

  it("have a value as plain text, whatever the agent wrote", () => {
    expect(fieldValue("  hola ")).toBe("hola");
    expect(fieldValue(3)).toBe("3");
    expect(fieldValue(false)).toBe("false");
    expect(fieldValue(["a", null, "", "b"])).toBe("a, b");
    expect(fieldValue({ a: [1] })).toBe('{"a":[1]}');
    expect(fieldValue(null)).toBe("");
    expect(fieldValue(undefined)).toBe("");
  });
});

describe("how long ago (shared with the review widget)", () => {
  it("is in Spanish", () => {
    const now = Date.parse("2026-11-27T18:00:00Z");
    expect(timeAgo("2026-11-27T17:48:00Z", now)).toBe("hace 12 minutos");
    expect(timeAgo("", now)).toBe("");
  });
});

describe("addDays", () => {
  it("moves a day across months and years", () => {
    expect(addDays("2026-11-27", 7)).toBe("2026-12-04");
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-02", -3)).toBe("2026-02-27");
  });
});
