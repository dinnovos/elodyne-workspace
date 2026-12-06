// How a terminal asks the server to continue a conversation: only what the conversations widget
// left in its config, and only as the id and the "copy" flag.

import { describe, expect, it } from "vitest";
import { resumeFrom, terminalSocketUrl } from "./useTerminal";

const ID = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const query = (url: string) => new URL(url.replace(/^ws/, "http")).searchParams;

describe("terminalSocketUrl", () => {
  it("is a plain terminal when nothing is resumed", () => {
    const url = terminalSocketUrl("w1", null, null);
    expect(url.startsWith("ws")).toBe(true);
    expect(url).toContain("/api/v1/terminal/ws?");
    expect([...query(url).keys()]).toEqual(["session"]);
  });

  it("names the project, and the conversation to continue", () => {
    const params = query(terminalSocketUrl("w1", "p1", { id: ID, fork: false }));
    expect(params.get("session")).toBe("w1");
    expect(params.get("project_id")).toBe("p1");
    expect(params.get("resume")).toBe(ID);
    expect(params.has("fork")).toBe(false);
  });

  it("asks for a copy only when told to", () => {
    expect(query(terminalSocketUrl("w1", "p1", { id: ID, fork: true })).get("fork")).toBe("true");
  });

  it("escapes what it is given instead of letting it add parameters", () => {
    const params = query(terminalSocketUrl("w1", "p1", { id: "x&project_id=evil", fork: false }));
    expect(params.get("resume")).toBe("x&project_id=evil");
    expect(params.getAll("project_id")).toEqual(["p1"]);
  });
});

describe("resumeFrom", () => {
  it("reads what the conversations widget leaves", () => {
    expect(resumeFrom({ resumeSessionId: ID, resumeFork: false })).toEqual({ id: ID, fork: false });
    expect(resumeFrom({ resumeSessionId: ID, resumeFork: true })).toEqual({ id: ID, fork: true });
    expect(resumeFrom({ resumeSessionId: ID })).toEqual({ id: ID, fork: false });
  });

  it("is nothing for a terminal opened the usual way, or with something that is not an id", () => {
    expect(resumeFrom({})).toBeNull();
    expect(resumeFrom({ resumeSessionId: "" })).toBeNull();
    expect(resumeFrom({ resumeSessionId: 42 })).toBeNull();
    expect(resumeFrom({ resumeSessionId: { id: ID } })).toBeNull();
    expect(resumeFrom({ resumeSessionId: ID, resumeFork: "yes" })).toEqual({ id: ID, fork: false });
  });
});
