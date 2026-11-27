// The History widget's data: the timeline pages, the summary (activity strip and undated
// list), and live updates. When the server says the memory or the git activity changed, the
// newest page and the summary are read again; what was not there before is marked new for a
// few seconds. While the widget is open the commits are refreshed every two minutes (the
// server imports git when its copy is stale and then says so).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchSummary, fetchTimeline, itemId, itemTime,
  type Summary, type TimelineFilters, type TimelineItem,
} from "./api";

const LIVE_RESOURCES = new Set(["memory", "activity", "people", "reviews", "*"]);
const DEBOUNCE_MS = 300;
const POLL_MS = 120_000;
const NEW_FOR_MS = 6_000;

/** Merges two lists of items: commit groups with the same id join their commits. */
function merge(base: TimelineItem[], extra: TimelineItem[]): TimelineItem[] {
  const byId = new Map<string, TimelineItem>();
  for (const item of [...base, ...extra]) {
    const id = itemId(item);
    const seen = byId.get(id);
    if (seen && seen.type === "commits" && item.type === "commits") {
      const shas = new Set(seen.commits.map(c => c.sha));
      const commits = [...seen.commits, ...item.commits.filter(c => !shas.has(c.sha))]
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
      byId.set(id, { ...seen, commits, occurred_at: commits[0].occurred_at });
    } else {
      byId.set(id, item);
    }
  }
  return [...byId.values()].sort((a, b) => Date.parse(itemTime(b)) - Date.parse(itemTime(a)));
}

export interface HistoryData {
  items: TimelineItem[];
  summary: Summary | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  importing: boolean;
  importError: string | null;
  /** Ids that appeared through a live update, for a few seconds. */
  fresh: Set<string>;
  loadMore: () => void;
  reload: () => void;
}

export function useHistory(projectId: string | null, filters: TimelineFilters): HistoryData {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Ignores answers to requests made for an older project or older filters.
  const generation = useRef(0);
  const filtersKey = JSON.stringify(filters);

  const markFresh = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setFresh(prev => new Set([...prev, ...ids]));
    window.setTimeout(() => {
      setFresh(prev => {
        const next = new Set(prev);
        ids.forEach(id => next.delete(id));
        return next;
      });
    }, NEW_FOR_MS);
  }, []);

  /** First load (replace) or live refresh (merge the newest page into what is shown). */
  const load = useCallback(async (mode: "replace" | "refresh") => {
    if (!projectId) return;
    const gen = generation.current;
    if (mode === "replace") setLoading(true);
    try {
      const [page, sum] = await Promise.all([
        fetchTimeline(projectId, filters),
        fetchSummary(projectId),
      ]);
      if (gen !== generation.current) return;
      setSummary(sum);
      setImporting(page.importing);
      setImportError(page.import_error);
      setError(null);
      if (mode === "replace") {
        setItems(page.items);
        setNextBefore(page.next_before);
      } else {
        const before = new Set(itemsRef.current.map(itemId));
        // The newest page replaces the same stretch of time (so deletions show); older pages stay.
        const oldest = page.items.length ? Date.parse(itemTime(page.items[page.items.length - 1])) : Infinity;
        const older = page.next_before === null
          ? []
          : itemsRef.current.filter(i => Date.parse(itemTime(i)) < oldest);
        setItems(merge(page.items, older));
        if (page.next_before === null) setNextBefore(null);
        markFresh(page.items.map(itemId).filter(id => !before.has(id)));
      }
    } catch (e) {
      if (gen === generation.current) setError(String(e instanceof Error ? e.message : e));
    } finally {
      if (gen === generation.current && mode === "replace") setLoading(false);
    }
    // filtersKey stands for filters (a new object every render).
  }, [projectId, filtersKey, markFresh]);

  // A new project or new filters start over.
  useEffect(() => {
    generation.current += 1;
    setItems([]);
    setNextBefore(null);
    setFresh(new Set());
    void load("replace");
  }, [load]);

  const loadMore = useCallback(() => {
    if (!projectId || !nextBefore || loadingMore) return;
    const gen = generation.current;
    setLoadingMore(true);
    fetchTimeline(projectId, filters, nextBefore)
      .then(page => {
        if (gen !== generation.current) return;
        setItems(prev => merge(prev, page.items));
        setNextBefore(page.next_before);
      })
      .catch(e => { if (gen === generation.current) setError(String(e instanceof Error ? e.message : e)); })
      .finally(() => { if (gen === generation.current) setLoadingMore(false); });
  }, [projectId, filtersKey, nextBefore, loadingMore]);

  // Live updates: debounce a burst of saves into one read.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let timer: number | undefined;
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource ?? "*";
      if (!LIVE_RESOURCES.has(resource)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void loadRef.current("refresh"), DEBOUNCE_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    const poll = window.setInterval(() => void loadRef.current("refresh"), POLL_MS);
    return () => {
      window.removeEventListener("elodyne:data-changed", onChange);
      window.clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, []);

  const reload = useCallback(() => void load("refresh"), [load]);

  return {
    items, summary, loading, loadingMore, hasMore: nextBefore !== null, error,
    importing, importError, fresh, loadMore, reload,
  };
}
