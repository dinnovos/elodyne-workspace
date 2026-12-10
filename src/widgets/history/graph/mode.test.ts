import { afterEach, describe, expect, it, vi } from "vitest";
import { GRAPH_MODE_KEY, initialMode, saveMode, savedMode } from "./mode";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe("graph mode", () => {
  it("starts in 3D when nothing was chosen and it can be drawn", () => {
    expect(initialMode(true)).toBe("3d");
  });

  it("remembers the choice", () => {
    saveMode("2d");
    expect(savedMode()).toBe("2d");
    expect(initialMode(true)).toBe("2d");
    saveMode("3d");
    expect(initialMode(true)).toBe("3d");
  });

  it("is flat where 3D cannot be drawn, whatever was saved", () => {
    saveMode("3d");
    expect(initialMode(false)).toBe("2d");
  });

  it("ignores something else stored under its key", () => {
    localStorage.setItem(GRAPH_MODE_KEY, "4d");
    expect(savedMode()).toBeNull();
    expect(initialMode(true)).toBe("3d");
  });

  it("survives storage that is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(initialMode(true)).toBe("3d");
    expect(() => saveMode("2d")).not.toThrow();
  });
});
