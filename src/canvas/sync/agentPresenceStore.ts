import { create } from "zustand";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AgentActivity {
  id:        string;
  agentName: string;
  action:    string;
  detail:    string | null;
  timestamp: number;
}

interface AgentPresenceState {
  /** Name of the most recently active agent, null if none seen yet. */
  agentName:      string | null;
  /** Unix ms of the last recorded activity. Used by AgentIndicator to derive isActive. */
  lastActivityAt: number | null;
  /** True while an agent.thinking event is active. Auto-resets after THINKING_TTL_MS. */
  isThinking:        boolean;
  thinkingAgentName: string | null;
  /** Optional short description of what the agent is doing (from agent.thinking payload.task). */
  thinkingTask:      string | null;
  /** Chronological feed, newest-first. Capped at FEED_MAX entries. */
  feed:        AgentActivity[];
  /** Entries added since the feed panel was last opened. */
  unreadCount: number;
}

interface AgentPresenceStore extends AgentPresenceState {
  /**
   * Record a completed agent action into the feed.
   * Called by useCanvasSync on every agent.activity event.
   */
  recordActivity: (agentName: string, action: string, detail: string | null) => void;
  /**
   * Set or clear the thinking state.
   * Pass thinking=true to start, thinking=false (or call setThinking()) to stop.
   * The state auto-clears after THINKING_TTL_MS regardless.
   */
  setThinking: (thinking: boolean, agentName?: string, task?: string) => void;
  /** Reset unread badge. Call when the feed panel opens. */
  markFeedRead: () => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FEED_MAX = 50;

/** Milliseconds after which a hanging thinking state auto-clears. */
const THINKING_TTL_MS = 30_000;

// ---------------------------------------------------------------------------
// Module-level timer — kept outside Zustand to avoid stale-closure issues.
// ---------------------------------------------------------------------------

let _thinkingTimer: ReturnType<typeof setTimeout> | null = null;

function clearThinkingTimer(): void {
  if (_thinkingTimer !== null) {
    clearTimeout(_thinkingTimer);
    _thinkingTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useAgentPresence = create<AgentPresenceStore>((set) => ({
  agentName:         null,
  lastActivityAt:    null,
  isThinking:        false,
  thinkingAgentName: null,
  thinkingTask:      null,
  feed:              [],
  unreadCount:       0,

  recordActivity(agentName, action, detail) {
    const entry: AgentActivity = {
      id:        `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      agentName,
      action,
      detail,
      timestamp: Date.now(),
    };
    set(s => ({
      agentName,
      lastActivityAt: entry.timestamp,
      feed:           [entry, ...s.feed].slice(0, FEED_MAX),
      unreadCount:    s.unreadCount + 1,
    }));
  },

  setThinking(thinking, agentName, task) {
    // Cancel any running auto-reset timer before scheduling a new one.
    clearThinkingTimer();

    if (thinking) {
      _thinkingTimer = setTimeout(() => {
        useAgentPresence.setState({
          isThinking:        false,
          thinkingAgentName: null,
          thinkingTask:      null,
        });
        _thinkingTimer = null;
      }, THINKING_TTL_MS);
    }

    set({
      isThinking:        thinking,
      thinkingAgentName: thinking ? (agentName ?? null) : null,
      thinkingTask:      thinking ? (task      ?? null) : null,
    });
  },

  markFeedRead() {
    set({ unreadCount: 0 });
  },
}));
