// The History widget's data: the timeline pages, the summary (activity strip and undated
// list), and live updates.
//
// Live: when the server says the memory or the git activity changed, the timeline is read again
// from the top down to as far as the user had loaded (never more than MAX_REFRESH_PAGES pages) and
// replaces what is shown, so an edit or a new date anywhere in what was loaded shows up, and what
// was not there before is marked new for a few seconds. Bursts of events become one read. While
// the widget is open and visible the commits are also refreshed every two minutes (the server
// imports git when its copy is stale and then says so).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchSummary, fetchTimeline, itemId, itemInstant,
  type Summary, type TimelineFilters, type TimelineItem,
} from "./api";

const LIVE_RESOURCES = new Set(["memory", "activity", "people", "reviews", "*"]);
/** A burst of events waits this long for its last one... */
const DEBOUNCE_MS = 1_000;
/** ...but never longer than this from its first. */
const MAX_WAIT_MS = 3_000;
const POLL_MS = 120_000;
const NEW_FOR_MS = 6_000;
const MAX_REFRESH_PAGES = 8;

/** Merges lists of items by id, newest first. For a repeated id the later one wins, except that
 *  commit groups split between two pages join their commits and components. */
export function mergeItems(...lists: TimelineItem[][]): TimelineItem[] {
  const byId = new Map<string, TimelineItem>();
  for (const item of lists.flat()) {
    const id = itemId(item);
    const seen = byId.get(id);
    if (seen && seen.type === "commits" && item.type === "commits") {
      const shas = new Set(seen.commits.map(c => c.sha));
      const commits = [...seen.commits, ...item.commits.filter(c => !shas.has(c.sha))]
        .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
      byId.set(id, {
        ...item,
        commits,
        components: [...new Set([...seen.components, ...item.components])],
        occurred_at: commits[0].occurred_at,
      });
    } else {
      byId.set(id, item);
    }
  }
  return [...byId.values()].sort((a, b) => itemInstant(b) - itemInstant(a) || itemId(a).localeCompare(itemId(b)));
}

