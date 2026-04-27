import { useEffect } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useMemory } from "./useMemory";
import { domainIcon } from "./utils";
import "./MemoryWidget.css";

export function MemoryWidget({ id, config }: WidgetProps) {
  const userId = (config.userId as string | undefined) ?? "default";
  const {
    state, load, startEdit, cancelEdit, submitCorrection, deleteFact,
    setEditValue, handleEditKeyDown,
  } = useMemory(userId);

  useEffect(() => { load(); }, [load]);

  const { data, loading, error } = state;
  const domains = data ? Object.entries(data.domains) : [];

  useWidgetReport(id, {
    user_id:     userId,
    total_facts: data?.total ?? 0,
    domains:     data ? Object.keys(data.domains) : [],
    is_loading:  loading,
    error:       error ?? null,
  });

  return (
    <div className="memory-root">
      {/* ── Header ─────────────────────────────────────────────── */}
      <div className="memory-header">
        <span className="memory-title">Lo que sé de ti</span>
        <div className="memory-header-right">
          {data && (
            <span className="memory-count">{data.total} hechos</span>
          )}
          <button
            className="memory-refresh-btn"
            onClick={() => void load()}
            disabled={loading}
            title="Actualizar"
          >
            {loading ? <span className="memory-spinner" /> : "↺"}
          </button>
        </div>
      </div>

      {/* ── Error ──────────────────────────────────────────────── */}
      {error && <div className="memory-error">{error}</div>}

      {/* ── Empty state ────────────────────────────────────────── */}
      {!loading && !error && domains.length === 0 && (
        <div className="memory-empty">
          <span className="memory-empty-icon">◌</span>
          <span>Aún no tengo información sobre ti.</span>
          <span className="memory-empty-sub">
            Cuéntame sobre ti y lo recordaré aquí.
          </span>
        </div>
      )}

      {/* ── Domain groups ──────────────────────────────────────── */}
      <div className="memory-scroll">
        {domains.map(([domain, facts]) => (
          <div key={domain} className="memory-domain">
            <div className="memory-domain-header">
              <span className="memory-domain-icon">{domainIcon(domain)}</span>
              <span className="memory-domain-name">{domain}</span>
              <span className="memory-domain-count">{facts.length}</span>
            </div>

            <div className="memory-facts">
              {facts.map(fact => (
                <div key={fact.id} className="memory-fact">
                  {state.editingId === fact.id ? (
                    <div className="memory-fact-edit">
                      <textarea
                        className="memory-edit-textarea"
                        value={state.editValue}
                        onChange={e => setEditValue(e.target.value)}
                        onKeyDown={e => handleEditKeyDown(e, fact.id)}
                        autoFocus
                        rows={2}
                      />
                      <div className="memory-edit-actions">
                        <button className="memory-btn memory-btn--confirm" onClick={() => void submitCorrection(fact.id)}>
                          Guardar
                        </button>
                        <button className="memory-btn memory-btn--cancel" onClick={cancelEdit}>
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <span className="memory-fact-text">{fact.fact}</span>
                      <div className="memory-fact-actions">
                        <button
                          className="memory-action-btn"
                          title="Corregir"
                          onClick={() => startEdit(fact.id, fact.fact)}
                        >
                          ✎
                        </button>
                        <button
                          className="memory-action-btn memory-action-btn--danger"
                          title="Eliminar"
                          onClick={() => void deleteFact(fact.id)}
                        >
                          ✕
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
