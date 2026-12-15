// The sessions of an Agente widget. Each session is a shell on the server under its own key, so the
// widget can hold several alive at once and switching only changes which one is attached. They live
// in the widget's config (`sessions`, `activeSession`), which the layout already saves.
//
// A widget saved before this existed has neither: it is one session whose key is the widget's id,
// so the shell it already has on the server keeps working. Everything here is pure; the widget and
// `endTerminalSessions` do the talking.

import type { ResumeConversation } from "./useTerminal";

/** Live sessions one widget may hold (the server also caps all shells together). */
export const MAX_LIVE_SESSIONS = 6;
export const MAX_SESSION_NAME_CHARS = 80;
/** Same rule as the server's `valid_key`: letters, digits, `-` and `_`, up to 64 characters. */
const VALID_KEY = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_BASE_CHARS = 50;
const SUFFIX_CHARS = 8;
/** Unfolded folders of the explorer kept per session, and the longest id kept (ids hold a path). */
export const MAX_EXPANDED_FOLDERS = 200;
const MAX_EXPANDED_ID_CHARS = 1024;

export interface AgentSession {
  /** The shell's key on the server. */
  key: string;
  /** The name the person gave it; absent means the title Claude gave the conversation. */
  name?: string;
  /** The conversation a new shell continues (ignored once the shell exists). */
  resume?: ResumeConversation;
  /** The explorer's unfolded folders (tree item ids), so the tree comes back as the person left it. */
  expanded?: string[];
}

export interface SessionsView {
  sessions: AgentSession[];
  /** Key of the session on screen; always one of `sessions`. */
  active: string;
}

export type AddResult =
  | { ok: true; key: string; patch: Record<string, unknown> }
  | { ok: false; reason: "limit" };

export type RemoveResult =
  | { ok: true; patch: Record<string, unknown> }
  | { ok: false; reason: "last" | "unknown" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseResume(value: unknown): ResumeConversation | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || value.id === "") return undefined;
  return { id: value.id, fork: value.fork === true };
}

function parseExpanded(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id): id is string => typeof id === "string" && id !== "" && id.length <= MAX_EXPANDED_ID_CHARS);
  return [...new Set(ids)].slice(0, MAX_EXPANDED_FOLDERS);
}

function parseSession(value: unknown): AgentSession | null {
  if (!isRecord(value) || typeof value.key !== "string" || !VALID_KEY.test(value.key)) return null;
  const session: AgentSession = { key: value.key };
  if (typeof value.name === "string" && value.name.trim() !== "") session.name = value.name.trim();
  const resume = parseResume(value.resume);
  if (resume) session.resume = resume;
  if (Array.isArray(value.expanded)) session.expanded = parseExpanded(value.expanded);
  return session;
}

/**
 * The widget's sessions: what its config holds, or, for a widget saved before several sessions
 * existed, its one shell under the widget's own id. Malformed or repeated entries are dropped, and
 * `active` is always one of them.
 */
export function readSessions(widgetId: string, config: Record<string, unknown>): SessionsView {
  const seen = new Set<string>();
  const sessions: AgentSession[] = [];
  if (Array.isArray(config.sessions)) {
    for (const raw of config.sessions) {
      const session = parseSession(raw);
      if (session && !seen.has(session.key)) {
        seen.add(session.key);
        sessions.push(session);
      }
    }
  }
  if (sessions.length === 0) sessions.push({ key: widgetId });
  const wanted = config.activeSession;
  const active = typeof wanted === "string" && sessions.some(s => s.key === wanted) ? wanted : sessions[0].key;
  return { sessions, active };
}

/** Every shell key the widget owns: what closing the widget has to end. */
export function sessionKeysOf(widgetId: string, config: Record<string, unknown>): string[] {
  return readSessions(widgetId, config).sessions.map(s => s.key);
}

function patchOf(view: SessionsView): Record<string, unknown> {
  return { sessions: view.sessions, activeSession: view.active };
}

function randomSuffix(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, SUFFIX_CHARS);
}

/** A key no other session of the widget has, valid for the server and recognisably this widget's. */
function newKey(widgetId: string, taken: ReadonlySet<string>, makeSuffix: () => string): string {
  const base = widgetId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, KEY_BASE_CHARS);
  for (;;) {
    const key = `${base}_${makeSuffix()}`;
    if (VALID_KEY.test(key) && !taken.has(key)) return key;
  }
}

/**
 * Adds a session and makes it the one on screen. A widget saved the old way keeps its shell: the
 * session under the widget's id is written down first, so adding never orphans it.
 */
export function addSession(
  widgetId: string,
  config: Record<string, unknown>,
  options: { resume?: ResumeConversation } = {},
  makeSuffix: () => string = randomSuffix,
): AddResult {
  const view = readSessions(widgetId, config);
  if (view.sessions.length >= MAX_LIVE_SESSIONS) return { ok: false, reason: "limit" };
  const key = newKey(widgetId, new Set(view.sessions.map(s => s.key)), makeSuffix);
  const session: AgentSession = options.resume ? { key, resume: options.resume } : { key };
  return { ok: true, key, patch: patchOf({ sessions: [...view.sessions, session], active: key }) };
}

/** The config patch that remembers which folders of the explorer a session has unfolded; null when nothing changes. */
export function setSessionExpanded(
  widgetId: string,
  config: Record<string, unknown>,
  key: string,
  expanded: readonly string[],
): Record<string, unknown> | null {
  const view = readSessions(widgetId, config);
  const current = view.sessions.find(s => s.key === key);
  if (!current) return null;
  const next = parseExpanded(expanded);
  if (current.expanded !== undefined && next.join("\n") === current.expanded.join("\n")) return null;
  const sessions = view.sessions.map(s => {
    if (s.key !== key) return s;
    const { expanded: _old, ...rest } = s;
    return { ...rest, expanded: next };
  });
  return patchOf({ ...view, sessions });
}

export function selectSession(widgetId: string, config: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const view = readSessions(widgetId, config);
  return view.sessions.some(s => s.key === key) ? patchOf({ ...view, active: key }) : null;
}

/**
 * Takes a session out of the widget (the caller ends its shell). The last one stays: closing it is
 * closing the widget. When the one on screen goes, its neighbour takes its place.
 */
export function removeSession(widgetId: string, config: Record<string, unknown>, key: string): RemoveResult {
  const view = readSessions(widgetId, config);
  const index = view.sessions.findIndex(s => s.key === key);
  if (index === -1) return { ok: false, reason: "unknown" };
  if (view.sessions.length === 1) return { ok: false, reason: "last" };
  const sessions = view.sessions.filter(s => s.key !== key);
  const active = view.active === key ? sessions[Math.min(index, sessions.length - 1)].key : view.active;
  return { ok: true, patch: patchOf({ sessions, active }) };
}

/** Gives a session the name the person typed; an empty name brings back Claude's own title. */
export function renameSession(
  widgetId: string,
  config: Record<string, unknown>,
  key: string,
  name: string,
): Record<string, unknown> | null {
  const view = readSessions(widgetId, config);
  if (!view.sessions.some(s => s.key === key)) return null;
  const clean = name.trim().slice(0, MAX_SESSION_NAME_CHARS).trim();
  const sessions = view.sessions.map(s => {
    if (s.key !== key) return s;
    const { name: _old, ...rest } = s;
    return clean === "" ? rest : { ...rest, name: clean };
  });
  return patchOf({ sessions, active: view.active });
}
