export interface SessionSummary {
  session_id: string;
  message_count: number;
  turn_count: number;
  last_message_at: string;
  last_message_preview: string;
  total_tokens: number;
  /** Custom name stored client-side in localStorage. */
  customName?: string;
}

export interface SessionsListResponse {
  sessions: SessionSummary[];
}
