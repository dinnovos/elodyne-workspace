// A guided tour of the graph: it visits the nodes one after another, the camera flying to each and
// the panel showing it. It plays by itself, can be paused, stepped by hand and stopped; with reduced
// motion it starts paused, because nothing should move on its own for someone who asked for less.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** How long each stop lasts while it plays. */
export const TOUR_STEP_MS = 3500;

interface Tour {
  order: readonly string[];
  at: number;
  playing: boolean;
}

interface Options {
  /** Goes to a node of the tour. */
  onVisit: (id: string) => void;
  /** The tour reached its last node. */
  onEnd: () => void;
  reducedMotion: boolean;
}

export function useGraphTour({ onVisit, onEnd, reducedMotion }: Options) {
  const [tour, setTour] = useState<Tour | null>(null);
  const tourRef = useRef<Tour | null>(null);
  const callbacks = useRef({ onVisit, onEnd });
  useLayoutEffect(() => { tourRef.current = tour; callbacks.current = { onVisit, onEnd }; });

  const start = useCallback((order: readonly string[]) => {
    if (order.length < 2) return;
    const next = { order, at: 0, playing: !reducedMotion };
    tourRef.current = next;
    setTour(next);
    callbacks.current.onVisit(order[0]);
  }, [reducedMotion]);

  const stop = useCallback(() => { tourRef.current = null; setTour(null); }, []);

  /** One stop forwards (1) or back (-1); past the last one the tour ends, before the first it stays. */
  const step = useCallback((direction: 1 | -1) => {
    const current = tourRef.current;
    if (!current) return;
    const at = current.at + direction;
    if (at < 0) return;
    if (at >= current.order.length) {
      tourRef.current = null;
      setTour(null);
      callbacks.current.onEnd();
      return;
    }
    const next = { ...current, at };
    tourRef.current = next;
    setTour(next);
    callbacks.current.onVisit(current.order[at]);
  }, []);

  const togglePlay = useCallback(() => {
    setTour(t => (t ? { ...t, playing: !t.playing } : t));
  }, []);

  useEffect(() => {
    if (!tour?.playing) return;
    const timer = window.setTimeout(() => step(1), TOUR_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [tour, step]);

  return { tour, current: tour ? tour.order[tour.at] : null, start, stop, step, togglePlay };
}
