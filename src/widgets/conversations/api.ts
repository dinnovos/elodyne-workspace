// Types and calls of the project's conversations (the Agente list and the Projects hub) (route in elodyne-core/src/routes/conversations.rs).

import { apiGet } from "../../lib/api/client";

export interface Conversation {
  /** The Claude Code session id (a UUID): what resuming a conversation takes. */
  id: string;
  /** The title Claude gave it, when it has one. */
  title: string | null;
  first_prompt: string;
  /** Null when the conversation has a single message. */
  last_prompt: string | null;
  started_at: string | null;
  last_activity: string;
  git_branch: string | null;
  size_bytes: number;
  /** The conversation's entity in the memory; null only if the memory could not be reached. */
  entity_id: string | null;
  /** How many things (decisions, tasks...) came out of it. */
  linked: number;
}

export interface ConversationList {
  items: Conversation[];
}

export function fetchConversations(projectId: string): Promise<ConversationList> {
  return apiGet<ConversationList>(`/api/v1/projects/${encodeURIComponent(projectId)}/conversations`);
}
