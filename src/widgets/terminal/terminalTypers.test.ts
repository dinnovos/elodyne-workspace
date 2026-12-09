import { describe, expect, it, vi } from "vitest";
import { hasTerminalTyper, registerTerminalTyper, typeInTerminal } from "./terminalTypers";

describe("the terminals that can be typed at", () => {
  it("types through the registered terminal and says whether it got there", () => {
    const typer = vi.fn(() => true);
    const off = registerTerminalTyper("w-a", typer);
    expect(typeInTerminal("w-a", "hola")).toBe(true);
    expect(typer).toHaveBeenCalledWith("hola");
    off();
    expect(hasTerminalTyper("w-a")).toBe(false);
    expect(typeInTerminal("w-a", "hola")).toBe(false);
  });

  it("reports a terminal that is not connected, and an unknown one, as not typed", () => {
    const off = registerTerminalTyper("w-b", () => false);
    expect(typeInTerminal("w-b", "x")).toBe(false);
    expect(typeInTerminal("w-none", "x")).toBe(false);
    off();
  });

  it("keeps a newer registration of the same terminal when the old one is cleaned up", () => {
    const offOld = registerTerminalTyper("w-c", () => false);
    const offNew = registerTerminalTyper("w-c", () => true);
    offOld();
    expect(typeInTerminal("w-c", "x")).toBe(true);
    offNew();
  });
});
