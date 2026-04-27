import { useCallback, useState, type KeyboardEvent } from "react";
import type { KanbanBoard, KanbanCard, CardStatus } from "./types";

export const NEXT_STATUS: Record<CardStatus, CardStatus | null> = {
  todo: "doing", doing: "done", done: null,
};

export const PREV_STATUS: Record<CardStatus, CardStatus | null> = {
  todo: null, doing: "todo", done: "doing",
};

// Kanban persists in localStorage — Tauri's webview retains it between sessions.
const STORAGE_KEY = "elodyne:kanban";
const BOARD_VERSION = "1.0";

function cardId(): string {
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function loadFromStorage(): KanbanBoard {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as KanbanBoard;
  } catch { /* ignore */ }
  return { version: BOARD_VERSION, cards: [] };
}

function saveToStorage(board: KanbanBoard): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(board));
}

export function useKanban() {
  const [board, setBoard] = useState<KanbanBoard>(() => loadFromStorage());
  const [addingColumn, setAddingColumn] = useState<CardStatus | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");

  const save = useCallback((next: KanbanBoard) => {
    setBoard(next);
    saveToStorage(next);
  }, []);

  const addCard = useCallback((status: CardStatus, title: string) => {
    if (!title.trim()) return;
    const card: KanbanCard = {
      id: cardId(),
      title: title.trim(),
      status,
      createdAt: new Date().toISOString(),
    };
    save({ ...board, cards: [...board.cards, card] });
    setAddingColumn(null);
    setNewTitle("");
  }, [board, save]);

  const moveCard = useCallback((id: string, status: CardStatus) => {
    save({
      ...board,
      cards: board.cards.map(c => c.id === id ? { ...c, status } : c),
    });
  }, [board, save]);

  const deleteCard = useCallback((id: string) => {
    save({ ...board, cards: board.cards.filter(c => c.id !== id) });
  }, [board, save]);

  const startEdit = useCallback((id: string, title: string) => {
    setEditingId(id);
    setEditTitle(title);
  }, []);

  const confirmEdit = useCallback((id: string) => {
    if (!editTitle.trim()) return;
    save({
      ...board,
      cards: board.cards.map(c => c.id === id ? { ...c, title: editTitle.trim() } : c),
    });
    setEditingId(null);
    setEditTitle("");
  }, [board, save, editTitle]);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setEditTitle("");
  }, []);

  function handleAddKeyDown(e: KeyboardEvent<HTMLInputElement>, col: CardStatus) {
    if (e.key === "Enter")  addCard(col, newTitle);
    if (e.key === "Escape") { setAddingColumn(null); setNewTitle(""); }
  }

  function handleEditKeyDown(e: KeyboardEvent<HTMLInputElement>, id: string) {
    if (e.key === "Enter")  confirmEdit(id);
    if (e.key === "Escape") cancelEdit();
  }

  return {
    board,
    addingColumn, setAddingColumn,
    newTitle, setNewTitle,
    editingId, editTitle, setEditTitle,
    addCard, moveCard, deleteCard, startEdit, confirmEdit, cancelEdit,
    handleAddKeyDown, handleEditKeyDown,
  };
}
