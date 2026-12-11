// The side panel of a terminal: what has come out of the conversation running in it (a tree that
// stays current while Claude saves) and the conversation itself, to read, search and save its
// blocks. Two tabs: the strip runs across the panel and what the open tab holds sits under it.
// All text.

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { SavedCards } from "./SavedCards";
import { ConversationReader } from "./ConversationReader";
import { DocumentsTab } from "./DocumentsTab";
import type { TerminalConversation } from "./useTerminalConversation";
import type { Retake } from "./retake";
import type { JumpTarget } from "./originJump";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";

type Tab = "saved" | "conversation" | "documents";

const TABS: { id: Tab; label: string }[] = [
  { id: "saved", label: "Lo guardado" },
  { id: "conversation", label: "Conversación" },
  { id: "documents", label: "Documentos" },
];

export function ConversationPanel({ conversation, projectId, width, retake }: {
  conversation: TerminalConversation; projectId: string | null; width: number; retake?: Retake;
}) {
  const [tab, setTab] = useState<Tab>("saved");
  /** Goes up each time Ctrl+F asks for the search box of the conversation. */
  const [searchAsked, setSearchAsked] = useState(0);
  /** Where a saved item was said, until the reader takes it. */
  const [jump, setJump] = useState<JumpTarget | null>(null);
  const base = useId();
  const strip = useRef<HTMLDivElement>(null);
  // The conversation is only read from a project's copy of it, and documents are the project's.
  const tabs = projectId ? TABS : TABS.slice(0, 1);
  const shown = tabs.some(t => t.id === tab) ? tab : tabs[0].id;
  // A jump the reader never took (it was still loading) must not fire when the tab is opened later.
  useEffect(() => { if (shown !== "conversation") setJump(null); }, [shown]);
  const tabId = (id: Tab) => `${base}-tab-${id}`;
  const paneId = `${base}-pane`;

  /** Ctrl+F anywhere in the panel searches the conversation, not the page. */
  const onPanelKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!projectId || !(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "f") return;
    e.preventDefault();
    setTab("conversation");
    setSearchAsked(n => n + 1);
  };

  const seeOrigin = (target: JumpTarget) => {
    setJump(target);
    setTab("conversation");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex(t => t.id === shown);
    const to = e.key === "ArrowRight" ? (at + 1) % tabs.length
      : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(tabs[to].id);
    strip.current?.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };

  return (
    <aside className={`cv-root tw-panel${shown === "conversation" ? " tw-panel-wide" : ""}`} style={{ flexBasis: width }} aria-label="Lo que salió de esta conversación" onKeyDown={onPanelKeyDown}>
      <h3 className="tw-panel-title" title={conversation.title}>{conversation.title}</h3>
      <div className="tb-tabs" role="tablist" ref={strip} onKeyDown={onKeyDown}>
        {tabs.map(t => (
          <button key={t.id} type="button" role="tab" id={tabId(t.id)} className="tb-tab" aria-selected={shown === t.id}
            aria-controls={paneId} tabIndex={shown === t.id ? 0 : -1} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="tb-pane" role="tabpanel" id={paneId} aria-labelledby={tabId(shown)}>
        {shown === "saved" && <SavedCards entityId={conversation.entity_id} retake={retake} onSeeOrigin={projectId ? seeOrigin : undefined} />}
        {shown === "conversation" && projectId && (
          <ConversationReader projectId={projectId} conversation={conversation} focusSearch={searchAsked}
            jumpTo={jump} onJumpHandled={() => setJump(null)} />
        )}
        {shown === "documents" && projectId && <DocumentsTab projectId={projectId} conversationId={conversation.entity_id} retake={retake} />}
      </div>
    </aside>
  );
}
