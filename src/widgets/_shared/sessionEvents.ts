// Module-level pub/sub for cross-widget session events.
// useChat fires notifySessionStarted when the first message of a session
// completes; useSessionsList subscribes to trigger a refresh.

type Listener = () => void;
const listeners = new Set<Listener>();

export function notifySessionStarted(): void {
  listeners.forEach(fn => fn());
}

export function onSessionStarted(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
