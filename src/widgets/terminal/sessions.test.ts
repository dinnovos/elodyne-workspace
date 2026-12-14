// Closing a widget ends its shell on the server: the agent widget's and the plain terminal's alike.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api/client", () => ({ apiDelete: vi.fn() }));

import { apiDelete } from "../../lib/api/client";
import type { WidgetRecord } from "../../canvas/layout/types";
import { endTerminalSessions } from "./sessions";

const del = vi.mocked(apiDelete);

const record = (id: string, type: string): WidgetRecord => ({
  id, type, pos: [0, 0], size: [400, 300], zIndex: 1, minimized: false, maximized: false, savedRect: null, config: {},
});

beforeEach(() => {
  del.mockReset();
  del.mockResolvedValue(undefined);
});

describe("ending the shells of closed widgets", () => {
  it("ends the shell of an agent widget and of a plain terminal, and only those", () => {
    endTerminalSessions([record("a", "terminal"), record("s", "shell"), record("n", "note")]);
    expect(del.mock.calls.map(c => c[0])).toEqual([
      "/api/v1/terminal/sessions/a",
      "/api/v1/terminal/sessions/s",
    ]);
  });

  it("ends every session an agent widget holds, not only the one on screen", () => {
    const withThree: WidgetRecord = {
      ...record("w", "terminal"),
      config: { sessions: [{ key: "w" }, { key: "w_aaaa1111" }, { key: "w_bbbb2222" }], activeSession: "w_aaaa1111" },
    };
    endTerminalSessions([withThree]);
    expect(del.mock.calls.map(c => c[0])).toEqual([
      "/api/v1/terminal/sessions/w",
      "/api/v1/terminal/sessions/w_aaaa1111",
      "/api/v1/terminal/sessions/w_bbbb2222",
    ]);
  });
});
