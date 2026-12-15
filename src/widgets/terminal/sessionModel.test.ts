import { describe, expect, it } from "vitest";
import {
  MAX_LIVE_SESSIONS,
  MAX_SESSION_NAME_CHARS,
  addSession,
  readSessions,
  removeSession,
  renameSession,
  selectSession,
  sessionKeysOf,
  setSessionExpanded,
} from "./sessionModel";

const WIDGET = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";
const VALID_KEY = /^[A-Za-z0-9_-]{1,64}$/;

/** Suffixes "s1", "s2"… so the keys a test expects are known. */
function counter(): () => string {
  let n = 0;
  return () => `s${++n}`;
}

function withSessions(...keys: string[]): Record<string, unknown> {
  return { sessions: keys.map(key => ({ key })), activeSession: keys[0] };
}

describe("reading the sessions of a widget", () => {
  it("a widget saved before several sessions existed is one session under its own id", () => {
    expect(readSessions(WIDGET, {})).toEqual({ sessions: [{ key: WIDGET }], active: WIDGET });
    expect(sessionKeysOf(WIDGET, { resumeSessionId: "x" })).toEqual([WIDGET]);
  });

  it("reads the sessions the config holds, with their names and the conversation to resume", () => {
    const config = {
      sessions: [
        { key: WIDGET, name: "  Pagos  " },
        { key: "w_1", resume: { id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", fork: true } },
      ],
      activeSession: "w_1",
    };
    expect(readSessions(WIDGET, config)).toEqual({
      sessions: [
        { key: WIDGET, name: "Pagos" },
        { key: "w_1", resume: { id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", fork: true } },
      ],
      active: "w_1",
    });
  });

  it("drops what is malformed or repeated, and never invents an active session that is not there", () => {
    const config = {
      sessions: [{ key: "ok" }, { key: "has space" }, { key: "ok" }, { key: 7 }, null, "text", { key: "x".repeat(65) }],
      activeSession: "gone",
    };
    expect(readSessions(WIDGET, config)).toEqual({ sessions: [{ key: "ok" }], active: "ok" });
  });

  it("falls back to the widget's own shell when nothing usable is stored", () => {
    expect(readSessions(WIDGET, { sessions: [{ key: "bad key" }], activeSession: 3 })).toEqual({
      sessions: [{ key: WIDGET }],
      active: WIDGET,
    });
  });
});

describe("adding a session", () => {
  it("keeps the shell a widget saved the old way already has, and puts the new one on screen", () => {
    const result = addSession(WIDGET, {}, {}, counter());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch).toEqual({
      sessions: [{ key: WIDGET }, { key: `${WIDGET}_s1` }],
      activeSession: `${WIDGET}_s1`,
    });
    expect(result.key).toBe(`${WIDGET}_s1`);
  });

  it("makes keys the server accepts, even from a long or odd widget id", () => {
    const result = addSession("w".repeat(80) + "!!", {}, {}, counter());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.key).toMatch(VALID_KEY);
  });

  it("never repeats a key the widget already has", () => {
    const config = withSessions(WIDGET, `${WIDGET}_s1`);
    const result = addSession(WIDGET, config, {}, counter());
    expect(result.ok && result.key).toBe(`${WIDGET}_s2`);
  });

  it("carries the conversation a new shell has to continue", () => {
    const resume = { id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", fork: false };
    const result = addSession(WIDGET, {}, { resume }, counter());
    expect(result.ok && readSessions(WIDGET, result.patch).sessions[1]).toEqual({ key: `${WIDGET}_s1`, resume });
  });

  it("refuses past the limit and changes nothing", () => {
    const keys = Array.from({ length: MAX_LIVE_SESSIONS }, (_, i) => `k${i}`);
    expect(addSession(WIDGET, withSessions(...keys), {}, counter())).toEqual({ ok: false, reason: "limit" });
    expect(addSession(WIDGET, withSessions(...keys.slice(1)), {}, counter()).ok).toBe(true);
  });
});

describe("choosing, removing and renaming", () => {
  it("selects a session that exists and refuses one that does not", () => {
    const config = withSessions("a", "b");
    expect(selectSession(WIDGET, config, "b")).toEqual({
      sessions: [{ key: "a" }, { key: "b" }],
      activeSession: "b",
    });
    expect(selectSession(WIDGET, config, "zzz")).toBeNull();
  });

  it("removing the one on screen moves to its neighbour; removing another keeps the one on screen", () => {
    const config = { ...withSessions("a", "b", "c"), activeSession: "b" };
    const middle = removeSession(WIDGET, config, "b");
    expect(middle.ok && readSessions(WIDGET, middle.patch)).toEqual({ sessions: [{ key: "a" }, { key: "c" }], active: "c" });
    const lastOne = removeSession(WIDGET, { ...config, activeSession: "c" }, "c");
    expect(lastOne.ok && readSessions(WIDGET, lastOne.patch).active).toBe("b");
    const other = removeSession(WIDGET, config, "a");
    expect(other.ok && readSessions(WIDGET, other.patch).active).toBe("b");
  });

  it("keeps the last session and says so, and knows an unknown one", () => {
    expect(removeSession(WIDGET, withSessions("a"), "a")).toEqual({ ok: false, reason: "last" });
    expect(removeSession(WIDGET, withSessions("a", "b"), "zzz")).toEqual({ ok: false, reason: "unknown" });
  });

  it("renames with a trimmed, bounded name, and an empty name brings back Claude's title", () => {
    const config = withSessions("a", "b");
    const named = renameSession(WIDGET, config, "b", "  Login con SSO  ");
    expect(named && readSessions(WIDGET, named).sessions[1]).toEqual({ key: "b", name: "Login con SSO" });
    const long = renameSession(WIDGET, config, "a", "x".repeat(200));
    expect(long && readSessions(WIDGET, long).sessions[0].name).toHaveLength(MAX_SESSION_NAME_CHARS);
    const cleared = renameSession(WIDGET, named ?? {}, "b", "   ");
    expect(cleared && readSessions(WIDGET, cleared).sessions[1]).toEqual({ key: "b" });
    expect(renameSession(WIDGET, config, "zzz", "x")).toBeNull();
  });

  it("remembers the unfolded folders of one session, and only that one", () => {
    const config = { sessions: [{ key: "a" }, { key: "b" }], activeSession: "a" };
    const patch = setSessionExpanded(WIDGET, config, "b", ["main|", "main|docs", "main|docs"]);
    expect(patch && readSessions(WIDGET, patch).sessions).toEqual([{ key: "a" }, { key: "b", expanded: ["main|", "main|docs"] }]);
    expect(setSessionExpanded(WIDGET, patch ?? {}, "b", ["main|", "main|docs"])).toBeNull();
    expect(setSessionExpanded(WIDGET, config, "zzz", ["x"])).toBeNull();
  });

  it("keeps an empty list (everything folded on purpose) apart from never having chosen", () => {
    const config = { sessions: [{ key: "a" }], activeSession: "a" };
    const patch = setSessionExpanded(WIDGET, config, "a", []);
    expect(patch && readSessions(WIDGET, patch).sessions[0].expanded).toEqual([]);
  });

  it("ignores a malformed list of unfolded folders", () => {
    const config = { sessions: [{ key: "a", expanded: ["ok|", 3, "", null] }, { key: "b", expanded: "nope" }] };
    const sessions = readSessions(WIDGET, config).sessions;
    expect(sessions[0].expanded).toEqual(["ok|"]);
    expect(sessions[1].expanded).toBeUndefined();
  });
});
