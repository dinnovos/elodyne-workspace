// "Conversaciones": the Claude Code conversations of a project. Clicking one opens it; resuming
// opens a new terminal that continues it (never a terminal that is already in use, which may be
// in the middle of something). Everything shown came from what people typed or Claude wrote, so it
// is always text.

import { useEffect, useMemo, useRef, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { registry } from "../../canvas/registry/registry";
import { useDesktopProjectId, useDesktopStore } from "../../canvas/layout/store";
import { dayLabel, localDay, localTime, timeAgo } from "../history/format";
import type { Conversation } from "./api";
import { ORDER_LABEL, readOrder, saveOrder, sortConversations, type Order } from "./sort";
import { useConversations } from "./useConversations";
import "../semantic-colors.css";
import "./ConversationsWidget.css";

/** Where the terminal that resumes a conversation appears: near the middle, a little off each time. */
const TERMINAL_OFFSET_STEP = 28;
const TERMINAL_OFFSET_CYCLE = 6;
const COPIED_FOR_MS = 2_000;

function when(iso: string): string {
  return `${dayLabel(localDay(iso))} · ${localTime(iso)}`;
}

/** The full date of what the row shows: when it was created, or when it last changed. */
function shownDate(conversation: Conversation, order: Order): string {
  return when(order === "created" && conversation.started_at ? conversation.started_at : conversation.last_activity);
}

export function ConversationsWidget(_props: WidgetProps) {
  const projectId = useDesktopProjectId();
  const { items, loading, error, reload } = useConversations(projectId);
  const addWidget = useDesktopStore(s => s.addWidget);
  const [order, setOrder] = useState<Order>(readOrder);
  const sorted = useMemo(() => sortConversations(items, order), [items, order]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const opened = useRef(0);
  const copiedTimer = useRef<number | null>(null);

  useEffect(() => () => { if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current); }, []);
  // Another project's conversations are another list: nothing stays open from the last one.
  useEffect(() => { setOpenId(null); }, [projectId]);

  const resume = (conversation: Conversation, fork: boolean) => {
    const size = registry.get("terminal")?.defaultSize ?? [790, 460];
    const shift = (opened.current++ % TERMINAL_OFFSET_CYCLE) * TERMINAL_OFFSET_STEP;
    const x = Math.max(40, Math.round((window.innerWidth - size[0]) / 2) + shift);
    const y = Math.max(40, Math.round((window.innerHeight - size[1]) / 2) + shift);
    addWidget("terminal", [x, y], size, { resumeSessionId: conversation.id, resumeFork: fork });
  };

  const chooseOrder = (next: Order) => {
    setOrder(next);
    saveOrder(next);
  };

  const copyId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopyFailed(false);
      setCopied(id);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(null), COPIED_FOR_MS);
    } catch {
      setCopied(null);
      setCopyFailed(true);
    }
  };

  if (!projectId) {
    return (
      <div className="cv-root cv-widget">
        <p className="cv-empty">Las conversaciones son de un proyecto: abre este widget en el escritorio de un proyecto.</p>
      </div>
    );
  }

  return (
    <div className="cv-root cv-widget">
      <div className="cv-toolbar">
        <h2 className="cv-heading">Conversaciones</h2>
        {items.length > 0 && <span className="cv-count">{items.length}</span>}
        {items.length > 1 && (
          <div className="cv-order" role="group" aria-label="Ordenar por">
            <span className="cv-muted">Ordenar por</span>
            {(Object.keys(ORDER_LABEL) as Order[]).map(option => (
              <button
                key={option}
                type="button"
                className="cv-chip"
                aria-pressed={order === option}
                onClick={() => chooseOrder(option)}
              >
                {ORDER_LABEL[option]}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <p className="cv-error cv-banner" role="alert">
          No pude leer las conversaciones: {error}{" "}
          <button type="button" className="cv-btn cv-btn-small" onClick={reload}>Reintentar</button>
        </p>
      )}

      <div className="cv-list">
        {loading && items.length === 0 && <p className="cv-empty">Cargando…</p>}
        {!loading && !error && items.length === 0 && (
          <p className="cv-empty">
            <strong>Todavía no hay conversaciones.</strong>
            <br />
            Aparecerán aquí cuando uses Claude en el terminal de la carpeta de este proyecto.
          </p>
        )}
        <ul className="cv-rows">
          {sorted.map(conversation => {
            const isOpen = openId === conversation.id;
            const panelId = `cv-panel-${conversation.id}`;
            return (
              <li key={conversation.id} className={`cv-row${isOpen ? " cv-row--open" : ""}`}>
                <button
                  type="button"
                  className="cv-row-head"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpenId(isOpen ? null : conversation.id)}
                >
                  <span className="cv-chevron" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                  <span className="cv-title">{conversation.title ?? conversation.first_prompt}</span>
                  <span className="cv-meta" title={shownDate(conversation, order)}>
                    {order === "created" && conversation.started_at ? `creada ${timeAgo(conversation.started_at)}` : timeAgo(conversation.last_activity)}
                    {conversation.git_branch ? ` · ${conversation.git_branch}` : ""}
                  </span>
                </button>

                {isOpen && (
                  <div className="cv-panel" id={panelId}>
                    {conversation.started_at && (
                      <p className="cv-fact"><span className="cv-label">Empezó</span> {when(conversation.started_at)}</p>
                    )}
                    <p className="cv-fact"><span className="cv-label">Primer mensaje</span></p>
                    <p className="cv-quote">{conversation.first_prompt}</p>
                    {conversation.last_prompt && (
                      <>
                        <p className="cv-fact"><span className="cv-label">Último mensaje</span></p>
                        <p className="cv-quote">{conversation.last_prompt}</p>
                      </>
                    )}
                    <div className="cv-actions">
                      <button type="button" className="cv-btn cv-btn-primary" onClick={() => resume(conversation, false)}>
                        Retomar
                      </button>
                      <button
                        type="button"
                        className="cv-btn"
                        title="Abre una copia: la conversación original no cambia."
                        onClick={() => resume(conversation, true)}
                      >
                        Retomar como copia
                      </button>
                      <button type="button" className="cv-btn" onClick={() => void copyId(conversation.id)}>
                        Copiar id
                      </button>
                      {copied === conversation.id && <span className="cv-muted" role="status">Copiado</span>}
                      {copyFailed && <span className="cv-error" role="status">No pude copiar</span>}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
