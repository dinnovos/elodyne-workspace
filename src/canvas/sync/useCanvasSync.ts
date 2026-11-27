// Server → app events over the canvas WebSocket: data changed (widgets refresh), an agent
// did something (toast + title bar presence), the database was reset. The desktop layout is
// the app's own (saved locally); the server never sends or stores it.

import { useEffect, useRef } from "react";
import { SERVER_URL } from "../../config";
import { showToast } from "../../hooks/toastStore";
import { ACTIVITY_LABELS } from "./activityLabels";
import { useAgentPresence } from "./agentPresenceStore";

const WS_URL = SERVER_URL.replace(/^http/, "ws") + "/api/v1/canvas/ws";
const RECONNECT_BASE_MS  = 2_000;
const RECONNECT_MAX_MS   = 30_000;

interface ServerMessage {
  type: "event";
  event_type?: string;
  payload?: unknown;
}

// ---------------------------------------------------------------------------
// Event dispatch
// ---------------------------------------------------------------------------

function handleEvent(eventType: string, payload: unknown): void {
  switch (eventType) {
    case "data.changed":
      window.dispatchEvent(new CustomEvent("elodyne:data-changed", { detail: payload }));
      break;

    case "agent.activity": {
      window.dispatchEvent(new CustomEvent("elodyne:agent-activity", { detail: payload }));
      const p = payload as {
        agent_name?: string; agent_id?: string; action?: string; detail?: string | null;
        project_id?: string; task_id?: string;
      } | undefined;
      const verb = p?.action ? (ACTIVITY_LABELS[p.action] ?? p.action) : "actuó";
      const who  = p?.agent_name ?? "Un agente";
      showToast(p?.detail ? `${who} ${verb} — ${p.detail}` : `${who} ${verb}`);
      useAgentPresence.getState().recordActivity(
        p?.agent_name ?? "Agente",
        p?.action     ?? "",
        p?.detail      ?? null,
        p?.agent_id,
        p?.project_id,
        p?.task_id,
      );
      break;
    }

    case "system.reset": {
      // Server wiped the DB — clear ALL persisted frontend state then reload.
      // 1. Nuke every elodyne:* key and any kg-draft:* keys from localStorage.
      const keysToDelete: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith("elodyne:") || k.startsWith("kg-draft:") || k === "kg:pending-open")) {
          keysToDelete.push(k);
        }
      }
      keysToDelete.forEach(k => localStorage.removeItem(k));
      sessionStorage.clear();

      // 2. Reload — widgets will remount and fetch from the now-empty API.
      window.location.reload();
      break;
    }

    default:
      console.warn("[canvas-sync] unknown event type:", eventType);
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useCanvasSync(): void {
  const wsRef         = useRef<WebSocket | null>(null);
  const retryRef      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef    = useRef(true);
  const retryDelayRef = useRef(RECONNECT_BASE_MS);

  useEffect(() => {
    mountedRef.current  = true;
    retryDelayRef.current = RECONNECT_BASE_MS;

    function connect(): void {
      if (!mountedRef.current) return;

      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        retryDelayRef.current = RECONNECT_BASE_MS; // reset backoff on successful connect
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try { msg = JSON.parse(ev.data as string); }
        catch { return; }
        if (msg.type === "event" && msg.event_type) {
          handleEvent(msg.event_type, msg.payload);
        }
      };

      ws.onclose = () => {
        wsRef.current = null;
        if (mountedRef.current) {
          const delay = retryDelayRef.current;
          retryDelayRef.current = Math.min(delay * 2, RECONNECT_MAX_MS);
          retryRef.current = setTimeout(connect, delay);
          // Delay clearing indicators so a quick reconnect doesn't flash the UI.
          setTimeout(() => {
            if (!wsRef.current) {
              useAgentPresence.getState().clearAllAgents();
            }
          }, delay);
        } else {
          // Component unmounted — clear immediately
          useAgentPresence.getState().clearAllAgents();
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    return () => {
      mountedRef.current = false;
      if (retryRef.current) clearTimeout(retryRef.current);
      wsRef.current?.close();
    };
  }, []);
}
