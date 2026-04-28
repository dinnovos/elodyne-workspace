// Active project store — shared across widgets so each one (kanban, learnings,
// knowledge) can filter its content by the same "current project".
//
// Persisted in localStorage so the selection survives reloads. Future:
// reflect this in CanvasSnapshot via `canvas_set_layout` so an agent can also
// read/set it declaratively.

const STORAGE_KEY = "elodyne:active-project-id";

type Listener = (id: string | null) => void;
const listeners = new Set<Listener>();

let current: string | null = readInitial();

function readInitial(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getActiveProjectId(): string | null {
  return current;
}

export function setActiveProjectId(id: string | null): void {
  if (current === id) return;
  current = id;
  try {
    if (id === null) window.localStorage.removeItem(STORAGE_KEY);
    else             window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* ignore quota / privacy errors */
  }
  listeners.forEach(fn => fn(id));
}

export function subscribeActiveProject(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
