import { useEffect, useRef, useState, useCallback } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { confirm } from "../../hooks/useConfirm";
import { SERVER_URL } from "../../config";
import "./SessionsTab.css";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface WorkSession {
  id:               string;
  user_id:          string;
  project_id:       string | null;
  agent_name:       string;
  agent_session_id: string | null;
  status:           string; // "in_progress" | "completed" | "timed_out"
  summary:          string | null;
  created_at:       string;
  last_activity_at: string;
  completed_at:     string | null;
}

interface WorkSessionLog {
  id:         string;
  session_id: string;
  tool_name:  string;
  file_path:  string | null;
  command:    string | null;
  count:      number;
  created_at: string;
}

interface Props {
  projectId: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return (
    d.toLocaleDateString("es", { day: "2-digit", month: "short", year: "numeric" }) +
    " " +
    d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
  );
}

function formatTime(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
}

function statusBadge(status: string) {
  if (status === "in_progress") return { label: "En curso",  cls: "st-badge--active"    };
  if (status === "timed_out")   return { label: "Expirada",  cls: "st-badge--timeout"   };
  return                               { label: "Completada", cls: "st-badge--completed" };
}

const SHELL_TOOLS  = new Set(["Bash", "run_shell_command"]);
const FILE_TOOLS   = new Set(["Edit", "Write", "write_file", "edit_file"]);

function toolIconClass(toolName: string): string {
  if (SHELL_TOOLS.has(toolName))    return "bash";
  if (FILE_TOOLS.has(toolName))     return "edit";
  if (toolName.startsWith("mcp__")) return "mcp";
  return "other";
}

function toolIcon(toolName: string): string {
  if (SHELL_TOOLS.has(toolName))           return "▶";
  if (FILE_TOOLS.has(toolName))            return "✎";
  if (toolName.startsWith("mcp__"))        return "⚡";
  return "•";
}

function toolLabel(log: WorkSessionLog): string {
  if (SHELL_TOOLS.has(log.tool_name) && log.command) {
    return log.command.length > 60 ? log.command.slice(0, 60) + "…" : log.command;
  }
  if (FILE_TOOLS.has(log.tool_name) && log.file_path) {
    const parts = log.file_path.replace(/\\/g, "/").split("/");
    const name  = parts.slice(-2).join("/");
    return log.count > 1 ? `${name}  ×${log.count}` : name;
  }
  if (log.tool_name.startsWith("mcp__")) {
    return log.tool_name.replace("mcp__", "");
  }
  return log.tool_name;
}

// ---------------------------------------------------------------------------
// SessionLogs — loads and renders the log timeline for one session
// ---------------------------------------------------------------------------

