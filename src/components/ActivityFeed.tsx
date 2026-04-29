import { useEffect } from "react";
import { useAgentPresence } from "../canvas/sync/agentPresenceStore";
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

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ActivityFeed({ onClose }: { onClose: () => void }) {
  const { feed, markFeedRead } = useAgentPresence();

  // Reset unread count as soon as the panel is visible.
  useEffect(() => {
    markFeedRead();
  }, [markFeedRead]);

  return (
    <div className="qb-menu af-panel" role="dialog" aria-label="Actividad del agente">
      <div className="qb-menu-section af-header">
        <span className="qb-menu-label">Actividad del agente</span>
        <button className="af-close" aria-label="Cerrar" onClick={onClose}>✕</button>
      </div>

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
