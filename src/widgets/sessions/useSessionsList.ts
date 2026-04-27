import { useCallback, useEffect, useState } from "react";
import { SERVER_URL } from "../../config";
import { onSessionStarted } from "../_shared/sessionEvents";
import type { SessionSummary, SessionsListResponse } from "./types";

const NAMES_KEY = "elodyne:session-names";
const PAGE_SIZE = 5;

function loadNames(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(NAMES_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function saveName(sessionId: string, name: string): void {
  const names = loadNames();
  names[sessionId] = name;
  localStorage.setItem(NAMES_KEY, JSON.stringify(names));
}

function deleteName(sessionId: string): void {
  const names = loadNames();
  delete names[sessionId];
  localStorage.setItem(NAMES_KEY, JSON.stringify(names));
}

function displayName(session: SessionSummary): string {
  const names = loadNames();
  if (names[session.session_id]) return names[session.session_id];
  const preview = session.last_message_preview?.trim();
  if (preview) return preview.length > 42 ? preview.slice(0, 42) + "…" : preview;
  return `Sesión ${session.session_id.slice(0, 8)}`;
}

export function useSessionsList() {
  const [allSessions, setAllSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState<string | null>(null);
  const [query, setQuery]             = useState("");
  const [page, setPage]               = useState(0);
  const [names, setNames]             = useState<Record<string, string>>(loadNames);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${SERVER_URL}/api/v1/sessions`);
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const data = await res.json() as SessionsListResponse;
      setAllSessions(data.sessions ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Refresh when any chat widget sends its first message (new session created)
  useEffect(() => onSessionStarted(() => { void refresh(); }), [refresh]);

  // Reset to first page whenever search changes
  useEffect(() => { setPage(0); }, [query]);

  const filtered = allSessions.filter(s => {
    if (!query) return true;
    const q = query.toLowerCase();
    const name = (names[s.session_id] ?? "").toLowerCase();
    return (
      name.includes(q) ||
      s.last_message_preview?.toLowerCase().includes(q) ||
      s.session_id.toLowerCase().includes(q)
    );
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated  = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const rename = (sessionId: string, name: string) => {
    const trimmed = name.trim();
    if (trimmed) {
      saveName(sessionId, trimmed);
    } else {
      deleteName(sessionId);
    }
    setNames(loadNames());
  };

  const deleteSession = async (sessionId: string) => {
    try {
      await fetch(`${SERVER_URL}/api/v1/sessions/${sessionId}`, { method: "DELETE" });
      deleteName(sessionId);
      setNames(loadNames());
      setAllSessions(s => s.filter(x => x.session_id !== sessionId));
    } catch {
      // Silently ignore — UI already optimistic
    }
  };

  const getDisplayName = (session: SessionSummary) => names[session.session_id]
    ? names[session.session_id]
    : displayName(session);

  return {
    sessions: paginated,
    total: filtered.length,
    loading,
    error,
    query,
    setQuery,
    page,
    setPage,
    totalPages,
    names,
    rename,
    deleteSession,
    refresh,
    getDisplayName,
  };
}
