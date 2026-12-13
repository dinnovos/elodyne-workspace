import { describe, expect, it } from "vitest";
import { entity } from "../history/fixtures";
import { marksBySeq, sameMarks } from "./savedMarks";
import type { Message } from "./transcriptApi";

let seq = 0;
const message = (text: string, over: Partial<Message> = {}): Message =>
  ({ seq: seq++, id: `m${seq}`, role: "assistant", kind: "message", text, at: null, cut: false, ...over });
const saved = (id: string, origin: Record<string, unknown> | null) => entity(id, `Item ${id}`, null, { origin });

describe("which messages produced something saved", () => {
  it("marks the message a selection was saved from, whether or not it is loaded", () => {
    const marks = marksBySeq([saved("a", { kind: "conversation", seq: 7 })], [message("otra cosa")]);
    expect([...marks.keys()]).toEqual([7]);
  });

  it("finds the message that has the words an agent quoted, collapsing whitespace, the newest one first", () => {
    seq = 0;
    const older = message("ayer: decidimos usar\n  puntaje ponderado");
    const newer = message("Repito: decidimos usar puntaje ponderado");
    const marks = marksBySeq([saved("a", { kind: "conversation", quote: "decidimos usar puntaje" })], [older, newer]);
    expect([...marks.keys()]).toEqual([newer.seq]);
  });

  it("marks nothing for an item with no origin or words that are not in what is loaded, nor in actions", () => {
    seq = 0;
    const action = message("Read · decidimos usar puntaje", { kind: "action" });
    const marks = marksBySeq([saved("a", null), saved("b", { quote: "decidimos usar puntaje" }), saved("c", { quote: "no está aquí" })], [action, message("hola")]);
    expect(marks.size).toBe(0);
  });

  it("keeps every item of the same message", () => {
    const marks = marksBySeq([saved("a", { seq: 3 }), saved("b", { seq: 3 })], []);
    expect(marks.get(3)?.map(e => e.id)).toEqual(["entity:a", "entity:b"]);
  });
});

describe("sameMarks", () => {
  it("tells a change of title or state from the same list read again", () => {
    const a = entity("a", "Uno", null);
    expect(sameMarks([a], [{ ...a }])).toBe(true);
    expect(sameMarks([a], [{ ...a, title: "Otro" }])).toBe(false);
    expect(sameMarks([a], [{ ...a, status: "done" }])).toBe(false);
    expect(sameMarks([a], undefined)).toBe(false);
  });
});
