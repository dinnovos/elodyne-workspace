// What a widget can say before it is closed: a note for the person when closing it would leave something
// unattended. The title bar asks (WidgetHost) and, with a note, makes the person confirm. A widget is
// only here while it is mounted.

import { confirm, type ConfirmOptions } from "../../hooks/useConfirm";

type Guard = () => string | null;

const guards = new Map<string, Guard>();

/** Lets a widget speak before it is closed; the returned function takes the guard away again. */
export function registerCloseGuard(id: string, guard: Guard): () => void {
  guards.set(id, guard);
  return () => {
    // A newer registration of the same id (a remount) is not removed by the old one's cleanup.
    if (guards.get(id) === guard) guards.delete(id);
  };
}

/** What the widget wants the person to know before closing it, or null to close without asking. */
export function closeNote(id: string): string | null {
  return guards.get(id)?.() ?? null;
}

/** Closes the widget, after the person confirms when it has something to say first. `ask` is the dialog. */
export function requestClose(id: string, close: () => void, ask: (options: ConfirmOptions) => void = confirm): void {
  const note = closeNote(id);
  if (note === null) { close(); return; }
  ask({ title: "Cerrar", message: note, confirmLabel: "Cerrar", danger: true, onConfirm: close });
}
