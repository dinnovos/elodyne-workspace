import { describe, expect, it } from "vitest";
import { timeAgo } from "./format";

const NOW = Date.parse("2026-11-27T18:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("how long ago", () => {
  it("says 'now' for the last minute", () => {
    expect(timeAgo(ago(0), NOW)).toBe("ahora mismo");
    expect(timeAgo(ago(45_000), NOW)).toBe("ahora mismo");
  });

  it("counts minutes, hours and days in Spanish", () => {
    expect(timeAgo(ago(12 * MIN), NOW)).toBe("hace 12 minutos");
    expect(timeAgo(ago(1 * HOUR + 5 * MIN), NOW)).toBe("hace 1 hora");
    expect(timeAgo(ago(5 * HOUR), NOW)).toBe("hace 5 horas");
    expect(timeAgo(ago(1 * DAY), NOW)).toBe("ayer");
    expect(timeAgo(ago(6 * DAY), NOW)).toBe("hace 6 días");
  });

  it("gives the date once 'hace' stops helping", () => {
    expect(timeAgo(ago(40 * DAY), NOW)).toMatch(/^\w{3} \d{1,2} \w{3}( \d{4})?$/);
  });

  it("never invents a time from something that is not a date, nor from the future", () => {
    expect(timeAgo("", NOW)).toBe("");
    expect(timeAgo("not a date", NOW)).toBe("");
    expect(timeAgo(new Date(NOW + 5 * MIN).toISOString(), NOW)).toBe("ahora mismo");
  });
});
