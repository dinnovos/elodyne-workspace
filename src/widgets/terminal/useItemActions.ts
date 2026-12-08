// Closing a saved item in one click, with a way back: mark it attended to, archive it or delete it.
// A status changes on screen at once and is sent right away; undoing sends the old one back. A delete
// hides the item and is only sent once the undo time is over (or when the panel closes), so undoing it
// is exact and nothing has to be recreated.

import { useCallback, useEffect, useRef, useState } from "react";
import { deleteEntity, updateEntity, type Entity } from "../history/api";

/** How long the "Deshacer" stays offered, and a delete waits before it is sent. */
export const UNDO_MS = 6000;

export interface Toast {
  id: number;
  text: string;
  /** Null when there is nothing to undo (an error, an undo done). */
  undo: (() => void) | null;
  error: boolean;
}

const DONE_TEXT: Record<string, string> = {
  done: "Marcado como atendido",
  archived: "Archivado",
  active: "Reabierto",
};

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export interface ItemActions {
  /** The status to show: the one just chosen, until the server's list catches up. */
  statusOf: (entity: Entity) => string;
  isHidden: (id: string) => boolean;
  setStatus: (entity: Entity, status: string) => void;
  remove: (entity: Entity) => void;
  /** A message with nothing to undo. */
  notify: (text: string, error?: boolean) => void;
  toast: Toast | null;
  dismiss: () => void;
}

export function useItemActions(items: Entity[] | null): ItemActions {
  /** id → status chosen here; `settled` once the server took it. */
  const [chosen, setChosen] = useState<Record<string, { status: string; settled: boolean }>>({});
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const deletes = useRef(new Map<string, number>());
  const toastSeq = useRef(0);
  const alive = useRef(true);

  const show = useCallback((text: string, undo: (() => void) | null, error = false) => {
    setToast({ id: ++toastSeq.current, text, undo, error });
  }, []);

  // The server's list now says what was chosen here: stop overriding it.
  useEffect(() => {
    setChosen(prev => {
      const next = Object.fromEntries(Object.entries(prev).filter(([, c]) => !c.settled));
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [items]);

  // The offer to undo goes away by itself.
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(t => (t?.id === toast.id ? null : t)), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Closing the panel does what was asked: the deletes still waiting are sent now.
  useEffect(() => {
    alive.current = true;
    const waiting = deletes.current;
    return () => {
      alive.current = false;
      for (const [id, timer] of waiting) {
        window.clearTimeout(timer);
        deleteEntity(id).catch(e => console.warn("No pude eliminar un elemento guardado:", e));
      }
      waiting.clear();
    };
  }, []);

  const statusOf = useCallback((entity: Entity) => chosen[entity.id]?.status ?? entity.status, [chosen]);
  const isHidden = useCallback((id: string) => hidden.has(id), [hidden]);

  const send = useCallback((entity: Entity, status: string, before: string, offerUndo: boolean) => {
    setChosen(prev => ({ ...prev, [entity.id]: { status, settled: false } }));
    updateEntity(entity.id, { status })
      .then(() => {
        if (alive.current) setChosen(prev => (prev[entity.id]?.status === status ? { ...prev, [entity.id]: { status, settled: true } } : prev));
      })
      .catch(e => {
        if (!alive.current) return;
        setChosen(prev => ({ ...prev, [entity.id]: { status: before, settled: true } }));
        show(`No pude cambiar «${entity.title}»: ${errorText(e)}`, null, true);
      });
    if (offerUndo) {
      show(DONE_TEXT[status] ?? "Cambiado", () => {
        send(entity, before, status, false);
        setToast(null);
      });
    }
  }, [show]);

  const setStatus = useCallback((entity: Entity, status: string) => {
    const before = chosen[entity.id]?.status ?? entity.status;
    if (before === status) return;
    send(entity, status, before, true);
  }, [chosen, send]);

  const remove = useCallback((entity: Entity) => {
    if (deletes.current.has(entity.id)) return;
    setHidden(prev => new Set(prev).add(entity.id));
    const unhide = () => setHidden(prev => { const next = new Set(prev); next.delete(entity.id); return next; });
    const timer = window.setTimeout(() => {
      deletes.current.delete(entity.id);
      deleteEntity(entity.id).catch(e => {
        if (!alive.current) return;
        unhide();
        show(`No pude eliminar «${entity.title}»: ${errorText(e)}`, null, true);
      });
    }, UNDO_MS);
    deletes.current.set(entity.id, timer);
    show("Eliminado", () => {
      window.clearTimeout(timer);
      deletes.current.delete(entity.id);
      unhide();
      setToast(null);
    });
  }, [show]);

  const notify = useCallback((text: string, error = false) => show(text, null, error), [show]);

  return { statusOf, isHidden, setStatus, remove, notify, toast, dismiss: () => setToast(null) };
}
