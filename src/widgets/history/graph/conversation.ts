// Which Claude Code conversation an entity of the graph belongs to, so it can be resumed from there.

import type { Connection, Entity } from "../api";

/** The Claude Code session of a conversation's entity, or null for anything else. */
function sessionOf(entity: Entity): string | null {
  const id = entity.fields?.session_id;
  return entity.kind === "source" && entity.subtype === "conversation" && typeof id === "string" ? id : null;
}

/** Which conversation to resume from here: the entity itself when it is one, else the one it came from. */
export function conversationOf(entity: Entity, connections: Connection[]): { session: string; itself: boolean } | null {
  const itself = sessionOf(entity);
  if (itself) return { session: itself, itself: true };
  for (const c of connections) {
    if (c.relation !== "came_from" || c.direction !== "outgoing" || !c.other) continue;
    const session = sessionOf(c.other);
    if (session) return { session, itself: false };
  }
  return null;
}
