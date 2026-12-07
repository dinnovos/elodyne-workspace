// The conversation's messages and the saving of a block of one, over the sidecar's REST.

import { apiGet, apiPost } from "../../lib/api/client";
import type { Entity } from "../history/api";

export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: string | null;
  /** The text was longer than the server shows. */
  cut: boolean;
}

export interface Transcript {
  items: Message[];
  /** There are older messages than the ones listed. */
  older: boolean;
}

export const SAVE_KINDS = ["idea", "decision", "question", "task", "error", "lesson"] as const;
export type SaveKind = (typeof SAVE_KINDS)[number];

/** The names the buttons that save use (the memory itself calls a lesson a "Lección"). */
export const SAVE_LABEL: Record<SaveKind, string> = {
  idea: "Idea", decision: "Decisión", question: "Pregunta", task: "Tarea", error: "Error", lesson: "Conocimiento",
};

/** What the server answers when something with that title is already saved. */
export const DUPLICATE_ERROR = "something with that title already exists";

export function fetchMessages(projectId: string, session: string): Promise<Transcript> {
  return apiGet<Transcript>(`/api/v1/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(session)}/messages`);
}

export interface BlockToSave {
  kind: SaveKind;
  title: string;
  content: string;
  projectId: string;
  session: string;
  /** `<message id>#<block n>` of the first block taken. */
  message: string;
  occurredAt: string | null;
}

export function saveBlock(b: BlockToSave): Promise<Entity & { tied?: boolean }> {
  return apiPost("/api/v1/entities", {
    kind: b.kind, title: b.title, content: b.content, project_id: b.projectId,
    session: b.session, message: b.message,
    ...(b.occurredAt ? { occurred_at: b.occurredAt } : {}),
  });
}
