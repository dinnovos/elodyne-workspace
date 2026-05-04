import { useEffect, useState } from "react";
import { useVoice } from "../voice/VoiceContext";
import { useTitleBar } from "./useTitleBar";
import { useAgentPresence } from "../canvas/sync/agentPresenceStore";
import type { AgentSlot } from "../canvas/sync/agentPresenceStore";
import { ClaudeStatusBadge } from "./ClaudeStatus";
import "./TitleBar.css";

const SESSION_ID = "titlebar-voice";
const USER_ID    = "desktop-user";

/** Milliseconds after last activity during which the agent is shown as active. */
const ACTIVE_WINDOW_MS  = 8_000;
/** Max indicators rendered inline before collapsing to "+N" pill. */
const MAX_VISIBLE_AGENTS = 3;

// ---------------------------------------------------------------------------
// AgentIndicator — single agent dot/spinner.
// ---------------------------------------------------------------------------

function AgentIndicator({ slot }: { slot: AgentSlot }) {
  const [isActive, setIsActive] = useState(false);

  useEffect(() => {
    if (!slot.lastActivityAt) { setIsActive(false); return; }
    const remaining = ACTIVE_WINDOW_MS - (Date.now() - slot.lastActivityAt);
    if (remaining <= 0) { setIsActive(false); return; }
    setIsActive(true);
    const id = setTimeout(() => setIsActive(false), remaining);
    return () => clearTimeout(id);
  }, [slot.lastActivityAt]);

  const hasProgress = Object.keys(slot.progress).length > 0;
  const showThinking = slot.isThinking;
  const showActive   = isActive || hasProgress;

  if (!showThinking && !showActive) return null;

  // Build label and progress summary for tooltip
  const progressSummary = hasProgress
    ? Object.values(slot.progress)
        .map(p => `${p.label} ${Math.round((p.current / p.total) * 100)}%`)
        .join(", ")
    : null;

  const label = showThinking
    ? (slot.thinkingTask ?? `${slot.agentName} está pensando…`)
    : progressSummary
      ? `${slot.agentName}: ${progressSummary}`
      : `${slot.agentName} activo`;

  const mod = showThinking ? "thinking" : hasProgress ? "progress" : "active";

  return (
    <div
      className={`agent-indicator agent-indicator--${mod}`}
      title={label}
      aria-label={label}
      aria-live="polite"
    >
      <span className="agent-indicator-dot" aria-hidden="true" />
      <span className="agent-indicator-name">{slot.agentName}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AgentIndicatorGroup — renders one indicator per active agent, up to the cap.
// ---------------------------------------------------------------------------

function AgentIndicatorGroup() {
  const agentSlots = useAgentPresence(s => s.agentSlots);
  const slots = Object.values(agentSlots);

  if (slots.length === 0) return null;

  const visible  = slots.slice(0, MAX_VISIBLE_AGENTS);
  const overflow = slots.length - visible.length;

  return (
    <div className="agent-indicator-group" aria-label="Agentes activos">
      {visible.map(slot => (
        <AgentIndicator key={slot.agentId} slot={slot} />
      ))}
      {overflow > 0 && (
        <div
          className="agent-indicator agent-indicator--overflow"
          title={`+${overflow} agentes más activos`}
          aria-label={`${overflow} agentes adicionales activos`}
        >
          <span className="agent-indicator-name">+{overflow}</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// VoiceButton
// ---------------------------------------------------------------------------

function VoiceButton() {
  const voice = useVoice();

  const isActive      = voice.sessionState === "active";
  const isConnecting  = voice.sessionState === "connecting";
  const isError       = voice.sessionState === "error";

  function handleClick() {
    if (isActive || isConnecting) {
      voice.stopSession();
    } else {
      void voice.startSession(SESSION_ID, USER_ID, "manual");
    }
  }

  const title = isConnecting ? "Conectando…"
    : isActive && voice.isSpeaking ? "Agente hablando"
    : isActive && voice.isListening ? "Escuchando…"
    : isActive ? "Sesión activa — click para detener"
    : isError ? `Error: ${voice.error ?? "fallo de conexión"} — click para reintentar`
    : voice.wakeWordPhrase && voice.wakeWordSupported
      ? `Di "${voice.wakeWordPhrase}" o click para activar`
      : "Click para activar voz";

  const mod = isConnecting ? "connecting"
    : isError ? "error"
    : isActive && voice.isSpeaking ? "speaking"
    : isActive ? "listening"
    : "idle";

  if (!voice.serverVoiceEnabled) return null;

  return (
    <button
      className={`app-voice-btn app-voice-btn--${mod}`}
      onClick={handleClick}
      title={title}
      aria-label="Control de voz"
    >
      {isConnecting ? (
        <svg className="app-voice-spinner" viewBox="0 0 20 20" fill="none">
          <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="2.5"
            strokeDasharray="25 25" strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" fill="currentColor" width="13" height="13">
          <path d="M10 12a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v4a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H3a7 7 0 0 0 6 6.93V18h2v-2.07A7 7 0 0 0 17 9h-2z"/>
        </svg>
      )}
      {isActive && <span className="app-voice-dot" />}
    </button>
  );
}

// ---------------------------------------------------------------------------
// TitleBar
// ---------------------------------------------------------------------------

export function TitleBar() {
  const { maximized, minimize, toggleMaximize, close } = useTitleBar();

  return (
    <div className="app-titlebar" data-tauri-drag-region>
      <div className="app-titlebar-brand" data-tauri-drag-region>
        <svg className="app-titlebar-logo" viewBox="0 0 20 20" fill="currentColor">
          <path d="M10 1l2.39 7.26H20l-6.19 4.5 2.36 7.24L10 15.49l-6.17 4.51 2.36-7.24L0 8.26h7.61z"/>
        </svg>
        <span className="app-titlebar-name">Elodyne</span>
      </div>

      <AgentIndicatorGroup />
      <ClaudeStatusBadge />
      <VoiceButton />

      <div className="app-titlebar-controls">
        <button className="app-tb-btn app-tb-min" title="Minimizar" onClick={minimize}>
          <svg viewBox="0 0 10 1" fill="currentColor">
            <rect width="10" height="1"/>
          </svg>
        </button>

        <button
          className="app-tb-btn app-tb-max"
          title={maximized ? "Restaurar" : "Maximizar"}
          onClick={toggleMaximize}
        >
          {maximized
            ? <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                <rect x="2" y="0" width="8" height="8"/>
                <polyline points="0,2 0,10 8,10"/>
              </svg>
            : <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                <rect x="0" y="0" width="10" height="10"/>
              </svg>
          }
        </button>

        <button className="app-tb-btn app-tb-close" title="Cerrar" onClick={close}>
          <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2">
            <line x1="0" y1="0" x2="10" y2="10"/>
            <line x1="10" y1="0" x2="0" y2="10"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
