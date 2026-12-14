import { apiDelete } from "../../lib/api/client";
import type { WidgetRecord } from "../../canvas/layout/types";
import { sessionKeysOf } from "./sessionModel";

/** Widget types that own a server-side shell. */
const SHELL_WIDGET_TYPES: readonly string[] = ["terminal", "shell"];

/** Ends one shell on the server (closing a session, or the widget that owned it). */
export function endTerminalSession(key: string): void {
  apiDelete(`/api/v1/terminal/sessions/${encodeURIComponent(key)}`)
    .catch((e: unknown) => console.error("could not end the terminal session", e));
}

/**
 * Ends the server-side shells of terminal widgets the user closed, or whose desktop went away: every
 * session the widget held, not only the one on screen. Hiding a widget never calls this: its shells
 * keep running until the widget is shown again.
 */
export function endTerminalSessions(records: WidgetRecord[]): void {
  for (const record of records) {
    if (!SHELL_WIDGET_TYPES.includes(record.type)) continue;
    for (const key of sessionKeysOf(record.id, record.config)) endTerminalSession(key);
  }
}
