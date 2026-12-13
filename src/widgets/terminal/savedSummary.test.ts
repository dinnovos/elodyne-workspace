import { describe, expect, it } from "vitest";
import { entity } from "../history/fixtures";
import { closingNote, savedNotice, summarize, waitingCount } from "./savedSummary";

const status = (e: { status: string }) => e.status;
const task = (id: string, over = {}) => entity(id, `Tarea ${id}`, null, { kind: "task", ...over });

describe("what a conversation left", () => {
  it("counts what is open, what waits for someone and what is in doubt, and leaves out what is closed", () => {
    const summary = summarize([
      task("t1"), task("t2"), task("t3", { status: "done" }), task("t4", { status: "archived" }),
      entity("q1", "¿Cuenta?", null, { kind: "question", confirmation: "suggested" }),
      entity("d1", "Usar X", null, { kind: "decision" }),
    ], status);
    expect(summary.open).toBe(4);
    expect(summary.doubts).toBe(1);
    expect(Object.fromEntries(summary.waiting)).toEqual({ task: 2, question: 1 });
    expect(waitingCount(summary)).toBe(3);
  });

  it("uses the status the person just chose, not the one the server still lists", () => {
    const summary = summarize([task("t1")], () => "done");
    expect(summary.open).toBe(0);
  });
});

describe("the note before closing a terminal", () => {
  it("says nothing when nothing waits and nothing is in doubt: a decision is not pending", () => {
    expect(closingNote(summarize([entity("d1", "Usar X", null, { kind: "decision" })], status))).toBeNull();
    expect(closingNote(summarize([], status))).toBeNull();
  });

  it("names what waits by kind and what is in doubt, and says that what was saved stays", () => {
    const note = closingNote(summarize([
      task("t1"), task("t2"),
      entity("q1", "¿Cuenta?", null, { kind: "question", confirmation: "suggested" }),
    ], status));
    expect(note).toContain("quedan 3 pendientes (2 tareas, 1 pregunta)");
    expect(note).toContain("hay 1 guardado sin confirmar");
    expect(note).toContain("sigue en Elodyne");
  });

  it("reads right for one pending thing and for errors", () => {
    expect(closingNote(summarize([task("t1")], status))).toContain("queda 1 pendiente (1 tarea)");
    expect(closingNote(summarize([entity("e1", "Falla", null, { kind: "error" }), entity("e2", "Otra", null, { kind: "error" })], status))).toContain("2 errores");
  });
});

describe("the notice of what was just saved", () => {
  it("names a single item and counts several", () => {
    expect(savedNotice([entity("d1", "Usar X", null, { kind: "decision" })])).toBe("Se guardó: Decisión «Usar X»");
    expect(savedNotice([task("a"), task("b")])).toBe("Se guardaron 2 elementos (tarea)");
    expect(savedNotice([task("a"), entity("d1", "Usar X", null, { kind: "decision" })])).toBe("Se guardaron 2 elementos");
  });
});
