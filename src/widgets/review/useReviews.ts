// The review widget's data: the project's open items and its components, kept current. When the
// server says the memory or the inbox changed (Claude saved something with a doubt, someone
// resolved an item) the list is read again once the changes pause; an answer that arrives after a
// newer one is thrown away.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchReviews, type ComponentRef, type ReviewItem } from "./api";

const LIVE_RESOURCES = new Set(["reviews", "memory", "*"]);
const DEBOUNCE_MS = 800;

export interface ReviewsData {
  items: ReviewItem[];
  components: ComponentRef[];
  loading: boolean;
  error: string | null;
  reload: () => void;
  /** Takes an item off the list once the server has resolved it. */
  remove: (id: string) => void;
}

export function useReviews(projectId: string | null): ReviewsData {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [components, setComponents] = useState<ComponentRef[]>([]);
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
      const list = await fetchReviews(projectId);
      if (gen !== generation.current || seq !== sequence.current) return;
      setItems(list.items);
      setComponents(list.components);
      setError(null);
    } catch (e) {
      if (gen === generation.current && seq === sequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (gen === generation.current && initial) setLoading(false);
    }
  }, [projectId]);

  // A new project starts from nothing.
  useEffect(() => {
    generation.current += 1;
    sequence.current += 1;
    setItems([]);
    setComponents([]);
    setError(null);
    void load(true);
  }, [load]);

  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let timer: number | undefined;
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource ?? "*";
      if (!LIVE_RESOURCES.has(resource)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void loadRef.current(false), DEBOUNCE_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      window.removeEventListener("elodyne:data-changed", onChange);
      window.clearTimeout(timer);
    };
  }, []);

  const reload = useCallback(() => void load(false), [load]);
  const remove = useCallback((id: string) => setItems(prev => prev.filter(i => i.id !== id)), []);

  return { items, components, loading, error, reload, remove };
}
