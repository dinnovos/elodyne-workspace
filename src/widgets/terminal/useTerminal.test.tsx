import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const terminals: Array<{ paste: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> }> = [];
  class FakeTerminal {
    unicode = { activeVersion: "" };
    options: Record<string, unknown> = {};
    paste = vi.fn();
    focus = vi.fn();
    constructor() { terminals.push(this); }
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    onTitleChange() { return { dispose() {} }; }
    onSelectionChange() { return { dispose() {} }; }
    onData() { return { dispose() {} }; }
    getSelection() { return ""; }
    hasSelection() { return false; }
    clearSelection() {}
    write() {}
    writeln() {}
    dispose() {}
  }
  class FakeAddon {
    fit() {}
    proposeDimensions() { return { cols: 80, rows: 24 }; }
  }
  return { terminals, FakeTerminal, FakeAddon };
});

vi.mock("@xterm/xterm", () => ({ Terminal: fake.FakeTerminal }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: fake.FakeAddon }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: fake.FakeAddon }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: fake.FakeAddon }));

import { useTerminal } from "./useTerminal";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: unknown = null;
  onerror: unknown = null;
  onclose: unknown = null;
  send = vi.fn();
  close = vi.fn();
  constructor() { FakeSocket.instances.push(this); }
}

beforeEach(() => {
  FakeSocket.instances = [];
  fake.terminals.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

function mount() {
  const container = { current: document.createElement("div") };
  return renderHook(() => useTerminal(container, vi.fn(), "widget-1"));
}

describe("typeText", () => {
  it("types nothing while the shell is still connecting", () => {
    const { result } = mount();
    expect(result.current.typeText("hola")).toBe(false);
    expect(fake.terminals[0].paste).not.toHaveBeenCalled();
  });

  it("pastes (never sends Enter) and focuses the terminal once the socket is open", () => {
    const { result } = mount();
    act(() => { FakeSocket.instances[0].readyState = FakeSocket.OPEN; FakeSocket.instances[0].onopen?.(); });
    expect(result.current.typeText("hola")).toBe(true);
    expect(fake.terminals[0].paste).toHaveBeenCalledWith("hola");
    expect(fake.terminals[0].focus).toHaveBeenCalled();
  });

  it("types nothing, and starts no reconnect, when the server closed the socket without saying so", () => {
    const { result } = mount();
    act(() => { FakeSocket.instances[0].readyState = FakeSocket.OPEN; FakeSocket.instances[0].onopen?.(); });
    FakeSocket.instances[0].readyState = FakeSocket.CLOSED; // a clean close: the status still says connected
    expect(result.current.status).toBe("connected");
    expect(result.current.typeText("hola")).toBe(false);
    expect(fake.terminals[0].paste).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(1);
  });
});
