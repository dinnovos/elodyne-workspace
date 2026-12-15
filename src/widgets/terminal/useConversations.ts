// The conversations of a project, kept current. Claude Code writes them outside Elodyne, so there
// is no event to wait for: the list is read again when the widget comes back into view and every
// POLL_MS while it is visible (the server only re-reads the files that changed). An answer that
// arrives after a newer one, or for another project, is thrown away.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchConversations, type Conversation } from "./conversationsApi";

const POLL_MS = 30_000;

export interface ConversationsData {
  items: Conversation[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export function useConversations(projectId: string | null): ConversationsData {
  const [items, setItems] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const sequence = useRef(0);

  const load = useCallback(async (initial: boolean) => {
    if (!projectId) return;
    const gen = generation.current;
    const seq = ++sequence.current;
    if (initial) setLoading(true);
    try {
      const list = await fetchConversations(projectId);
      if (gen !== generation.current || seq !== sequence.current) return;
      setItems(list.items);
      setError(null);
    } catch (e) {
      if (gen !== generation.current || seq !== sequence.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (gen === generation.current && seq === sequence.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    generation.current += 1;
    setItems([]);
    setError(null);
    setLoading(false);
    if (!projectId) return;
    void load(true);

    const refresh = () => { if (document.visibilityState === "visible") void load(false); };
    const timer = window.setInterval(refresh, POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [projectId, load]);

  const reload = useCallback(() => { void load(true); }, [load]);

  return { items, loading, error, reload };
}
