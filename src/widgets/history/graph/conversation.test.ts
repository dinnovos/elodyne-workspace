import { describe, expect, it } from "vitest";
import type { Connection } from "../api";
import { entity } from "../fixtures";
import { conversationOf } from "./conversation";

const SESSION = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";
const conversation = entity("v", "Arreglar el login", null, { kind: "source", subtype: "conversation", fields: { session_id: SESSION } });
const decision = entity("d", "Usar zonas", null);
const meeting = entity("m", "Reunión", null, { kind: "source", subtype: "meeting" });
const link = (relation: string, direction: "incoming" | "outgoing", other: typeof decision): Connection => (
  { relation, direction, confirmation: "confirmed", ref: other.id, other, commit: null }
);

describe("conversationOf", () => {
  it("is the entity itself when it is a conversation with a session", () => {
    expect(conversationOf(conversation, [])).toEqual({ session: SESSION, itself: true });
  });

  it("is the conversation a decision came from", () => {
    expect(conversationOf(decision, [link("came_from", "outgoing", conversation)])).toEqual({ session: SESSION, itself: false });
  });

  it("is nothing when it came from a meeting, from a conversation without a session, or the link goes the other way", () => {
    const noSession = entity("w", "Otra", null, { kind: "source", subtype: "conversation", fields: {} });
    expect(conversationOf(decision, [
      link("came_from", "outgoing", meeting),
      link("came_from", "outgoing", noSession),
      link("came_from", "incoming", conversation),
      link("affects", "outgoing", conversation),
    ])).toBeNull();
  });
});
