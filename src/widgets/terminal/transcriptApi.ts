// The conversation's messages over the sidecar's REST, and the kinds a piece of it can be saved as.

import { apiGet, apiGetBlob } from "../../lib/api/client";

/** An image the person's message points at. */
export interface MessageImage {
  /** Its number in the message: where the picture is asked for. */
  n: number;
  name: string;
  /** The text it was written as in the message, to take it out of what is shown. */
  matched: string;
}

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
  /** Only the person's own messages, and only when they name a picture. */
  images?: MessageImage[];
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

/** A message that matches a search, with the words around the match. */
export interface MessageHit {
  seq: number;
  id: string;
  role: "user" | "assistant";
  at: string | null;
  snippet: string;
  /** The page it is on (pages of `page_size`, from 0). */
  page: number;
}

export interface SearchResults {
  items: MessageHit[];
  /** There were more matches than it shows. */
  truncated: boolean;
}

/** Longest search text the server accepts. */
export const SEARCH_MAX_CHARS = 200;

// The buttons that save a selection are declared with the kinds (kinds.ts).
export { SAVE_KINDS, SAVE_LABEL, type SaveKind } from "../kinds";

/** One of the pictures a message names; the server finds the file in its own copy of the message. */
export function fetchMessageImage(projectId: string, session: string, seq: number, n: number): Promise<Blob> {
  return apiGetBlob(`/api/v1/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(session)}/messages/${seq}/images/${n}`);
}

/** A page of the conversation; the newest one when `page` is left out. */
export function fetchMessages(projectId: string, session: string, page?: number): Promise<MessagePage> {
  return apiGet<MessagePage>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(session)}/messages`,
    page === undefined ? undefined : { page },
  );
}

/** The messages of the conversation that have every word of `text` (accents and case do not matter). */
export function searchMessages(projectId: string, session: string, text: string): Promise<SearchResults> {
  return apiGet<SearchResults>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(session)}/messages/search`,
    { q: text },
  );
}
