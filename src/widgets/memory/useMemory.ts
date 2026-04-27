import { useCallback, useState, type KeyboardEvent } from "react";
import { SERVER_URL } from "../../config";
import type { MemoryState, MemoryResponse } from "./types";

export function useMemory(userId: string) {
  const [state, setState] = useState<MemoryState>({
    data: null,
    loading: false,
    error: null,
    editingId: null,
    editValue: "",
  });

  const load = useCallback(async () => {
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      const res = await fetch(`${SERVER_URL}/api/v1/users/${userId}/memory`);
      if (!res.ok) throw new Error(`Server error: ${res.status}`);
      const data = await res.json() as MemoryResponse;
      setState(s => ({ ...s, data, loading: false }));
    } catch (err) {
      setState(s => ({ ...s, loading: false, error: (err as Error).message }));
    }
  }, [userId]);

  const startEdit = useCallback((id: string, currentFact: string) => {
    setState(s => ({ ...s, editingId: id, editValue: currentFact }));
  }, []);

  const cancelEdit = useCallback(() => {
    setState(s => ({ ...s, editingId: null, editValue: "" }));
  }, []);

  const submitCorrection = useCallback(async (factId: string) => {
    const newFact = state.editValue.trim();
    if (!newFact) return;
    try {
      await fetch(`${SERVER_URL}/api/v1/users/${userId}/memory/${factId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ correct_fact: newFact, reason: "User correction" }),
      });
      setState(s => ({ ...s, editingId: null, editValue: "" }));
      // Reload to show updated data
      await load();
    } catch (err) {
      setState(s => ({ ...s, error: (err as Error).message }));
    }
  }, [userId, state.editValue, load]);

  const deleteFact = useCallback(async (factId: string) => {
    try {
      await fetch(`${SERVER_URL}/api/v1/users/${userId}/memory/${factId}`, {
        method: "DELETE",
      });
      await load();
    } catch (err) {
      setState(s => ({ ...s, error: (err as Error).message }));
    }
  }, [userId, load]);

  function setEditValue(v: string) {
    setState(s => ({ ...s, editValue: v }));
  }

  function handleEditKeyDown(e: KeyboardEvent<HTMLTextAreaElement>, factId: string) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submitCorrection(factId); }
    if (e.key === "Escape") cancelEdit();
  }

  return { state, load, startEdit, cancelEdit, submitCorrection, deleteFact, setEditValue, handleEditKeyDown };
}