function SessionLogs({ sessionId }: { sessionId: string }) {
  const [logs,    setLogs]    = useState<WorkSessionLog[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetch(`${SERVER_URL}/api/v1/work-sessions/${sessionId}/logs`, { signal: controller.signal })
      .then(r => r.json())
      .then((data: { logs: WorkSessionLog[] }) => {
        setLogs(data.logs ?? []);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setLogs([]);
        setLoading(false);
      });
    return () => { controller.abort(); };
  }, [sessionId]);

  if (loading) {
    return <div className="st-logs-loading"><span className="st-spinner-sm" /></div>;
  }

  if (!logs || logs.length === 0) {
    return <div className="st-logs-empty">Sin acciones registradas en esta sesión</div>;
  }

  return (
    <div className="st-logs">
      {logs.map(log => (
        <div key={log.id} className="st-log-entry">
          <span className="st-log-time">{formatTime(log.created_at)}</span>
          <span className={`st-log-icon st-log-icon--${toolIconClass(log.tool_name)}`}>
            {toolIcon(log.tool_name)}
          </span>
          <span className="st-log-label">{toolLabel(log)}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SessionsTab
// ---------------------------------------------------------------------------

export function SessionsTab({ projectId }: Props) {
  const [sessions,  setSessions]  = useState<WorkSession[]>([]);
  const [loading,   setLoading]   = useState(true);
  const [error,     setError]     = useState<string | null>(null);
  const [expanded,  setExpanded]  = useState<string | null>(null);
  const [deleting,  setDeleting]  = useState<Set<string>>(new Set());
  const genRef = useRef(0);

  const load = useCallback(async () => {
    const gen = ++genRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${SERVER_URL}/api/v1/work-sessions?project_id=${encodeURIComponent(projectId)}&limit=50`
      );
      if (gen !== genRef.current) return;
      if (!res.ok) {
        setError(`Error ${res.status}: no se pudo cargar el historial`);
        return;
      }
      const data = await res.json() as { sessions: WorkSession[] };
      if (gen !== genRef.current) return;
      setSessions(data.sessions ?? []);
    } catch {
      if (gen !== genRef.current) return;
      setError("No se pudo conectar con el servidor");
    } finally {
      if (gen === genRef.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setExpanded(null);
    void load();
  }, [load]);

  async function handleDelete(id: string) {
    confirm({
      title:        "Eliminar sesión",
      message:      "¿Eliminar este registro? Esta acción no se puede deshacer.",
      confirmLabel: "Eliminar",
      danger:       true,
      onConfirm:    async () => {
        setDeleting(prev => new Set(prev).add(id));
        try {
          await fetch(`${SERVER_URL}/api/v1/work-sessions/${id}`, { method: "DELETE" });
          setSessions(prev => prev.filter(s => s.id !== id));
          if (expanded === id) setExpanded(null);
        } finally {
          setDeleting(prev => { const next = new Set(prev); next.delete(id); return next; });
        }
      },
    });
  }

  // ── Render states ──────────────────────────────────────────────────────────

  if (loading) {
    return <div className="st-root"><div className="st-loading"><span className="st-spinner" /></div></div>;
  }

  if (error) {
    return (
      <div className="st-root">
        <div className="st-empty">
          <span className="st-empty-icon">⚠</span>
          <span>{error}</span>
          <button className="st-retry-btn" onClick={() => void load()}>Reintentar</button>
        </div>
      </div>
    );
  }

  if (sessions.length === 0) {
    return (
      <div className="st-root">
        <div className="st-empty">
          <span className="st-empty-icon">◎</span>
          <span>Sin sesiones registradas</span>
          <span style={{ fontSize: 11, opacity: 0.6 }}>
            Los agentes registran sesiones automáticamente al conectarse via hooks
          </span>
        </div>
      </div>
    );
  }

  // ── Session list ───────────────────────────────────────────────────────────

  return (
    <div className="st-root">
      <div className="st-list">
        {sessions.map(session => {
          const isExpanded = expanded === session.id;
          const isDeleting = deleting.has(session.id);
          const badge      = statusBadge(session.status);

          return (
            <div key={session.id} className="st-item">
              <div className="st-line"><div className="st-dot" /></div>

              <div className="st-body">
                {/* Header row */}
                <div className="st-meta">
                  <span className="st-agent">{session.agent_name}</span>
                  <span className={`st-badge ${badge.cls}`}>{badge.label}</span>
                  <span className="st-date">{formatDate(session.created_at)}</span>
                  {session.completed_at && (
                    <span className="st-date-end">→ {formatTime(session.completed_at)}</span>
                  )}
                </div>

                {/* Card */}
                <div
                  className={`st-card${isExpanded ? " st-card--expanded" : ""}`}
                  onClick={() => setExpanded(isExpanded ? null : session.id)}
                >
                  {!isExpanded && (
                    <div className="st-card-preview">
                      {session.summary
                        ? session.summary.split("\n")[0]
                        : <span className="st-no-summary">Sin resumen — sesión {session.status === "in_progress" ? "activa" : "sin resumen"}</span>
                      }
                    </div>
                  )}

                  {isExpanded && (
                    <>
                      {/* Summary */}
                      {session.summary ? (
                        <div className="st-card-full">
                          <div className="st-section-label">Resumen</div>
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {session.summary}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <div className="st-no-summary-expanded">
                          Sin resumen — el agente no llamó a <code>session_save</code>
                        </div>
                      )}

                      {/* Tool call log */}
                      <div className="st-section-label">Acciones</div>
                      <SessionLogs sessionId={session.id} />

                      {/* Actions */}
                      <div className="st-card-actions" onClick={e => e.stopPropagation()}>
                        <button
                          className="st-btn-del"
                          disabled={isDeleting}
                          onClick={() => void handleDelete(session.id)}
                        >
                          {isDeleting ? "Eliminando…" : "Eliminar"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
