// What a session of an Agente widget is doing, as the sessions list shows it. The server only says
// whether a shell runs under a key and how long ago it last wrote; what that means is decided here.
//
// "Working" is an approximation: recent output from the shell. A Claude that thinks in silence for a
// while can read as resting. Everything here is pure.

/** Output newer than this counts as the agent working. */
export const WORKING_WINDOW_MS = 4_000;

export type SessionState =
  /** The shell wrote a moment ago. */
  | "working"
  /** Quiet, but the conversation left something that waits for the person. */
  | "waiting"
  /** Quiet and nothing waits. */
  | "resting"
  /** The widget is attaching to a shell that is not up yet. */
  | "starting"
  /** No shell under this key any more (it ended, or the server restarted). */
  | "ended"
  /** The first reading has not arrived. */
  | "unknown";

/** One row of `GET /api/v1/terminal/session-status`. */
export interface SessionStatus {
  key: string;
  alive: boolean;
  /** Milliseconds since the shell last wrote; null when no shell runs. */
  output_ago_ms: number | null;
}

export interface StateInput {
  /** The server's reading for this key; undefined before the first answer. */
  status: SessionStatus | undefined;
  /** Things the conversation left open that wait for the person. */
  open: number;
  /** Whether this is the session on screen. */
  active: boolean;
  /** The connection of the widget's terminal; only the active session has one. */
  connection: "connecting" | "connected" | "exited" | "error" | null;
}

export function deriveState({ status, open, active, connection }: StateInput): SessionState {
  // The session on screen knows better than a reading taken seconds ago.
  if (active && connection === "connecting") return "starting";
  if (active && connection === "connected") return stateOfRunning(status?.output_ago_ms ?? null, open);
  if (!status) return "unknown";
  if (!status.alive) return "ended";
  return stateOfRunning(status.output_ago_ms, open);
}

function stateOfRunning(outputAgoMs: number | null, open: number): SessionState {
  if (outputAgoMs !== null && outputAgoMs <= WORKING_WINDOW_MS) return "working";
  return open > 0 ? "waiting" : "resting";
}

/** The words for a state: the list's tooltip and the accessible name of its dot. */
export const STATE_LABEL: Record<SessionState, string> = {
  working: "Trabajando",
  waiting: "Espera algo de ti",
  resting: "En reposo",
  starting: "Iniciando",
  ended: "Terminada",
  unknown: "Sin lectura",
};
