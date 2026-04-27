export type CardStatus = "todo" | "doing" | "done";

export interface KanbanCard {
  id: string;
  title: string;
  description?: string;
  status: CardStatus;
  createdAt: string;
}

export interface KanbanBoard {
  version: string;
  cards: KanbanCard[];
}

export const COLUMNS: {
  id: CardStatus;
  label: string;
  icon: string;
  emptyIcon: string;
  emptyText: string;
}[] = [
  { id: "todo",  label: "Por hacer", icon: "○", emptyIcon: "📋", emptyText: "Sin tareas pendientes" },
  { id: "doing", label: "En curso",  icon: "◑", emptyIcon: "⚡", emptyText: "Nada en progreso" },
  { id: "done",  label: "Hecho",     icon: "●", emptyIcon: "✓",  emptyText: "Aún sin completar" },
];
