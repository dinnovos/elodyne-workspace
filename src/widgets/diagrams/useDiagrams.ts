// The diagrams of a project, kept current: the list is read again shortly after a memory change; an answer that
// is late, or for another project, is thrown away.

import { useCallback, useEffect, useRef, useState } from "react";
import type { Entity } from "../history/api";
import { fetchDiagrams } from "./api";
import { useMemoryChange } from "./useMemoryChange";

export interface DiagramsData {
  items: Entity[];
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

export function useDiagrams(projectId: string | null): DiagramsData {
  const [items, setItems] = useState<Entity[]>([]);
  const [truncated, setTruncated] = useState(false);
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
      const list = await fetchDiagrams(projectId);
      if (gen !== generation.current || seq !== sequence.current) return;
      setItems(list.items);
      setTruncated(list.truncated);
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
    setTruncated(false);
    setError(null);
    setLoading(false);
    if (projectId) void load(true);
  }, [projectId, load]);

  const reload = useCallback(() => { void load(false); }, [load]);
  useMemoryChange(reload, projectId !== null);

  return { items, truncated, loading, error };
}
