import { useEffect, useState } from "react";
import { useTitleBar } from "./useTitleBar";
import { useAgentPresence } from "../canvas/sync/agentPresenceStore";
import type { AgentSlot } from "../canvas/sync/agentPresenceStore";
import { ClaudeStatusBadge } from "./ClaudeStatus";
import { ReviewBadge } from "../widgets/review/ReviewBadge";
import { TitleBarMenu } from "./TitleBarMenu";
import { useAppVersion } from "../hooks/useAppVersion";
import "./TitleBar.css";

/** Milliseconds after last activity during which the agent is shown as active. */
const ACTIVE_WINDOW_MS  = 8_000;
/** Max indicators rendered inline before collapsing to "+N" pill. */
const MAX_VISIBLE_AGENTS = 3;

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// ---------------------------------------------------------------------------
// AgentIndicator — a dot while the agent acted in the last few seconds.
// ---------------------------------------------------------------------------

function AgentIndicator({ slot }: { slot: AgentSlot }) {
  const [isActive, setIsActive] = useState(false);

  useEffect(() => {
    const remaining = ACTIVE_WINDOW_MS - (Date.now() - slot.lastActivityAt);
    if (remaining <= 0) { setIsActive(false); return; }
    setIsActive(true);
    const id = setTimeout(() => setIsActive(false), remaining);
    return () => clearTimeout(id);
  }, [slot.lastActivityAt]);

  if (!isActive) return null;

  const label = `${slot.agentName} activo`;

  return (
    <div
      className="agent-indicator agent-indicator--active"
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
// TitleBar
// ---------------------------------------------------------------------------

export function TitleBar() {
  const { maximized, minimize, toggleMaximize, close } = useTitleBar();
  const version = useAppVersion();

  return (
    <div className="app-titlebar" data-tauri-drag-region>
      <div className="app-titlebar-brand" data-tauri-drag-region>
        <svg className="app-titlebar-logo" viewBox="0 0 20 20" fill="currentColor">
          <path d="M10 1l2.39 7.26H20l-6.19 4.5 2.36 7.24L10 15.49l-6.17 4.51 2.36-7.24L0 8.26h7.61z"/>
        </svg>
        <span className="app-titlebar-name">Elodyne</span>
        {version && <span className="app-titlebar-version" title={`Versión ${version}`}>v{version}</span>}
        {/* Looking for an update only means something in the desktop app. */}
        {IS_TAURI && <TitleBarMenu version={version} />}
      </div>

      <AgentIndicatorGroup />
      <ReviewBadge />
      <ClaudeStatusBadge />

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
