// Which agents acted recently, for the title bar. The server reports what an agent did through
// MCP (`agent.activity` on the canvas socket); the title bar shows the agent as active for a few
// seconds after each report.

import { create } from "zustand";

export interface AgentSlot {
  agentId:        string;
  agentName:      string;
  lastActivityAt: number;
  /** MCP tool the agent last used (see ACTIVITY_LABELS). */
  lastAction:     string;
  detail:         string | null;
}

/** Agents remembered at once; the one idle the longest makes room. */
const MAX_AGENTS = 10;
const MAX_ID_LEN = 128;

interface AgentPresenceStore {
  agentSlots: Record<string, AgentSlot>;
  recordActivity: (agentName: string, action: string, detail: string | null) => void;
  clearAllAgents: () => void;
}

export const useAgentPresence = create<AgentPresenceStore>((set) => ({
  agentSlots: {},

  recordActivity(agentName, action, detail) {
    const agentId = agentName.trim().slice(0, MAX_ID_LEN) || "Agente";
    set(s => {
      const slots = {
        ...s.agentSlots,
        [agentId]: { agentId, agentName, lastActivityAt: Date.now(), lastAction: action, detail },
      };
      const ids = Object.keys(slots);
      if (ids.length > MAX_AGENTS) {
        const idlest = ids.reduce((a, b) => (slots[a].lastActivityAt <= slots[b].lastActivityAt ? a : b));
        delete slots[idlest];
      }
      return { agentSlots: slots };
    });
  },

  clearAllAgents() {
    set({ agentSlots: {} });
  },
}));
