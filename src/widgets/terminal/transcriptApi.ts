// The conversation's messages over the sidecar's REST, and the kinds a piece of it can be saved as.

import { apiGet } from "../../lib/api/client";

export interface Message {
  /** Its place in the conversation, from 0. */
  seq: number;
  id: string;
  role: "user" | "assistant";
  /** What was said, what Claude did (one action per line), or where Claude compacted. */
  kind: "message" | "action" | "compact";
  text: string;
  at: string | null;
  /** The text was longer than what is kept. */
  cut: boolean;
}

/** Elodyne's copy of the conversation is brought up to date from the file while it is read. */
export interface CopyStatus {
  state: "ready" | "copying";
  done?: number;
  total?: number;
}

export interface MessagePage {
  items: Message[];
  /** Messages kept in all (every page). */
  total: number;
  page: number;
  pages: number;
  page_size: number;
  copy: CopyStatus;
}

export const SAVE_KINDS = ["idea", "decision", "question", "task", "error", "lesson"] as const;
export type SaveKind = (typeof SAVE_KINDS)[number];

/** The names the buttons that save use (the memory itself calls a lesson a "Lección"). */
export const SAVE_LABEL: Record<SaveKind, string> = {
  idea: "Idea", decision: "Decisión", question: "Pregunta", task: "Tarea", error: "Error", lesson: "Conocimiento",
};

/** A page of the conversation; the newest one when `page` is left out. */
export function fetchMessages(projectId: string, session: string, page?: number): Promise<MessagePage> {
  return apiGet<MessagePage>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(session)}/messages`,
    page === undefined ? undefined : { page },
  );
}
