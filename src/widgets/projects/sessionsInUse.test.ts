import { describe, expect, it } from "vitest";
import type { CanvasTab, WidgetRecord } from "../../canvas/layout/types";
import { sessionsInUse } from "./sessionsInUse";

const SESSION = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

function widget(id: string, type: string, config: Record<string, unknown> = {}): WidgetRecord {
  return { id, type, pos: [0, 0], size: [100, 100], zIndex: 1, minimized: false, maximized: false, savedRect: null, config };
}
function canvas(id: string, label: string, widgets: WidgetRecord[]): CanvasTab {
  return { id, label, widgets, viewport: { x: 0, y: 0, zoom: 1 }, maxZ: 10 };
}

describe("sessionsInUse", () => {
  it("finds the terminal that continues a conversation, with its desktop", () => {
    const found = sessionsInUse([
      canvas("c1", "Principal", []),
      canvas("c2", "Albi", [widget("t1", "terminal", { resumeSessionId: SESSION })]),
    ]);
    expect(found.get(SESSION)).toEqual({ canvasId: "c2", canvasLabel: "Albi", widgetId: "t1" });
  });

  it("finds a conversation continued by one of several sessions of an Agente widget", () => {
    const found = sessionsInUse([
      canvas("c2", "Albi", [widget("t1", "terminal", { sessions: [{ key: "t1" }, { key: "t1_ab12cd34", resume: { id: SESSION, fork: false } }] })]),
    ]);
    expect(found.get(SESSION)).toEqual({ canvasId: "c2", canvasLabel: "Albi", widgetId: "t1" });
  });

  it("does not count a session that continues a conversation as a copy", () => {
    const found = sessionsInUse([
      canvas("c2", "Albi", [widget("t1", "terminal", { sessions: [{ key: "t1_ab12cd34", resume: { id: SESSION, fork: true } }] })]),
    ]);
    expect(found.size).toBe(0);
  });

  it("ignores plain terminals and other widgets that happen to carry the same key", () => {
    const found = sessionsInUse([
      canvas("c1", "Principal", [widget("t1", "terminal"), widget("n1", "note", { resumeSessionId: SESSION })]),
    ]);
    expect(found.size).toBe(0);
  });

  it("keeps the first terminal when two continue the same conversation", () => {
    const found = sessionsInUse([
      canvas("c1", "Principal", [widget("t1", "terminal", { resumeSessionId: SESSION })]),
      canvas("c2", "Albi", [widget("t2", "terminal", { resumeSessionId: SESSION })]),
    ]);
    expect(found.get(SESSION)?.widgetId).toBe("t1");
  });
});

describe("sessionsInUse and copies", () => {
  it("does not count a terminal that continues a conversation as a copy: the original is still free", () => {
    const found = sessionsInUse([
      canvas("c1", "Principal", [widget("t1", "terminal", { resumeSessionId: SESSION, resumeFork: true })]),
    ]);
    expect(found.size).toBe(0);
  });
});
