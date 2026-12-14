// The left panel of the Agente widget: the sessions it holds (live ones first, with what each is
// doing) and the project's earlier conversations, which a click continues in a new session. All of
// it works without opening the Sessions widget.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { useDesktopStore } from "../../canvas/layout/store";
import { timeAgo } from "../history/format";
import type { ConversationsData } from "../conversations/useConversations";
import type { Conversation } from "../conversations/api";
import { sessionsInUse } from "../projects/sessionsInUse";
import { SessionRow, UNTITLED_SESSION, type SessionReport } from "./SessionRow";
import { MAX_LIVE_SESSIONS, type AgentSession } from "./sessionModel";
import type { SessionStatus, StateInput } from "./sessionState";

/** Earlier conversations shown at once; the search reaches the rest. */
export const PREVIOUS_SHOWN = 8;

interface Props {
  sessions: AgentSession[];
  active: string;
  projectId: string | null;
  /** The project's earlier conversations, read by the widget. */
  conversations: ConversationsData;
  connection: StateInput["connection"];
  statuses: Record<string, SessionStatus>;
  onSelect: (key: string) => void;
  onNew: () => void;
  onResume: (conversationId: string, fork: boolean) => void;
  onRename: (key: string, name: string) => void;
  onClose: (key: string) => void;
  onReports: (reports: Record<string, SessionReport>) => void;
}

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase());
}

export function SessionsRail({ sessions, active, projectId, conversations, connection, statuses, onSelect, onNew, onResume, onRename, onClose, onReports }: Props) {
  const [query, setQuery] = useState("");
  const [reports, setReports] = useState<Record<string, SessionReport>>({});
  const canvases = useDesktopStore(s => s.canvases);
  const inUse = useMemo(() => sessionsInUse(canvases), [canvases]);

  const report = useCallback((r: SessionReport) => setReports(prev => ({ ...prev, [r.key]: r })), []);
  useEffect(() => { onReports(reports); }, [reports, onReports]);

  const full = sessions.length >= MAX_LIVE_SESSIONS;
  const needle = query.trim();
  const open = useMemo(() => new Set(Object.values(reports).map(r => r.conversationId).filter((id): id is string => id !== null)), [reports]);
  const previous = useMemo(() => {
    const list = conversations.items.filter(c => !open.has(c.id) && (needle === "" || matches(`${c.title ?? ""} ${c.first_prompt}`, needle)));
    return needle === "" ? list.slice(0, PREVIOUS_SHOWN) : list;
  }, [conversations.items, open, needle]);
  const visibleLive = sessions.filter(s => needle === "" || matches(s.name ?? reports[s.key]?.title ?? UNTITLED_SESSION, needle)).length;

  return (
    <aside className="sr-root" aria-label="Sesiones">
      <button
        type="button"
        className="sr-new"
        disabled={full}
        title={full ? `Máximo ${MAX_LIVE_SESSIONS} sesiones en un widget: cierra una para abrir otra` : "Abrir otra sesión en este widget"}
        onClick={onNew}
      >
        <Plus size={13} aria-hidden="true" /> Nueva sesión
      </button>
      <label className="sr-search">
        <Search size={12} aria-hidden="true" />
        <input type="search" aria-label="Buscar sesiones" placeholder="Buscar" value={query} onChange={e => setQuery(e.target.value)} />
      </label>

      <div className="sr-scroll">
        <h3 className="sr-group">En curso</h3>
        <ul className="sr-list">
          {sessions.map(session => (
            <SessionRow
              key={session.key}
              session={session}
              active={session.key === active}
              connection={session.key === active ? connection : null}
              status={statuses[session.key]}
              canClose={sessions.length > 1}
              hidden={needle !== "" && !matches(session.name ?? reports[session.key]?.title ?? UNTITLED_SESSION, needle)}
              onSelect={() => onSelect(session.key)}
              onRename={name => onRename(session.key, name)}
              onClose={() => onClose(session.key)}
              onReport={report}
            />
          ))}
        </ul>
        {needle !== "" && visibleLive === 0 && <p className="sr-empty">Ninguna sesión en curso coincide.</p>}

        {projectId && (
          <>
            <h3 className="sr-group">Anteriores</h3>
            {conversations.loading && conversations.items.length === 0 && <p className="sr-empty" role="status">Cargando conversaciones…</p>}
            {conversations.error && (
              <p className="sr-empty" role="alert">
                No se pudieron leer las conversaciones.{" "}
                <button type="button" className="sr-link" onClick={conversations.reload}>Reintentar</button>
              </p>
            )}
            {!conversations.loading && !conversations.error && previous.length === 0 && (
              <p className="sr-empty">{needle === "" ? "Aún no hay conversaciones anteriores en este proyecto." : "Ninguna conversación anterior coincide."}</p>
            )}
            <ul className="sr-list">
              {previous.map(c => (
                <PreviousRow
                  key={c.id}
                  conversation={c}
                  inUseElsewhere={inUse.get(c.id)?.canvasLabel ?? null}
                  disabled={full}
                  onResume={onResume}
                />
              ))}
            </ul>
          </>
        )}
      </div>

      <footer className="sr-foot">
        {sessions.length} de {MAX_LIVE_SESSIONS} sesiones
      </footer>
    </aside>
  );
}

function PreviousRow({ conversation, inUseElsewhere, disabled, onResume }: {
  conversation: Conversation;
  inUseElsewhere: string | null;
  disabled: boolean;
  onResume: (conversationId: string, fork: boolean) => void;
}) {
  const title = conversation.title ?? conversation.first_prompt;
  return (
    <li className="sr-row sr-row--previous">
      <span className="sr-dot sr-dot--resting" aria-hidden="true" />
      <button
        type="button"
        className="sr-main"
        disabled={disabled || inUseElsewhere !== null}
        title={inUseElsewhere !== null ? `En uso en el escritorio de ${inUseElsewhere}` : "Continuar esta conversación en una sesión nueva"}
        onClick={() => onResume(conversation.id, false)}
      >
        <span className="sr-name">{title}</span>
        <span className="sr-context">{inUseElsewhere !== null ? `En uso en ${inUseElsewhere}` : timeAgo(conversation.last_activity)}</span>
      </button>
      <span className="sr-actions">
        <button
          type="button"
          className="sr-act sr-act--text"
          disabled={disabled}
          aria-label={`Continuar «${title}» como copia`}
          title="Continuar como copia: la conversación original no se toca"
          onClick={() => onResume(conversation.id, true)}
        >
          Copia
        </button>
      </span>
    </li>
  );
}
