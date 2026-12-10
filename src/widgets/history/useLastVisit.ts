// The last time the person looked at a project's history, kept on this machine (one mark per
// project). Nothing is "new" the first time: that visit is the mark. After that the mark only moves
// when the person says they have seen what arrived ("Marcar como visto"), which can be undone for a
// short while.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const KEY_PREFIX = "elodyne:history-visit:";
/** How long "Deshacer" stays after marking everything as seen. */
export const UNDO_VISIT_MS = 8_000;

const keyOf = (projectId: string) => `${KEY_PREFIX}${projectId}`;

/** What is stored, if it is an instant exactly as this hook writes it (the server accepts only RFC 3339); storage can be blocked or hold something else. */
export function readVisit(projectId: string): string | null {
  try {
    const value = localStorage.getItem(keyOf(projectId));
    const parsed = value ? new Date(value) : null;
    return value && parsed && Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? value : null;
  } catch {
    return null;
  }
}

export function writeVisit(projectId: string, instant: string): void {
  try {
    localStorage.setItem(keyOf(projectId), instant);
  } catch {
    // The mark just is not remembered.
  }
}

export interface LastVisit {
  /** The last visit as an instant, or null when there is no project. */
  since: string | null;
  /** Everything up to now has been seen. */
  markSeen: () => void;
  /** Present for a few seconds after `markSeen`: puts the mark back where it was. */
  undo: (() => void) | null;
}

export function useLastVisit(projectId: string | null): LastVisit {
  const [version, setVersion] = useState(0);
  const [undoable, setUndoable] = useState(false);
  const previous = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  // The first visit to a project is the mark; the same project read again gives the same answer.
  // `version` is what makes the mark be read again after it moved. Writing here is safe to repeat
  // (a second run finds what the first wrote).
  const since = useMemo(() => {
    if (!projectId) return null;
    const saved = readVisit(projectId);
    if (saved) return saved;
    const now = new Date().toISOString();
    writeVisit(projectId, now);
    return now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, version]);

  const stopUndo = useCallback(() => {
    window.clearTimeout(timer.current);
    setUndoable(false);
  }, []);

  // Another project has nothing to undo, and a timer must not outlive the widget.
  useEffect(() => {
    stopUndo();
    return () => window.clearTimeout(timer.current);
  }, [projectId, stopUndo]);

  const markSeen = useCallback(() => {
    if (!projectId) return;
    previous.current = readVisit(projectId);
    writeVisit(projectId, new Date().toISOString());
    setVersion(v => v + 1);
    window.clearTimeout(timer.current);
    setUndoable(true);
    timer.current = window.setTimeout(() => setUndoable(false), UNDO_VISIT_MS);
  }, [projectId]);

  const undo = useCallback(() => {
    if (!projectId) return;
    if (previous.current) writeVisit(projectId, previous.current);
    setVersion(v => v + 1);
    stopUndo();
  }, [projectId, stopUndo]);

  return { since, markSeen, undo: undoable ? undo : null };
}
