// The sources of a project, kept current. What Claude saves (or what is analysed) arrives as a memory change,
// so the list is read again shortly after one; an answer that is late, or for another project, is thrown away.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSources, type SourceItem } from "./api";

const REFRESH_MS = 800;

export interface SourcesData {
  items: SourceItem[];
  /** Null until the server has said it. */
  maxBytes: number | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export function useSources(projectId: string | null): SourcesData {
  const [items, setItems] = useState<SourceItem[]>([]);
  const [maxBytes, setMaxBytes] = useState<number | null>(null);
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
      const list = await fetchSources(projectId);
      if (gen !== generation.current || seq !== sequence.current) return;
      setItems(list.sources);
      setMaxBytes(list.max_bytes);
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
    setMaxBytes(null);
    setError(null);
    setLoading(false);
    if (!projectId) return;
    void load(true);

    let timer: number | undefined;
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (resource !== "memory" && resource !== "*") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(false), REFRESH_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [projectId, load]);

  const reload = useCallback(() => { void load(false); }, [load]);
  return { items, maxBytes, loading, error, reload };
}
