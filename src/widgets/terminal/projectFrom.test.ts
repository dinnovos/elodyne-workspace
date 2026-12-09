import { describe, expect, it } from "vitest";
import { projectFrom } from "./useTerminal";

describe("projectFrom", () => {
  it("reads the project a terminal was opened for", () => {
    expect(projectFrom({ projectId: "p1" })).toBe("p1");
  });
  it("is null for nothing, an empty id or something that is not text", () => {
    expect(projectFrom({})).toBeNull();
    expect(projectFrom({ projectId: "" })).toBeNull();
    expect(projectFrom({ projectId: 7 })).toBeNull();
  });
});
