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

export const COLUMNS: { id: CardStatus; label: string; icon: string }[] = [
  { id: "todo",  label: "Por hacer", icon: "○" },
  { id: "doing", label: "En curso",   icon: "◑" },
  { id: "done",  label: "Hecho",      icon: "●" },
];
