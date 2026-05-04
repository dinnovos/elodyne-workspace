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
  projectId: string | null;
  taskId:    string | null;
}

export interface AgentProgress {
  operationId: string;
  label:       string;
  current:     number;
  total:       number;
  startedAt:   number;
  updatedAt:   number;
}

export interface AgentSlot {
  agentId:        string;
  agentName:      string;
  isThinking:     boolean;
  thinkingTask:   string | null;
  lastActivityAt: number | null;
  /** Active progress operations keyed by operationId. */
  progress:       Record<string, AgentProgress>;
  /** Project this agent is currently working in (from project_resolve). */
  projectId:      string | null;
  /** Specific kanban task this agent is currently working on. */
  taskId:         string | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FEED_MAX              = 50;
const THINKING_TTL_MS       = 5 * 60_000;   // 5 min — LLM calls with large context can exceed 30s
const PROGRESS_TTL_MS       = 10 * 60_000;  // 10 min — consolidation / batch ops can take minutes
const MAX_CONCURRENT_AGENTS = 8;
const MAX_LABEL_LEN         = 120;
const MAX_AGENT_ID_LEN      = 128;

// ---------------------------------------------------------------------------
// Module-level timers — outside Zustand to avoid stale-closure issues.
// One map entry per (agentId + optional suffix for progress TTL).
// ---------------------------------------------------------------------------

const _agentTimers = new Map<string, ReturnType<typeof setTimeout>>();

function timerKey(agentId: string, suffix = "thinking"): string {
  return `${agentId}::${suffix}`;
}

function clearAgentTimer(agentId: string, suffix = "thinking"): void {
  const key = timerKey(agentId, suffix);
  const t = _agentTimers.get(key);
  if (t !== undefined) {
    clearTimeout(t);
    _agentTimers.delete(key);
  }
}

function setAgentTimer(
  agentId: string,
  suffix: string,
  ms: number,
  cb: () => void,
): void {
  clearAgentTimer(agentId, suffix);
  _agentTimers.set(timerKey(agentId, suffix), setTimeout(cb, ms));
}

function clearAllAgentTimers(): void {
  _agentTimers.forEach(t => clearTimeout(t));
  _agentTimers.clear();
}

/** Clears every timer (thinking + all progress ops) registered for a given agent. */
function clearAllTimersForAgent(agentId: string): void {
  const prefix = `${agentId}::`;
  const toDelete: string[] = [];
  for (const key of _agentTimers.keys()) {
    if (key.startsWith(prefix)) toDelete.push(key);
  }
  for (const key of toDelete) {
    const t = _agentTimers.get(key);
    if (t !== undefined) clearTimeout(t);
    _agentTimers.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sanitizeId(raw: string): string {
  return raw.slice(0, MAX_AGENT_ID_LEN);
}

function sanitizeLabel(raw: string): string {
  return raw.slice(0, MAX_LABEL_LEN);
}

function resolveAgentId(agentId: string | undefined, agentName: string): string {
  return sanitizeId((agentId?.trim() || agentName).trim() || "agent");
}

/** Returns the agentId to evict when the cap is exceeded (oldest lastActivityAt), or null if empty. */
function pickEvictionTarget(slots: Record<string, AgentSlot>): string | null {
  let oldest: string | null = null;
  let oldestTime = Infinity;
  for (const [id, slot] of Object.entries(slots)) {
    const t = slot.lastActivityAt ?? 0;
    if (t < oldestTime) { oldestTime = t; oldest = id; }
  }
  return oldest;
}

/**
 * Evicts one agent from slots when cap is exceeded.
 * Mutates `slots` in-place (caller must pass a copy).
 */
function enforceSlotCap(slots: Record<string, AgentSlot>, incomingId: string): void {
  if (slots[incomingId] || Object.keys(slots).length < MAX_CONCURRENT_AGENTS) return;
  const evict = pickEvictionTarget(slots);
  if (!evict) return;
  clearAllTimersForAgent(evict);
  delete slots[evict];
  console.warn("[agent-presence] cap reached, evicting:", evict);
}

// ---------------------------------------------------------------------------
// Store state & actions
// ---------------------------------------------------------------------------

interface AgentPresenceState {
  /** Per-agent presence slots. Keyed by agentId. */
  agentSlots: Record<string, AgentSlot>;

  // ── Legacy selectors (Sprint 1 API — derived from agentSlots) ────────────
  /** Name of the most recently active agent. */
  agentName:         string | null;
  /** Unix ms of the most recent activity across all agents. */
  lastActivityAt:    number | null;
  /** True if any agent is currently thinking. */
  isThinking:        boolean;
  /** Name of the first agent currently thinking. */
  thinkingAgentName: string | null;
  /** Task of the first agent currently thinking. */
  thinkingTask:      string | null;

  // ── Feed ─────────────────────────────────────────────────────────────────
  feed:        AgentActivity[];
  unreadCount: number;
}

interface AgentPresenceActions {
  /** Record a completed MCP action into the global feed. */
  recordActivity: (
    agentName: string,
    action:    string,
    detail:    string | null,
    agentId?:  string,
    projectId?: string,
    taskId?:    string,
  ) => void;

  /** Set or clear the thinking state for a specific agent. */
  setThinkingForAgent: (
    agentId:    string,
    agentName:  string,
    thinking:   boolean,
    task?:      string,
    projectId?: string,
    taskId?:    string,
  ) => void;

  /**
   * Sprint 1 compat shim — uses agentName as agentId when not provided.
   * Called by legacy code that doesn't know about agentId.
   */
  setThinking: (thinking: boolean, agentName?: string, task?: string) => void;

  /** Update or create a progress entry for an agent operation. */
  recordProgress: (
    agentId:     string,
    agentName:   string,
    operationId: string,
    label:       string,
    current:     number,
    total:       number,
    projectId?:  string,
    taskId?:     string,
  ) => void;

  /** Remove a single agent slot (called on TTL expiry or explicit clear). */
  clearAgent: (agentId: string) => void;

  /** Remove all agent slots (called on WebSocket disconnect). */
  clearAllAgents: () => void;

  /** Reset unread badge. Call when the feed panel opens. */
  markFeedRead: () => void;
}

type AgentPresenceStore = AgentPresenceState & AgentPresenceActions;

// ---------------------------------------------------------------------------
// Derived legacy fields — recomputed after every state mutation.
// ---------------------------------------------------------------------------

function deriveLegacyFields(
  slots: Record<string, AgentSlot>,
): Pick<AgentPresenceState,
  "agentName" | "lastActivityAt" | "isThinking" | "thinkingAgentName" | "thinkingTask"
> {
  const slotList = Object.values(slots);

  // Most recently active agent
  let latestSlot: AgentSlot | null = null;
  let latestTime = -1;
  for (const s of slotList) {
    if ((s.lastActivityAt ?? -1) > latestTime) {
      latestTime = s.lastActivityAt ?? -1;
      latestSlot = s;
    }
  }

  // First thinking agent
  const thinkingSlot = slotList.find(s => s.isThinking) ?? null;

  return {
    agentName:         latestSlot?.agentName         ?? null,
    lastActivityAt:    latestSlot?.lastActivityAt    ?? null,
    isThinking:        thinkingSlot !== null,
    thinkingAgentName: thinkingSlot?.agentName       ?? null,
    thinkingTask:      thinkingSlot?.thinkingTask    ?? null,
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useAgentPresence = create<AgentPresenceStore>((set, get) => ({
  agentSlots:        {},
  agentName:         null,
  lastActivityAt:    null,
  isThinking:        false,
  thinkingAgentName: null,
  thinkingTask:      null,
  feed:              [],
  unreadCount:       0,

  // ── recordActivity ────────────────────────────────────────────────────────

  recordActivity(agentName, action, detail, agentId, projectId, taskId) {
    const id = resolveAgentId(agentId, agentName);
    const now = Date.now();

    const entry: AgentActivity = {
      id:        crypto.randomUUID(),
      agentName,
      action,
      detail,
      timestamp: now,
      projectId: projectId ?? null,
      taskId:    taskId    ?? null,
    };

    set(s => {
      const slots = { ...s.agentSlots };

      enforceSlotCap(slots, id);

      slots[id] = {
        ...(slots[id] ?? {
          agentId:    id,
          agentName,
          isThinking: false,
          thinkingTask: null,
          progress:   {},
          projectId:  null,
          taskId:     null,
        }),
        agentId:        id,
        agentName,
        lastActivityAt: now,
        ...(projectId !== undefined && { projectId }),
        ...(taskId    !== undefined && { taskId }),
      };

      return {
        agentSlots:  slots,
        feed:        [entry, ...s.feed].slice(0, FEED_MAX),
        unreadCount: s.unreadCount + 1,
        ...deriveLegacyFields(slots),
      };
    });
  },

  // ── setThinkingForAgent ───────────────────────────────────────────────────

  setThinkingForAgent(agentId, agentName, thinking, task, projectId, taskId) {
    clearAgentTimer(agentId, "thinking");

    if (thinking) {
      // Renew the unified agent TTL — clears ALL timers for this agent on expiry
      // to avoid race between thinking-TTL and progress-TTL competing to clear the slot.
      setAgentTimer(agentId, "thinking", THINKING_TTL_MS, () => {
        // Only clear if truly idle (no live progress ops)
        const slot = get().agentSlots[agentId];
        if (!slot || Object.keys(slot.progress).length === 0) {
          get().clearAgent(agentId);
        } else {
          // Has active progress — just clear the thinking flag
          set(s => {
            const slots = { ...s.agentSlots };
            if (slots[agentId]) {
              slots[agentId] = { ...slots[agentId], isThinking: false, thinkingTask: null };
            }
            return { agentSlots: slots, ...deriveLegacyFields(slots) };
          });
        }
      });
    }

    set(s => {
      const slots = { ...s.agentSlots };

      if (!thinking && !slots[agentId]) {
        // Nothing to clear — slot already gone, bail out without triggering re-render
        return s;
      }

      if (thinking) {
        enforceSlotCap(slots, agentId);

        slots[agentId] = {
          ...(slots[agentId] ?? {
            agentId,
            agentName,
            lastActivityAt: null,
            progress:       {},
            projectId:      null,
            taskId:         null,
          }),
          agentId,
          agentName,
          isThinking:   true,
          thinkingTask: task ? sanitizeLabel(task) : null,
          ...(projectId !== undefined && { projectId }),
          ...(taskId    !== undefined && { taskId }),
        };
      } else {
        if (slots[agentId]) {
          slots[agentId] = {
            ...slots[agentId],
            isThinking:   false,
            thinkingTask: null,
          };
          // Remove slot entirely if it has no other live state
          const slot = slots[agentId];
          const hasProgress = Object.keys(slot.progress).length > 0;
          const hasRecentActivity =
            slot.lastActivityAt !== null &&
            Date.now() - slot.lastActivityAt < THINKING_TTL_MS;
          if (!hasProgress && !hasRecentActivity) {
            delete slots[agentId];
          }
        }
      }

      return { agentSlots: slots, ...deriveLegacyFields(slots) };
    });
  },

  // ── setThinking (Sprint 1 compat shim) ────────────────────────────────────

  setThinking(thinking, agentName, task) {
    const id = resolveAgentId(undefined, agentName ?? "agent");
    get().setThinkingForAgent(id, agentName ?? "Agente", thinking, task);
  },

  // ── recordProgress ────────────────────────────────────────────────────────

  recordProgress(agentId, agentName, operationId, label, current, total, projectId, taskId) {
    const now   = Date.now();
    const safeLabel = sanitizeLabel(label);
    const safeCurrent = Math.min(Math.max(0, current), total);

    // Reset progress TTL — each update keeps the slot alive
    setAgentTimer(agentId, `progress:${operationId}`, PROGRESS_TTL_MS, () => {
      set(s => {
        const slots = { ...s.agentSlots };
        if (slots[agentId]) {
          const progress = { ...slots[agentId].progress };
          delete progress[operationId];
          slots[agentId] = { ...slots[agentId], progress };
          if (!slots[agentId].isThinking && Object.keys(progress).length === 0) {
            delete slots[agentId];
          }
        }
        return { agentSlots: slots, ...deriveLegacyFields(slots) };
      });
    });

    set(s => {
      const slots = { ...s.agentSlots };

      enforceSlotCap(slots, agentId);

      const existing = slots[agentId] ?? {
        agentId,
        agentName,
        isThinking:     false,
        thinkingTask:   null,
        lastActivityAt: now,
        progress:       {},
        projectId:      null,
        taskId:         null,
      };

      const isDone = safeCurrent >= total;
      const newProgress = { ...existing.progress };

      if (isDone) {
        // Remove completed operation from live progress
        delete newProgress[operationId];
        clearAgentTimer(agentId, `progress:${operationId}`);
      } else {
        newProgress[operationId] = {
          operationId,
          label:     safeLabel,
          current:   safeCurrent,
          total,
          startedAt: existing.progress[operationId]?.startedAt ?? now,
          updatedAt: now,
        };
      }

      slots[agentId] = {
        ...existing,
        agentId,
        agentName,
        lastActivityAt: now,
        progress:       newProgress,
        ...(projectId !== undefined && { projectId }),
        ...(taskId    !== undefined && { taskId }),
      };

      // If operation completed, add a feed entry and clean up slot if idle
      let feed = s.feed;
      let unreadCount = s.unreadCount;
      if (isDone) {
        const entry: AgentActivity = {
          id:        crypto.randomUUID(),
          agentName,
          action:    "agent.progress",
          detail:    safeLabel,
          timestamp: now,
          projectId: projectId ?? existing.projectId ?? null,
          taskId:    taskId    ?? existing.taskId    ?? null,
        };
        feed = [entry, ...s.feed].slice(0, FEED_MAX);
        unreadCount = s.unreadCount + 1;

        // Remove slot if now idle
        const slot = slots[agentId];
        if (!slot.isThinking && Object.keys(slot.progress).length === 0) {
          delete slots[agentId];
        }
      }

      return {
        agentSlots: slots,
        feed,
        unreadCount,
        ...deriveLegacyFields(slots),
      };
    });
  },

  // ── clearAgent ────────────────────────────────────────────────────────────

  clearAgent(agentId) {
    clearAllTimersForAgent(agentId);

    set(s => {
      const slots = { ...s.agentSlots };
      delete slots[agentId];
      return { agentSlots: slots, ...deriveLegacyFields(slots) };
    });
  },

  // ── clearAllAgents ────────────────────────────────────────────────────────

  clearAllAgents() {
    clearAllAgentTimers();
    set({
      agentSlots:        {},
      agentName:         null,
      lastActivityAt:    null,
      isThinking:        false,
      thinkingAgentName: null,
      thinkingTask:      null,
    });
  },

  // ── markFeedRead ──────────────────────────────────────────────────────────

  markFeedRead() {
    set({ unreadCount: 0 });
  },
}));
