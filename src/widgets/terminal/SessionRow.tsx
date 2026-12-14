// One live session in the sessions list: its state dot, its name (the person's, else the title Claude
// gave the conversation), what it is doing, and what waits in it. It reads its own conversation and
// what that left, so every row stays current whether it is on screen or not, and reports what it knows
// to the list (the list needs it to filter, to ask on close and to hide conversations already open).

import { useEffect, useMemo, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import { confirm } from "../../hooks/useConfirm";
import { useConversationItems } from "../conversations/useConversationItems";
import { closingNote, summarize, waitingCount, type SavedSummary } from "./savedSummary";
import { deriveState, STATE_LABEL, type SessionState, type SessionStatus, type StateInput } from "./sessionState";
import { MAX_SESSION_NAME_CHARS, type AgentSession } from "./sessionModel";
import { useTerminalConversation } from "./useTerminalConversation";

export const UNTITLED_SESSION = "Sesión nueva";

export interface SessionReport {
  key: string;
  /** What the row shows as the name. */
  title: string;
  summary: SavedSummary;
  state: SessionState;
  /** The Claude Code conversation running in the shell, when there is one. */
  conversationId: string | null;
}

interface Props {
  session: AgentSession;
  active: boolean;
  connection: StateInput["connection"];
  status: SessionStatus | undefined;
  /** The last session of a widget is not closed from here: closing the widget does it. */
  canClose: boolean;
  hidden: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
  onClose: () => void;
  onReport: (report: SessionReport) => void;
}

export function SessionRow({ session, active, connection, status, canClose, hidden, onSelect, onRename, onClose, onReport }: Props) {
  const conversation = useTerminalConversation(session.key);
  const saved = useConversationItems(conversation?.entity_id ?? null, true);
  const summary = useMemo(() => summarize(saved.items ?? [], e => e.status), [saved.items]);
  const title = session.name ?? conversation?.title ?? UNTITLED_SESSION;
  const conversationId = conversation?.session_id ?? null;
  const waiting = waitingCount(summary);
  const state = deriveState({ status, open: waiting, active, connection });

  useEffect(() => {
    onReport({ key: session.key, title, summary, state, conversationId });
  }, [onReport, session.key, title, summary, state, conversationId]);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // Esc leaves the field, which blurs it; the blur must not save what Esc just cancelled.
  const cancelled = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { if (editing) input.current?.select(); }, [editing]);

  const startEditing = () => { cancelled.current = false; setDraft(session.name ?? title); setEditing(true); };
  const finish = (save: boolean) => {
    setEditing(false);
    if (save && draft.trim() !== (session.name ?? title)) onRename(draft);
  };

  const askClose = () => {
    const note = closingNote(summary);
    if (note === null) { onClose(); return; }
    confirm({ title: "Cerrar sesión", message: note, confirmLabel: "Cerrar", danger: true, onConfirm: onClose });
  };

  return (
    <li className={`sr-row${active ? " sr-row--active" : ""}`} hidden={hidden}>
      <span className={`sr-dot sr-dot--${state}`} role="img" aria-label={STATE_LABEL[state]} title={STATE_LABEL[state]} />
      {editing ? (
        <span className="sr-edit">
          <input
            ref={input}
            className="sr-input"
            aria-label="Nombre de la sesión"
            value={draft}
            maxLength={MAX_SESSION_NAME_CHARS}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => { if (!cancelled.current) finish(true); }}
            onKeyDown={e => {
              if (e.key === "Enter") { e.preventDefault(); finish(true); }
              if (e.key === "Escape") { e.preventDefault(); cancelled.current = true; finish(false); }
            }}
          />
          <span className="sr-edit-hint">Enter guarda · Esc cancela · vacío vuelve al título de Claude</span>
        </span>
      ) : (
        <button
          type="button"
          className="sr-main"
          aria-current={active ? "true" : undefined}
          title="Doble clic o F2 para renombrar"
          onClick={onSelect}
          onDoubleClick={startEditing}
          onKeyDown={e => { if (e.key === "F2") { e.preventDefault(); startEditing(); } }}
        >
          <span className="sr-name">
            {title}
            {session.name !== undefined && <Pencil size={10} aria-label="Nombre puesto por ti" className="sr-named" />}
          </span>
          <span className="sr-context">{STATE_LABEL[state]}</span>
        </button>
      )}
      {waiting > 0 && !editing && (
        <span className="sr-count" aria-label={`${waiting} pendientes`}>{waiting}</span>
      )}
      {!editing && (
        <span className="sr-actions">
          <button type="button" className="sr-act" aria-label={`Renombrar ${title}`} title="Renombrar" onClick={startEditing}>
            <Pencil size={12} aria-hidden="true" />
          </button>
          {canClose && (
            <button type="button" className="sr-act" aria-label={`Cerrar ${title}`} title="Cerrar esta sesión" onClick={askClose}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </span>
      )}
    </li>
  );
}
