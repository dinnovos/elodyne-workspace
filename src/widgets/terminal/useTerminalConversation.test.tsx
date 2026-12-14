// Which conversation a terminal shows: asked when the widget appears and again when the server says
// a terminal learned one. The network is a mock.

import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api/client", () => ({ apiGet: vi.fn() }));

import { apiGet } from "../../lib/api/client";
import { deferred } from "../history/fixtures";
import { emitChange, flush } from "../history/testing";
import { useTerminalConversation, type TerminalConversation } from "./useTerminalConversation";

const get = vi.mocked(apiGet);

const first: TerminalConversation = { session_id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", entity_id: "entity:a", title: "Arreglar el login" };
const second: TerminalConversation = { session_id: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb", entity_id: "entity:b", title: "Después de /clear" };

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset();
  get.mockResolvedValue({ items: [] });
});
afterEach(() => vi.useRealTimers());

describe("the conversation of a terminal", () => {
  it("is none until a conversation starts in it, and is asked for by the widget's id", async () => {
    const { result } = renderHook(() => useTerminalConversation("w 1"));
    await flush();
    expect(get).toHaveBeenCalledWith("/api/v1/terminal/sessions/w%201/conversations");
    expect(result.current).toBeNull();
  });

  it("a plain terminal never asks and never shows a conversation", async () => {
    get.mockResolvedValue({ items: [first] });
    const { result } = renderHook(() => useTerminalConversation("w1", false));
    await flush();
    emitChange("terminal");
    await flush();
    expect(get).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it("shows the newest one, and the next when the server says the terminal learned another", async () => {
    get.mockResolvedValueOnce({ items: [first] });
    const { result } = renderHook(() => useTerminalConversation("w1"));
    await flush();
    expect(result.current).toEqual(first);

    get.mockResolvedValueOnce({ items: [second, first] });
    emitChange("terminal");
    await flush();
    expect(result.current).toEqual(second);
  });

  it("ignores changes that are not about terminals", async () => {
    const { result } = renderHook(() => useTerminalConversation("w1"));
    await flush();
    get.mockClear();
    emitChange("memory");
    emitChange("people");
    await flush();
    expect(get).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it("keeps what it showed when it cannot ask again", async () => {
    get.mockResolvedValueOnce({ items: [first] });
    const { result } = renderHook(() => useTerminalConversation("w1"));
    await flush();
    get.mockRejectedValueOnce(new Error("sin red"));
    emitChange("terminal");
    await flush();
    expect(result.current).toEqual(first);
  });

  it("throws away an answer that arrives after a newer one", async () => {
    const slow = deferred<{ items: TerminalConversation[] }>();
    get.mockReturnValueOnce(slow.promise);
    get.mockResolvedValueOnce({ items: [second, first] });
    const { result } = renderHook(() => useTerminalConversation("w1"));
    emitChange("terminal");
    await flush();
    expect(result.current).toEqual(second);
    slow.resolve({ items: [first] });
    await flush();
    expect(result.current).toEqual(second);
  });

  it("stops listening when the widget goes away", async () => {
    const { unmount } = renderHook(() => useTerminalConversation("w1"));
    await flush();
    unmount();
    get.mockClear();
    emitChange("terminal");
    await flush();
    expect(get).not.toHaveBeenCalled();
  });
});
