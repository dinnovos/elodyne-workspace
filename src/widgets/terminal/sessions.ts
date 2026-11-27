import { apiDelete } from "../../lib/api/client";
import type { WidgetRecord } from "../../canvas/layout/types";

/**
 * Ends the server-side shells of terminal widgets the user closed, or whose desktop went away.
 * Hiding a widget never calls this: its shell keeps running until the widget is shown again.
 */
export function endTerminalSessions(records: WidgetRecord[]): void {
  for (const record of records) {
    if (record.type !== "terminal") continue;
    apiDelete(`/api/v1/terminal/sessions/${encodeURIComponent(record.id)}`)
      .catch((e: unknown) => console.error("could not end the terminal session", e));
  }
}
