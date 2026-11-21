import { useEffect, useRef } from "react";
import { SERVER_URL } from "../../config";
import { useDesktopStore } from "../layout/store";
import { setTheme, getTheme, subscribeTheme, type Theme } from "../../hooks/themeStore";
import { setBackground, getBackground, subscribeBackground } from "../../hooks/useBackground";
import { showToast } from "../../hooks/toastStore";
import { ACTIVITY_LABELS } from "./activityLabels";
import { useAgentPresence } from "./agentPresenceStore";
import type { BackgroundId } from "../renderer/backgrounds";

const WS_URL = SERVER_URL.replace(/^http/, "ws") + "/api/v1/canvas/ws";
const RECONNECT_BASE_MS  = 2_000;
const RECONNECT_MAX_MS   = 30_000;
const STATE_DEBOUNCE_MS  = 400;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DesiredWidget {
  id?: string;
  type: string;
  pos?: [number, number];
  size?: [number, number];
  minimized?: boolean;
  maximized?: boolean;
  config?: Record<string, unknown>;
}

interface DesiredLayout {
  theme?: string;
  background?: string;
  widgets?: DesiredWidget[];
}

interface ServerMessage {
  type: "set_layout" | "event";
  layout?: DesiredLayout;
  event_type?: string;
  payload?: unknown;
}

// ---------------------------------------------------------------------------
// Layout diff logic
// ---------------------------------------------------------------------------

function applyLayout(layout: DesiredLayout): void {
  const store = useDesktopStore.getState();

  if (layout.theme) setTheme(layout.theme as Theme);
  if (layout.background) setBackground(layout.background as BackgroundId);

  if (!layout.widgets) return;

  const desired = layout.widgets;
  const current = store.widgets;

  // Types used as background in the active canvas must not be created as floating widgets
  const activeCanvas    = store.canvases.find(c => c.id === store.activeCanvasId);
  const backgroundType  = activeCanvas?.backgroundWidget?.type;

  const touchedIds = new Set<string>();

  for (const d of desired) {
    // Skip types that are already the canvas background — don't create a floating duplicate
    if (!d.id && d.type === backgroundType) continue;

    // Match by explicit id first, then by type (singleton pattern)
    const existing = d.id
      ? current.find(w => w.id === d.id)
      : current.find(w => w.type === d.type);

    if (existing) {
      touchedIds.add(existing.id);
      if (d.pos) store.updatePosition(existing.id, d.pos);
      if (d.size) store.updateSize(existing.id, d.size);
      if (d.minimized !== undefined) store.setMinimized(existing.id, d.minimized);
      if (d.maximized !== undefined) store.setMaximized(existing.id, d.maximized);
      if (d.config) store.updateConfig(existing.id, d.config);
      // Ensure visible when not explicitly minimized
      if (existing.minimized && d.minimized === undefined) store.setMinimized(existing.id, false);
    } else {
      // Auto-position: cascade based on current count
      const count = current.length + touchedIds.size;
      const autoPos: [number, number] = d.pos ?? [80 + (count % 5) * 60, 80 + (count % 5) * 60];
      const id = store.addWidget(d.type, autoPos, d.size, d.config ?? {});
      touchedIds.add(id);
      if (d.minimized) store.setMinimized(id, true);
      if (d.maximized) store.setMaximized(id, true);
    }
  }

  // Close anything not in the desired list
  for (const w of current) {
    if (!touchedIds.has(w.id)) {
      store.removeWidget(w.id);
    }
  }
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

    case "agent.thinking": {
      window.dispatchEvent(new CustomEvent("elodyne:agent-thinking", { detail: payload }));
      const p = payload as {
        agent_name?: string; agent_id?: string; thinking?: boolean; task?: string;
        project_id?: string; task_id?: string;
      } | undefined;
      const isThinking = p?.thinking !== false;
      const name = p?.agent_name ?? "Agente";
      const id   = (p?.agent_id?.trim() || name).slice(0, 128);
      useAgentPresence.getState().setThinkingForAgent(
        id, name, isThinking, p?.task, p?.project_id, p?.task_id,
      );
      break;
    }

    case "agent.progress": {
      window.dispatchEvent(new CustomEvent("elodyne:agent-progress", { detail: payload }));
      const p = payload as {
        agent_name?:   string;
        agent_id?:     string;
        operation_id?: string;
        label?:        string;
        current?:      number;
        total?:        number;
        project_id?:   string;
        task_id?:      string;
      } | undefined;

      const name    = p?.agent_name ?? "Agente";
      const id      = (p?.agent_id?.trim() || name).slice(0, 128);
      const opId    = (p?.operation_id?.trim() || "default").slice(0, 64);
      const label   = p?.label ?? "Procesando…";
      const current = p?.current;
      const total   = p?.total;

      // Validate numeric fields before updating store
      if (
        typeof current !== "number" || !Number.isInteger(current) || current < 0 ||
        typeof total   !== "number" || !Number.isInteger(total)   || total   < 1
      ) {
        console.warn("[canvas-sync] agent.progress: invalid current/total", p);
        break;
      }

      useAgentPresence.getState().recordProgress(
        id, name, opId, label, current, total, p?.project_id, p?.task_id,
      );
      break;
    }

    case "project.open": {
      // An agent asked to show a project's desktop (MCP canvas_open_project).
      const p = payload as { project_id?: unknown; name?: unknown } | null;
      if (typeof p?.project_id === "string" && typeof p.name === "string") {
        useDesktopStore.getState().openProjectDesktop(p.project_id, p.name);
      }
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
// Canvas state push (frontend → server)
// ---------------------------------------------------------------------------

function buildStateMessage(): string {
  const store = useDesktopStore.getState();
  const canvas = {
    ...store.canvasSnapshot(),
    theme:      getTheme(),
    background: getBackground(),
  };
  return JSON.stringify({ type: "state", canvas });
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useCanvasSync(): void {
  const wsRef         = useRef<WebSocket | null>(null);
  const retryRef      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
        ws.send(buildStateMessage());
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try { msg = JSON.parse(ev.data as string); }
        catch { return; }

        if (msg.type === "set_layout" && msg.layout) {
          applyLayout(msg.layout);
          if (ws.readyState === WebSocket.OPEN) ws.send(buildStateMessage());
        } else if (msg.type === "event" && msg.event_type) {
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

    function pushStateDebounced(): void {
      if (stateTimerRef.current) clearTimeout(stateTimerRef.current);
      stateTimerRef.current = setTimeout(() => {
        const ws = wsRef.current;
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(buildStateMessage());
        }
      }, STATE_DEBOUNCE_MS);
    }

    const unsubStore      = useDesktopStore.subscribe(pushStateDebounced);
    const unsubTheme      = subscribeTheme(pushStateDebounced);
    const unsubBackground = subscribeBackground(pushStateDebounced);

    return () => {
      mountedRef.current = false;
      unsubStore();
      unsubTheme();
      unsubBackground();
      if (retryRef.current)      clearTimeout(retryRef.current);
      if (stateTimerRef.current) clearTimeout(stateTimerRef.current);
      wsRef.current?.close();
    };
  }, []);
}
