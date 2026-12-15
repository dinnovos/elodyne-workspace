// Global confirmation dialog — module-level pub/sub.
// Call confirm() from anywhere; ConfirmDialog mounts once in App and subscribes.

export interface ConfirmOptions {
  title?:        string;
  message:       string;
  confirmLabel?: string;
  cancelLabel?:  string;
  danger?:       boolean;
  onConfirm:     () => void;
  onCancel?:     () => void;
}

type Listener = (opts: ConfirmOptions | null) => void;

let current: ConfirmOptions | null = null;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach(fn => fn(current));
}

/** Open the global confirmation dialog. */
export function confirm(opts: ConfirmOptions): void {
  current = opts;
  notify();
}

/** Whether a confirmation dialog is on screen (a new one would replace it). */
export function isConfirmOpen(): boolean {
  return current !== null;
}

/** Resolve the current dialog (true = confirmed, false = cancelled). */
export function resolveConfirm(confirmed: boolean): void {
  if (!current) return;
  if (confirmed) current.onConfirm();
  else current.onCancel?.();
  current = null;
  notify();
}

/** Subscribe to dialog state changes. Returns an unsubscribe function. */
export function subscribeConfirm(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
