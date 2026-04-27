export interface MemoryFact {
  id: string;
  domain: string;
  fact: string;
  status: string;
  updated_at: string;
}

export interface MemoryResponse {
  user_id: string;
  domains: Record<string, MemoryFact[]>;
  total: number;
}

export interface MemoryState {
  data: MemoryResponse | null;
  loading: boolean;
  error: string | null;
  /** id of the fact currently being edited */
  editingId: string | null;
  editValue: string;
}
