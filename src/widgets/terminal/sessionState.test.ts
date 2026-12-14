import { describe, expect, it } from "vitest";
import { deriveState, WORKING_WINDOW_MS, type SessionStatus, type StateInput } from "./sessionState";

const alive = (output_ago_ms: number | null): SessionStatus => ({ key: "k", alive: true, output_ago_ms });
const dead: SessionStatus = { key: "k", alive: false, output_ago_ms: null };

function input(over: Partial<StateInput>): StateInput {
  return { status: alive(60_000), open: 0, active: false, connection: null, ...over };
}

describe("deriveState", () => {
  it("is unknown until the first reading arrives", () => {
    expect(deriveState(input({ status: undefined }))).toBe("unknown");
  });

  it("is working when the shell wrote within the window, including exactly at its edge", () => {
    expect(deriveState(input({ status: alive(500) }))).toBe("working");
    expect(deriveState(input({ status: alive(WORKING_WINDOW_MS) }))).toBe("working");
    expect(deriveState(input({ status: alive(WORKING_WINDOW_MS + 1) }))).toBe("resting");
  });

  it("is waiting when it is quiet and something is open, and resting when nothing is", () => {
    expect(deriveState(input({ open: 2 }))).toBe("waiting");
    expect(deriveState(input({ open: 0 }))).toBe("resting");
  });

  it("is working before waiting: output wins over what is open", () => {
    expect(deriveState(input({ status: alive(100), open: 3 }))).toBe("working");
  });

  it("is ended when no shell runs under the key", () => {
    expect(deriveState(input({ status: dead, open: 3 }))).toBe("ended");
  });

  it("is resting for a shell that is alive but has not written yet", () => {
    expect(deriveState(input({ status: alive(null) }))).toBe("resting");
  });

  it("is starting while the active session is still connecting, whatever the old reading says", () => {
    expect(deriveState(input({ active: true, connection: "connecting", status: dead }))).toBe("starting");
    expect(deriveState(input({ active: true, connection: "connecting", status: undefined }))).toBe("starting");
  });

  it("trusts a connected active session over a reading that says the shell is gone", () => {
    expect(deriveState(input({ active: true, connection: "connected", status: dead }))).toBe("resting");
    expect(deriveState(input({ active: true, connection: "connected", status: dead, open: 1 }))).toBe("waiting");
  });

  it("ignores the connection of a session that is not on screen", () => {
    expect(deriveState(input({ active: false, connection: "connecting", status: dead }))).toBe("ended");
  });

  it("shows an active session whose shell exited as ended", () => {
    expect(deriveState(input({ active: true, connection: "exited", status: dead }))).toBe("ended");
  });
});
