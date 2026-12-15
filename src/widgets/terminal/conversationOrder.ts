// How the list is ordered: by the last message or by when the conversation was created.

import type { Conversation } from "./conversationsApi";

export type Order = "last" | "created";

export const ORDER_LABEL: Record<Order, string> = {
  last: "Último mensaje",
  created: "Creación",
};

const STORAGE_KEY = "elodyne.conversations.order";

/** The order the person chose last time; a comfort, so any failure falls back to the default. */
export function readOrder(): Order {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === "created" || saved === "last" ? saved : "last";
  } catch {
    return "last";
  }
}

export function saveOrder(order: Order): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, order);
  } catch {
    // Private window or blocked storage: the choice just is not remembered.
  }
}

/** The instant a conversation is ordered by, or NaN when it is not known. */
function instant(conversation: Conversation, order: Order): number {
  return Date.parse(order === "last" ? conversation.last_activity : conversation.started_at ?? "");
}

/** Newest first. Those whose date is unknown go last, and ties keep a fixed order. */
export function sortConversations(items: Conversation[], order: Order): Conversation[] {
  return [...items].sort((a, b) => {
    const [ka, kb] = [instant(a, order), instant(b, order)];
    const [unknownA, unknownB] = [Number.isNaN(ka), Number.isNaN(kb)];
    if (unknownA !== unknownB) return unknownA ? 1 : -1;
    if (!unknownA && ka !== kb) return kb - ka;
    return a.id.localeCompare(b.id);
  });
}
