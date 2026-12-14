// The Claude Code conversation that runs in a terminal widget. The shell carries the widget's id
// and the SessionStart hook sends it back with the conversation's id, so the server knows which
// conversation is whose; the widget only asks. Asked when it appears and again each time the
// server says a terminal learned one (`data.changed` for the resource "terminal"), so a hidden
// widget that missed the event still finds out when it comes back. If the answer cannot be read
// the panel keeps what it had: it is an aid, never something the terminal depends on.

import { useEffect, useState } from "react";
import { apiGet } from "../../lib/api/client";

export const TERMINAL_RESOURCE = "terminal";

export interface TerminalConversation {
  /** The Claude Code session id. */
  session_id: string;
  /** The conversation's entity in the memory. */
  entity_id: string;
  title: string;
}

interface TerminalConversations {
  /** Newest first: after `/clear` the terminal holds a new conversation. */
  items: TerminalConversation[];
}

export function fetchTerminalConversations(terminalId: string): Promise<TerminalConversations> {
  return apiGet<TerminalConversations>(`/api/v1/terminal/sessions/${encodeURIComponent(terminalId)}/conversations`);
}

/** The newest conversation of the terminal, or null while none has started. */
export function useTerminalConversation(terminalId: string, enabled = true): TerminalConversation | null {
  const [current, setCurrent] = useState<TerminalConversation | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let sequence = 0;
    const load = () => {
      const mine = ++sequence;
      fetchTerminalConversations(terminalId)
        .then(answer => { if (alive && mine === sequence) setCurrent(answer.items[0] ?? null); })
        .catch(() => { /* keeps what it had */ });
    };
    load();
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (resource === TERMINAL_RESOURCE || resource === "*") load();
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      alive = false;
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [terminalId, enabled]);

  return enabled ? current : null;
}
