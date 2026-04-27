import { type KeyboardEvent } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { confirm } from "../../hooks/useConfirm";
import { useSessionsList } from "./useSessionsList";
import { useSessionsActions } from "./useSessionsActions";
import "./SessionsWidget.css";

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1)   return "ahora";
  if (m < 60)  return `hace ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24)  return `hace ${h}h`;
  const d = Math.floor(h / 24);
  if (d < 30)  return `hace ${d}d`;
  return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short" });
}

export function SessionsWidget({ id }: WidgetProps) {
  const {
    sessions, total, loading, error,
    query, setQuery, page, setPage, totalPages,
    rename, deleteSession, refresh, getDisplayName,
  } = useSessionsList();

  useWidgetReport(id, {
    total_sessions: total,
    current_page:   page,
    total_pages:    totalPages,
    search_query:   query,
    is_loading:     loading,
    error:          error ?? null,
  });

  const {
    renaming,
    renameInputRef,
    openSession,
    newSession,
    startRename,
    updateRenameValue,
    commitRename,
    cancelRename,
  } = useSessionsActions();

  function onRenameKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter")  commitRename(rename);
    if (e.key === "Escape") cancelRename();
  }

  return (
    <div className="sessions-root">
      {/* ── Search bar ──────────────────────────────────────────────── */}
      <div className="sessions-search-wrap">
        <svg className="sessions-search-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="6.5" cy="6.5" r="4.5"/>
          <path d="M10.5 10.5l3 3" strokeLinecap="round"/>
        </svg>
        <input
          className="sessions-search"
          type="text"
          placeholder="Buscar sesiones…"
          value={query}
          onChange={e => setQuery(e.target.value)}
          spellCheck={false}
        />
        {query && (
          <button className="sessions-search-clear" onClick={() => setQuery("")} title="Limpiar">
            ✕
          </button>
        )}
      </div>

      {/* ── Session list ────────────────────────────────────────────── */}
      <div className="sessions-list">
        {loading && (
          <div className="sessions-state">
            <span className="sessions-spinner" />
            <span>Cargando sesiones…</span>
          </div>
        )}

        {!loading && error && (
          <div className="sessions-state sessions-state--error">
            <span>No se pudo conectar al servidor</span>
            <button className="sessions-retry" onClick={refresh}>Reintentar</button>
          </div>
        )}

        {!loading && !error && sessions.length === 0 && (
          <div className="sessions-state">
            <span>{query ? "Sin resultados para tu búsqueda" : "No hay sesiones aún"}</span>
          </div>
        )}

        {sessions.map(s => (
          <div
            key={s.session_id}
            className="session-card"
            onClick={() => openSession(s.session_id)}
            title="Abrir sesión"
          >
            <div className="session-card-header">
              {renaming?.sessionId === s.session_id ? (
                <input
                  ref={renameInputRef}
                  className="session-rename-input"
                  value={renaming.value}
                  onChange={e => updateRenameValue(e.target.value)}
                  onKeyDown={onRenameKey}
                  onBlur={() => commitRename(rename)}
                  onClick={e => e.stopPropagation()}
                  autoFocus
                />
              ) : (
                <span className="session-name">{getDisplayName(s)}</span>
              )}

              <div className="session-card-actions" onClick={e => e.stopPropagation()}>
                <button
                  className="session-action-btn"
                  title="Renombrar"
                  onClick={e => startRename(s.session_id, getDisplayName(s), e)}
                >
                  <svg viewBox="0 0 12 12" fill="currentColor">
                    <path d="M8.5 1.5a1.5 1.5 0 012.1 2.1L4 10.2l-2.5.5.5-2.5L8.5 1.5z"/>
                  </svg>
                </button>
                <button
                  className="session-action-btn session-action-btn--danger"
                  title="Eliminar sesión"
                  onClick={() => confirm({
                    title:        "Eliminar sesión",
                    message:      `¿Eliminar "${getDisplayName(s)}"? Esta acción no se puede deshacer.`,
                    confirmLabel: "Eliminar",
                    danger:       true,
                    onConfirm:    () => deleteSession(s.session_id),
                  })}
                >
                  <svg viewBox="0 0 12 12" fill="currentColor">
                    <path d="M2 3h8M5 3V2h2v1M3 3l.6 7h4.8L9 3"/>
                  </svg>
                </button>
              </div>
            </div>

            <p className="session-preview">{s.last_message_preview || "—"}</p>

            <div className="session-meta">
              <span>{s.message_count} mensajes</span>
              <span className="session-meta-dot">·</span>
              <span>{formatRelativeTime(s.last_message_at)}</span>
            </div>
          </div>
        ))}
      </div>

      {/* ── Footer: pagination + new session ────────────────────────── */}
      <div className="sessions-footer">
        <div className="sessions-pagination">
          <button
            className="sessions-page-btn"
            onClick={() => setPage(p => p - 1)}
            disabled={page === 0}
            title="Anterior"
          >
            ‹
          </button>
          <span className="sessions-page-label">
            {total === 0 ? "—" : `${page + 1} / ${totalPages}`}
          </span>
          <button
            className="sessions-page-btn"
            onClick={() => setPage(p => p + 1)}
            disabled={page >= totalPages - 1}
            title="Siguiente"
          >
            ›
          </button>
        </div>

        <button className="sessions-new-btn" onClick={newSession} title="Nueva sesión">
          <svg viewBox="0 0 12 12" fill="currentColor">
            <rect x="5.25" y="1" width="1.5" height="10" rx="0.75"/>
            <rect x="1" y="5.25" width="10" height="1.5" rx="0.75"/>
          </svg>
          Nueva sesión
        </button>
      </div>
    </div>
  );
}
