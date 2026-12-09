// Files dragged from the file explorer onto a terminal. In the desktop app the window, not the page,
// receives them: Tauri hands over their real paths with the pointer's position (in physical pixels),
// so nothing has to be uploaded. One listener serves every terminal; the terminal under the pointer
// (the topmost, by `data-terminal-key`) is the one that gets the paths. In a browser there is no such
// event and nothing is registered.

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Set on the terminal that would take the drop, for the page's CSS to mark. */
export const DROP_OVER_ATTRIBUTE = "data-drop-over";
export const TERMINAL_KEY_ATTRIBUTE = "data-terminal-key";

interface Target {
  element: HTMLElement;
  onDrop: (paths: string[]) => void;
}

interface DragDropPayload {
  type: "enter" | "over" | "drop" | "leave";
  position?: { x: number; y: number };
  paths?: string[];
}

const targets = new Map<string, Target>();
let stopListening: (() => void) | null = null;
/** Changes whenever the listener is asked to start or stop, so a late answer knows it is out of date. */
let generation = 0;
let marked: HTMLElement | null = null;

function targetAt(position: { x: number; y: number } | undefined): { key: string; target: Target } | null {
  if (!position) return null;
  const scale = window.devicePixelRatio || 1;
  const hit = document.elementFromPoint(position.x / scale, position.y / scale);
  const key = hit?.closest<HTMLElement>(`[${TERMINAL_KEY_ATTRIBUTE}]`)?.getAttribute(TERMINAL_KEY_ATTRIBUTE);
  const target = key ? targets.get(key) : undefined;
  return key && target ? { key, target } : null;
}

function mark(element: HTMLElement | null): void {
  if (marked === element) return;
  marked?.removeAttribute(DROP_OVER_ATTRIBUTE);
  element?.setAttribute(DROP_OVER_ATTRIBUTE, "");
  marked = element;
}

function handle(payload: DragDropPayload): void {
  if (payload.type === "leave") {
    mark(null);
    return;
  }
  const found = targetAt(payload.position);
  if (payload.type === "drop") {
    mark(null);
    const paths = payload.paths ?? [];
    if (found && paths.length > 0) found.target.onDrop(paths);
    return;
  }
  mark(found?.target.element ?? null);
}

async function startListening(): Promise<void> {
  const mine = ++generation;
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    const stop = await getCurrentWebview().onDragDropEvent(event => handle(event.payload as DragDropPayload));
    if (mine === generation && targets.size > 0) stopListening = stop;
    else stop();
  } catch (e) {
    console.error("could not listen for dropped files", e);
    // Let the next registration try again.
    if (mine === generation) generation += 1;
  }
}

/** Makes the terminal `key` (drawn in `element`) take files dropped on it. Returns how to stop. */
export function registerDropTarget(key: string, element: HTMLElement, onDrop: (paths: string[]) => void): () => void {
  if (!IS_TAURI) return () => {};
  targets.set(key, { element, onDrop });
  if (!stopListening) void startListening();
  return () => {
    if (targets.get(key)?.element === element) targets.delete(key);
    if (marked === element) mark(null);
    if (targets.size === 0) {
      generation += 1;
      stopListening?.();
      stopListening = null;
    }
  };
}
