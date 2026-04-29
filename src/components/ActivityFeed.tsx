import { useEffect } from "react";
import { useAgentPresence } from "../canvas/sync/agentPresenceStore";
import type { AgentSlot, AgentProgress } from "../canvas/sync/agentPresenceStore";
import { ACTIVITY_LABELS, activityIcon } from "../canvas/sync/activityLabels";
import "./ActivityFeed.css";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1_000));
  if (diffSec < 5)    return "ahora";
  if (diffSec < 60)   return `hace ${diffSec}s`;
  if (diffSec < 3600) return `hace ${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `hace ${Math.floor(diffSec / 3600)}h`;
  return new Date(ts).toLocaleDateString("es", { day: "numeric", month: "short" });
}

function progressPct(p: AgentProgress): number {
  return Math.round((p.current / p.total) * 100);
}

// ---------------------------------------------------------------------------
// LiveProgressSection — active operations across all agents
// ---------------------------------------------------------------------------

function LiveProgressSection({ slots }: { slots: Record<string, AgentSlot> }) {
  const liveOps: Array<{ agentId: string; agentName: string; progress: AgentProgress }> = [];

  for (const slot of Object.values(slots)) {
    for (const prog of Object.values(slot.progress)) {
      liveOps.push({ agentId: slot.agentId, agentName: slot.agentName, progress: prog });
    }
  }

  if (liveOps.length === 0) return null;

  return (
    <div className="af-live-section">
      {liveOps.map(({ agentId, agentName, progress }) => {
        const pct = progressPct(progress);
        return (
          <div key={`${agentId}-${progress.operationId}`} className="af-progress-entry">
            <div className="af-progress-header">
              <span className="af-progress-icon" aria-hidden="true">▣</span>
              <span className="af-agent">{agentName}</span>
              <span className="af-progress-label">{progress.label}</span>
              <span className="af-progress-pct">{pct}%</span>
            </div>
            <div className="af-progress-track" role="progressbar"
              aria-valuenow={progress.current}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-label={`${progress.label}: ${pct}%`}
            >
              <div
                className="af-progress-fill"
                style={{ "--pct": `${pct}%` } as React.CSSProperties}
              />
            </div>
            <div className="af-progress-counts">
              {progress.current} / {progress.total}
            </div>
          </div>
        );
      })}
      <div className="af-live-divider" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ActivityFeed({ onClose }: { onClose: () => void }) {
  const feed        = useAgentPresence(s => s.feed);
  const agentSlots  = useAgentPresence(s => s.agentSlots);
  const markFeedRead = useAgentPresence(s => s.markFeedRead);

  useEffect(() => {
    markFeedRead();
  }, [markFeedRead]);

  return (
    <div className="qb-menu af-panel" role="dialog" aria-label="Actividad del agente">
      <div className="qb-menu-section af-header">
        <span className="qb-menu-label">Actividad del agente</span>
        <button className="af-close" aria-label="Cerrar" onClick={onClose}>✕</button>
      </div>

      <LiveProgressSection slots={agentSlots} />

      {feed.length === 0 ? (
        <div className="af-empty">Sin actividad reciente</div>
      ) : (
        <ul className="af-list" role="list">
          {feed.map(entry => (
            <li key={entry.id} className="af-entry">
              <span className="af-icon" aria-hidden="true">
                {activityIcon(entry.action)}
              </span>
              <div className="af-body">
                <span className="af-agent">{entry.agentName}</span>
                <span className="af-verb">
                  {ACTIVITY_LABELS[entry.action] ?? entry.action}
                </span>
                {entry.detail && (
                  <span className="af-detail" title={entry.detail}>
                    {entry.detail}
                  </span>
                )}
              </div>
              <span className="af-time" title={new Date(entry.timestamp).toLocaleTimeString("es")}>
                {formatRelativeTime(entry.timestamp)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
