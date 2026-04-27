import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useKanban, NEXT_STATUS, PREV_STATUS } from "./useKanban";
import { COLUMNS, type CardStatus } from "./types";
import "./KanbanWidget.css";

export function KanbanWidget({ id }: WidgetProps) {
  const {
    board,
    addingColumn, setAddingColumn,
    newTitle, setNewTitle,
    editingId, editTitle, setEditTitle,
    addCard, moveCard, deleteCard, startEdit, confirmEdit,
    handleAddKeyDown, handleEditKeyDown,
  } = useKanban();

  useWidgetReport(id, {
    todo_count:   board.cards.filter(c => c.status === "todo").length,
    doing_count:  board.cards.filter(c => c.status === "doing").length,
    done_count:   board.cards.filter(c => c.status === "done").length,
    total_cards:  board.cards.length,
  });

  return (
    <div className="kanban-root">
      {COLUMNS.map(col => {
        const cards = board.cards.filter(c => c.status === col.id);
        return (
          <div key={col.id} className={`kanban-col kanban-col--${col.id}`}>
            <div className="kanban-col-header">
              <span className="kanban-col-icon">{col.icon}</span>
              <span className="kanban-col-title">{col.label}</span>
              <span className="kanban-col-count">{cards.length}</span>
            </div>

            <div className="kanban-cards">
              {cards.map(card => (
                <div key={card.id} className="kanban-card">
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

              {addingColumn === col.id ? (
                <div className="kanban-add-form">
                  <input
                    className="kanban-add-input"
                    placeholder="Título de la tarea…"
                    value={newTitle}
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
                  + Tarea
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
