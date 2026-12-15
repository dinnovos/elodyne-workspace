// The left panel of the Agente widget: the sessions it holds (live ones first, with what each is
// doing) and the project's earlier conversations, which a click continues in a new session. All of
// it works without opening the Sessions widget.

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ArrowDownWideNarrow, PanelLeftClose, PanelLeftOpen, Plus, Search } from "lucide-react";
import { useDesktopStore } from "../../canvas/layout/store";
import { timeAgo } from "../history/format";
import type { ConversationsData } from "../conversations/useConversations";
import type { Conversation } from "../conversations/api";
import { ORDER_LABEL, readOrder, saveOrder, sortConversations, type Order } from "../conversations/sort";
import { PreviousDetails } from "./PreviousDetails";
import { sessionsInUse } from "../projects/sessionsInUse";
import { SessionRow, UNTITLED_SESSION, type SessionReport } from "./SessionRow";
import { MAX_LIVE_SESSIONS, type AgentSession } from "./sessionModel";
import { STATE_LABEL, type SessionStatus, type StateInput } from "./sessionState";
import { waitingCount } from "./savedSummary";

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
  /** Open: the whole list; strip: only a dot per session. */
  mode: "open" | "strip";
  width: number;
  onToggleFold: () => void;
}

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase());
}

export function SessionsRail({ sessions, active, projectId, conversations, connection, statuses, onSelect, onNew, onResume, onRename, onClose, onReports, mode, width, onToggleFold }: Props) {
  const [query, setQuery] = useState("");
  const [reports, setReports] = useState<Record<string, SessionReport>>({});
  const [order, setOrder] = useState<Order>(readOrder);
  const canvases = useDesktopStore(s => s.canvases);
  const inUse = useMemo(() => sessionsInUse(canvases), [canvases]);

  const report = useCallback((r: SessionReport) => setReports(prev => ({ ...prev, [r.key]: r })), []);
  useEffect(() => { onReports(reports); }, [reports, onReports]);

  const full = sessions.length >= MAX_LIVE_SESSIONS;
  const needle = query.trim();
  const open = useMemo(() => new Set(Object.values(reports).map(r => r.conversationId).filter((id): id is string => id !== null)), [reports]);
  const previous = useMemo(() => {
    const list = sortConversations(conversations.items, order).filter(c => !open.has(c.id) && (needle === "" || matches(`${c.title ?? ""} ${c.first_prompt}`, needle)));
    return needle === "" ? list.slice(0, PREVIOUS_SHOWN) : list;
  }, [conversations.items, open, needle, order]);
  const otherOrder: Order = order === "last" ? "created" : "last";
  const chooseOrder = () => { setOrder(otherOrder); saveOrder(otherOrder); };
  const visibleLive = sessions.filter(s => needle === "" || matches(s.name ?? reports[s.key]?.title ?? UNTITLED_SESSION, needle)).length;

  return (
    <aside className={`cv-root sr-root${mode === "strip" ? " sr-root--strip" : ""}`} style={{ flex: `0 0 ${width}px` }} aria-label="Sesiones">
      <div className="sr-strip" hidden={mode !== "strip"}>
        <button type="button" className="sr-act" aria-label="Mostrar la lista de sesiones" title="Mostrar la lista de sesiones" onClick={onToggleFold}>
          <PanelLeftOpen size={15} aria-hidden="true" />
        </button>
        <button type="button" className="sr-act" aria-label="Nueva sesión" title={full ? `Máximo ${MAX_LIVE_SESSIONS} sesiones` : "Nueva sesión"} disabled={full} onClick={onNew}>
          <Plus size={15} aria-hidden="true" />
        </button>
        {sessions.map(session => {
          const r = reports[session.key];
          const title = session.name ?? r?.title ?? UNTITLED_SESSION;
          const state = r?.state ?? "unknown";
          const waiting = r ? waitingCount(r.summary) : 0;
          return (
            <button
              key={session.key}
              type="button"
              className={`sr-strip-dot${session.key === active ? " sr-strip-dot--active" : ""}`}
              aria-label={`${title}: ${STATE_LABEL[state]}${waiting > 0 ? `, ${waiting} pendientes` : ""}`}
              title={`${title} · ${STATE_LABEL[state]}`}
              onClick={() => onSelect(session.key)}
            >
              <span className={`sr-dot sr-dot--${state}`} aria-hidden="true" />
              {waiting > 0 && <span className="sr-strip-badge" aria-hidden="true">{waiting}</span>}
            </button>
          );
        })}
      </div>
      <div className="sr-full" hidden={mode === "strip"}>
      <div className="sr-top">
      <button
        type="button"
        className="sr-new"
        disabled={full}
        title={full ? `Máximo ${MAX_LIVE_SESSIONS} sesiones en un widget: cierra una para abrir otra` : "Abrir otra sesión en este widget"}
        onClick={onNew}
      >
        <Plus size={13} aria-hidden="true" /> Nueva sesión
      </button>
      <button type="button" className="sr-act" aria-label="Plegar la lista de sesiones" title="Plegar la lista" onClick={onToggleFold}>
        <PanelLeftClose size={15} aria-hidden="true" />
      </button>
      </div>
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
            <div className="sr-group-row">
              <h3 className="sr-group">Anteriores</h3>
              {conversations.items.length > 1 && (
                <button
                  type="button"
                  className="sr-act sr-act--text"
                  title={`Ordenadas por ${ORDER_LABEL[order].toLowerCase()}. Pulsa para ordenar por ${ORDER_LABEL[otherOrder].toLowerCase()}`}
                  aria-label={`Ordenar por ${ORDER_LABEL[otherOrder].toLowerCase()}`}
                  onClick={chooseOrder}
                >
                  <ArrowDownWideNarrow size={12} aria-hidden="true" /> {ORDER_LABEL[order]}
                </button>
              )}
            </div>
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
                  order={order}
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
      </div>
    </aside>
  );
}

function PreviousRow({ conversation, order, inUseElsewhere, disabled, onResume }: {
  conversation: Conversation;
  order: Order;
  inUseElsewhere: string | null;
  disabled: boolean;
  onResume: (conversationId: string, fork: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const title = conversation.title ?? conversation.first_prompt;
  const when = order === "created" && conversation.started_at ? `creada ${timeAgo(conversation.started_at)}` : timeAgo(conversation.last_activity);
  const linked = conversation.linked > 0 ? ` · ${conversation.linked} ${conversation.linked === 1 ? "cosa" : "cosas"}` : "";
  return (
    <li className={`sr-row sr-row--previous${open ? " sr-row--open" : ""}`}>
      <span className="sr-dot sr-dot--resting" aria-hidden="true" />
      <button
        type="button"
        className="sr-main"
        disabled={disabled || inUseElsewhere !== null}
        title={inUseElsewhere !== null ? `En uso en el escritorio de ${inUseElsewhere}` : "Continuar esta conversación en una sesión nueva"}
        onClick={() => onResume(conversation.id, false)}
      >
        <span className="sr-name">{title}</span>
        <span className="sr-context">{inUseElsewhere !== null ? `En uso en ${inUseElsewhere}` : `${when}${linked}`}</span>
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
      <button
        type="button"
        className="sr-act sr-expand"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        aria-label={`${open ? "Ocultar" : "Ver"} el detalle de «${title}»`}
        title={open ? "Ocultar el detalle" : "Ver el detalle y lo que salió de ella"}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
      </button>
      {open && <PreviousDetails conversation={conversation} id={detailsId} />}
    </li>
  );
}
