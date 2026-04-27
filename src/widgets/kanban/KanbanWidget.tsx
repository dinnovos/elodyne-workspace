import { useEffect, useRef, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useKanban, NEXT_STATUS, PREV_STATUS } from "./useKanban";
import { COLUMNS, type CardStatus } from "./types";
import "./KanbanWidget.css";

const NARROW_BREAKPOINT = 460;

export function KanbanWidget({ id }: WidgetProps) {
  const {
    board,
    addingColumn, setAddingColumn,
    newTitle, setNewTitle,
    editingId, editTitle, setEditTitle,
    addCard, moveCard, deleteCard, startEdit, confirmEdit,
    handleAddKeyDown, handleEditKeyDown,
  } = useKanban();

  const rootRef    = useRef<HTMLDivElement>(null);
  const [isNarrow, setIsNarrow] = useState(false);
  const [activeTab, setActiveTab] = useState<CardStatus>("todo");

  // Responsive: switch to single-column tab mode below breakpoint
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setIsNarrow(entry.contentRect.width < NARROW_BREAKPOINT);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const totalCards = board.cards.length;
  const doneCards  = board.cards.filter(c => c.status === "done").length;
  const pctDone    = totalCards > 0 ? Math.round((doneCards / totalCards) * 100) : 0;

  useWidgetReport(id, {
    todo_count:  board.cards.filter(c => c.status === "todo").length,
    doing_count: board.cards.filter(c => c.status === "doing").length,
    done_count:  doneCards,
    total_cards: totalCards,
    pct_done:    pctDone,
  });

  const visibleColumns = isNarrow
    ? COLUMNS.filter(c => c.id === activeTab)
    : COLUMNS;

  return (
    <div className={`kanban-root${isNarrow ? " kanban-root--narrow" : ""}`} ref={rootRef}>

      {/* ── Header ────────────────────────────────────────────────────────── */}
      <div className="kanban-header">
        <span className="kanban-header-title">Kanban</span>

        <div className="kanban-header-right">
          {totalCards > 0 && (
            <span className="kanban-global-stat">
              <span className="kanban-global-done">{doneCards}</span>
              <span className="kanban-global-sep">/</span>
              {totalCards}
            </span>
          )}
          <button
            className="kanban-header-add"
            title="Nueva tarea"
            onClick={() => {
              const target = isNarrow ? activeTab : "todo";
              setAddingColumn(target);
            }}
          >
            ＋
          </button>
        </div>
      </div>

      {/* Progress bar — full width under header */}
      {totalCards > 0 && (
        <div className="kanban-progress-track">
          <div className="kanban-progress-fill" style={{ width: `${pctDone}%` }} />
        </div>
      )}

      {/* ── Column tabs (narrow mode) ──────────────────────────────────────── */}
      {isNarrow && (
        <div className="kanban-tabs">
          {COLUMNS.map(col => {
            const count = board.cards.filter(c => c.status === col.id).length;
            return (
              <button
                key={col.id}
                className={`kanban-tab kanban-tab--${col.id}${activeTab === col.id ? " kanban-tab--active" : ""}`}
                onClick={() => setActiveTab(col.id)}
              >
                <span className="kanban-tab-icon">{col.icon}</span>
                <span className="kanban-tab-label">{col.label}</span>
                {count > 0 && <span className="kanban-tab-count">{count}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* ── Board ─────────────────────────────────────────────────────────── */}
      <div className="kanban-board">
        {visibleColumns.map(col => {
          const cards   = board.cards.filter(c => c.status === col.id);
          const colPct  = totalCards > 0 ? (cards.length / totalCards) * 100 : 0;

          return (
            <div key={col.id} className={`kanban-col kanban-col--${col.id}`}>

              {/* Column header */}
              <div className="kanban-col-header">
                <span className="kanban-col-icon">{col.icon}</span>
                <span className="kanban-col-title">{col.label}</span>
                <span className="kanban-col-count">{cards.length}</span>
              </div>

              {/* Column distribution bar */}
              <div className="kanban-col-bar">
                <div className="kanban-col-bar-fill" style={{ width: `${colPct}%` }} />
              </div>

              {/* Cards */}
              <div className="kanban-cards">
                {cards.length === 0 && addingColumn !== col.id && (
                  <div className="kanban-empty">
                    <span className="kanban-empty-icon">{col.emptyIcon}</span>
                    <span className="kanban-empty-text">{col.emptyText}</span>
                  </div>
                )}

                {cards.map(card => (
                  <div key={card.id} className={`kanban-card kanban-card--${card.status}`}>
                    {editingId === card.id ? (
                      <input
                        className="kanban-edit-input"
                        value={editTitle}
                        onChange={e => setEditTitle(e.target.value)}
                        onKeyDown={e => handleEditKeyDown(e, card.id)}
                        onBlur={() => confirmEdit(card.id)}
                        autoFocus
                      />
                    ) : (
                      <>
                        <span
                          className="kanban-card-title"
                          onDoubleClick={() => startEdit(card.id, card.title)}
                          title="Doble clic para editar"
                        >
                          {card.title}
                        </span>

                        <div className="kanban-card-actions">
                          {PREV_STATUS[card.status] && (
                            <button
                              className="kanban-move-btn"
                              title="Mover atrás"
                              onClick={() => moveCard(card.id, PREV_STATUS[card.status]!)}
                            >
                              ‹
                            </button>
                          )}
                          {NEXT_STATUS[card.status] && (
                            <button
                              className="kanban-move-btn kanban-move-btn--fwd"
                              title="Mover adelante"
                              onClick={() => moveCard(card.id, NEXT_STATUS[card.status]!)}
                            >
                              ›
                            </button>
                          )}
                          <button
                            className="kanban-delete-btn"
                            title="Eliminar"
                            onClick={() => deleteCard(card.id)}
                          >
                            ✕
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}

                {/* Add form */}
                {addingColumn === col.id ? (
                  <div className="kanban-add-form">
                    <textarea
                      className="kanban-add-input"
                      placeholder="Título de la tarea…"
                      value={newTitle}
                      rows={2}
                      onChange={e => setNewTitle(e.target.value)}
                      onKeyDown={e => handleAddKeyDown(e, col.id as CardStatus)}
                      autoFocus
                    />
                    <div className="kanban-add-actions">
                      <button className="kanban-add-confirm" onClick={() => addCard(col.id, newTitle)}>
                        Agregar
                      </button>
                      <button className="kanban-add-cancel" onClick={() => { setAddingColumn(null); setNewTitle(""); }}>
                        ✕
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    className="kanban-add-btn"
                    onClick={() => setAddingColumn(col.id)}
                  >
                    <span className="kanban-add-plus">+</span>
                    <span>Tarea</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