export interface HistoryData {
  items: TimelineItem[];
  summary: Summary | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  /** Why the last "load more" failed; no more pages are asked for until `retryMore`. */
  moreError: string | null;
  importing: boolean;
  importError: string | null;
  /** Ids that appeared through a live update, for a few seconds. */
  fresh: Set<string>;
  loadMore: () => void;
  retryMore: () => void;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** `since` is the last visit: the summary then says how much was saved after it. */
export function useHistory(projectId: string | null, filters: TimelineFilters, since: string | null = null): HistoryData {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const sinceRef = useRef(since);
  sinceRef.current = since;
  /** Changes with the project or the filters: answers to older requests are dropped. */
  const generation = useRef(0);
  /** Changes with every refresh: a slower, older refresh never overwrites a newer one. */
  const refreshSeq = useRef(0);
  /** The first page of this project and these filters has arrived. */
  const loadedOnce = useRef(false);
  /** A live event came while the first page was still loading. */
  const dirty = useRef(false);
  const freshTimers = useRef(new Set<number>());
  const filtersKey = JSON.stringify(filters);

  useEffect(() => {
    const timers = freshTimers.current;
    return () => timers.forEach(t => window.clearTimeout(t));
  }, []);

  const markFresh = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setFresh(prev => new Set([...prev, ...ids]));
    const timer = window.setTimeout(() => {
      freshTimers.current.delete(timer);
      setFresh(prev => {
        const next = new Set(prev);
        ids.forEach(id => next.delete(id));
        return next;
      });
    }, NEW_FOR_MS);
    freshTimers.current.add(timer);
  }, []);

  /** Live refresh: the pages the user had loaded, read again, replace what is shown. */
  const refresh = useCallback(async () => {
    if (!projectId) return;
    if (!loadedOnce.current) {
      dirty.current = true;
      return;
    }
    const gen = generation.current;
    const seq = ++refreshSeq.current;
    const stale = () => gen !== generation.current || seq !== refreshSeq.current;
    try {
      const loaded = itemsRef.current;
      const target = loaded.length ? Math.min(...loaded.map(itemInstant)) : -Infinity;
      const summaryRequest = fetchSummary(projectId, sinceRef.current);
      const pages: TimelineItem[][] = [];
      let cursor: string | null = null;
      let first = true;
      let importState = { importing: false, error: null as string | null };
      for (let n = 0; n < MAX_REFRESH_PAGES; n++) {
        const page = await fetchTimeline(projectId, filters, cursor);
        if (stale()) return;
        if (first) {
          importState = { importing: page.importing, error: page.import_error };
          first = false;
        }
        pages.push(page.items);
        cursor = page.next_before;
        if (!cursor) break;
        const oldest = page.items.length ? Math.min(...page.items.map(itemInstant)) : -Infinity;
        if (oldest <= target) break;
      }
      const sum = await summaryRequest;
      if (stale()) return;
      const merged = mergeItems(...pages);
      const before = new Set(itemsRef.current.map(itemId));
      setItems(merged);
      setNextBefore(cursor);
      setSummary(sum);
      setImporting(importState.importing);
      setImportError(importState.error);
      setError(null);
      markFresh(merged.map(itemId).filter(id => !before.has(id)));
    } catch (e) {
      if (!stale()) setError(messageOf(e));
    }
    // filtersKey stands for filters (a new object every render).
  }, [projectId, filtersKey, markFresh]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  /** First load of a project or of new filters. */
  const load = useCallback(async () => {
    if (!projectId) return;
    const gen = generation.current;
    setLoading(true);
    try {
      const [page, sum] = await Promise.all([fetchTimeline(projectId, filters), fetchSummary(projectId, sinceRef.current)]);
      if (gen !== generation.current) return;
      setItems(mergeItems(page.items));
      setNextBefore(page.next_before);
      setSummary(sum);
      setImporting(page.importing);
      setImportError(page.import_error);
      setError(null);
      loadedOnce.current = true;
      if (dirty.current) {
        dirty.current = false;
        void refreshRef.current();
      }
    } catch (e) {
      if (gen === generation.current) setError(messageOf(e));
    } finally {
      if (gen === generation.current) setLoading(false);
    }
    // filtersKey stands for filters (a new object every render).
  }, [projectId, filtersKey]);

  // A new project starts from nothing: not even the last project's summary or errors stay.
  useEffect(() => {
    setSummary(null);
    setError(null);
    setImporting(false);
    setImportError(null);
  }, [projectId]);

  // A new project or new filters start over; whatever was in flight is dropped, and with it any
  // "loading more" that was waiting for an answer that will never be used.
  useEffect(() => {
    generation.current += 1;
    refreshSeq.current += 1;
    loadedOnce.current = false;
    dirty.current = false;
    setItems([]);
    setNextBefore(null);
    setFresh(new Set());
    setLoadingMore(false);
    setMoreError(null);
    void load();
  }, [load]);

  // The last visit moved (everything was marked as seen, or that was undone): the counts follow it.
  useEffect(() => {
    if (loadedOnce.current) void refreshRef.current();
  }, [since]);

  const loadMore = useCallback(() => {
    if (!projectId || !nextBefore || loadingMore || moreError) return;
    const gen = generation.current;
    const seq = refreshSeq.current;
    setLoadingMore(true);
    fetchTimeline(projectId, filters, nextBefore)
      .then(page => {
        // A refresh in between has set its own cursor; this page may no longer fit it.
        if (gen !== generation.current || seq !== refreshSeq.current) return;
        setItems(prev => mergeItems(prev, page.items));
        setNextBefore(page.next_before);
      })
      .catch(e => { if (gen === generation.current) setMoreError(messageOf(e)); })
      .finally(() => { if (gen === generation.current) setLoadingMore(false); });
    // filtersKey stands for filters (a new object every render).
  }, [projectId, filtersKey, nextBefore, loadingMore, moreError]);

  const retryMore = useCallback(() => setMoreError(null), []);

  // Live updates: a burst of saves becomes one read.
  useEffect(() => {
    let timer: number | undefined;
    let firstAt: number | undefined;
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource ?? "*";
      if (!LIVE_RESOURCES.has(resource)) return;
      const now = Date.now();
      firstAt ??= now;
      window.clearTimeout(timer);
      const wait = Math.max(0, Math.min(DEBOUNCE_MS, firstAt + MAX_WAIT_MS - now));
      timer = window.setTimeout(() => {
        firstAt = undefined;
        void refreshRef.current();
      }, wait);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    const poll = window.setInterval(() => {
      if (!document.hidden) void refreshRef.current();
    }, POLL_MS);
    return () => {
      window.removeEventListener("elodyne:data-changed", onChange);
      window.clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, []);

  return {
    items, summary, loading, loadingMore, hasMore: nextBefore !== null, error, moreError,
    importing, importError, fresh, loadMore, retryMore,
  };
}
