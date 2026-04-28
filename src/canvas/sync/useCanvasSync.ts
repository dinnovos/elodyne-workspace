import { useEffect, useRef } from "react";
import { SERVER_URL } from "../../config";
import { useDesktopStore } from "../layout/store";
import { setTheme, getTheme, subscribeTheme, type Theme } from "../../hooks/themeStore";
import { setBackground, getBackground, subscribeBackground } from "../../hooks/useBackground";
import { showToast } from "../../hooks/toastStore";
import type { BackgroundId } from "../renderer/backgrounds";

// Maps MCP tool names to short, user-friendly verbs in Spanish.
const ACTIVITY_LABELS: Record<string, string> = {
  knowledge_save:        "guardó una nota",
  knowledge_update:      "actualizó una nota",
  knowledge_delete:      "archivó una nota",
  knowledge_link:        "creó un vínculo",
  knowledge_unlink:      "eliminó un vínculo",
  kanban_create_project: "creó un proyecto",
  kanban_update_project: "actualizó un proyecto",
  kanban_delete_project: "eliminó un proyecto",
  kanban_create_task:    "creó una tarea",
  kanban_update_task:    "actualizó una tarea",
  kanban_move_task:      "movió una tarea",
  kanban_delete_task:    "eliminó una tarea",
  learning_save:         "guardó un aprendizaje",
  learning_update:       "actualizó un aprendizaje",
  learning_delete:       "eliminó un aprendizaje",
};

const WS_URL = SERVER_URL.replace(/^http/, "ws") + "/api/v1/canvas/ws";
const RECONNECT_DELAY = 2000;
const STATE_DEBOUNCE_MS = 400;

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

  const touchedIds = new Set<string>();

  for (const d of desired) {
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
      // Ensure visible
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
    case "chat.inject":
      window.dispatchEvent(new CustomEvent("elodyne:chat-inject", { detail: payload }));
      break;
    case "data.changed":
      window.dispatchEvent(new CustomEvent("elodyne:data-changed", { detail: payload }));
      break;
    case "agent.activity": {
      window.dispatchEvent(new CustomEvent("elodyne:agent-activity", { detail: payload }));
      const p = payload as { agent_name?: string; action?: string; detail?: string | null } | undefined;
      const verb = p?.action ? (ACTIVITY_LABELS[p.action] ?? p.action) : "actuó";
      const who  = p?.agent_name ?? "Un agente";
      showToast(p?.detail ? `${who} ${verb} — ${p.detail}` : `${who} ${verb}`);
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
  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    function connect(): void {
      if (!mountedRef.current) return;

      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        // Send current canvas state immediately on connect
        ws.send(buildStateMessage());
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try { msg = JSON.parse(ev.data as string); }
        catch { return; }

        if (msg.type === "set_layout" && msg.layout) {
          applyLayout(msg.layout);
          // Ack with updated state
          if (ws.readyState === WebSocket.OPEN) ws.send(buildStateMessage());
        } else if (msg.type === "event" && msg.event_type) {
          handleEvent(msg.event_type, msg.payload);
        }
      };

      ws.onclose = () => {
        wsRef.current = null;
        if (mountedRef.current) {
          retryRef.current = setTimeout(connect, RECONNECT_DELAY);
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

    // Push canvas state to server whenever widgets/viewport change (debounced)
    const unsubStore = useDesktopStore.subscribe(pushStateDebounced);

    // Also push when theme or background change (they live outside Zustand)
    const unsubTheme      = subscribeTheme(pushStateDebounced);
    const unsubBackground = subscribeBackground(pushStateDebounced);

    return () => {
      mountedRef.current = false;
      unsubStore();
      unsubTheme();
      unsubBackground();
      if (retryRef.current) clearTimeout(retryRef.current);
      if (stateTimerRef.current) clearTimeout(stateTimerRef.current);
      wsRef.current?.close();
    };
  }, []);
}
