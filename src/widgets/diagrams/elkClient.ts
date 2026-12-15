// The ELK the app uses: it runs in a Web Worker so that laying out a big diagram never freezes the window.
// Loaded on demand (the library is large) and made once. Not covered by tests (jsdom has no workers); the layout
// itself is, with the plain build of ELK, in `layout.test.ts`.

import type { ELK } from "elkjs/lib/elk-api";

let shared: Promise<ELK> | null = null;

export function appElk(): Promise<ELK> {
  shared ??= Promise.all([
    import("elkjs/lib/elk-api.js"),
    import("elkjs/lib/elk-worker.min.js?worker"),
  ]).then(([api, worker]) => new api.default({ workerFactory: () => new worker.default() }));
  // A failed load is tried again next time instead of being remembered.
  shared.catch(() => { shared = null; });
  return shared;
}

/** Ends the worker and forgets it, so that a layout that never finished does not hold up the next ones. */
export async function discardElk(): Promise<void> {
  const current = shared;
  shared = null;
  if (!current) return;
  try {
    (await current).terminateWorker();
  } catch {
    // It never loaded: there is nothing to end.
  }
}
