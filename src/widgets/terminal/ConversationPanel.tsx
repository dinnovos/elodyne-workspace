// The side panel of a terminal: what has come out of the conversation running in it (a tree that
// stays current while Claude saves) and the conversation itself, to save its blocks. All text.

import { useState } from "react";
import { SavedCards } from "./SavedCards";
import { ConversationReader } from "./ConversationReader";
import type { TerminalConversation } from "./useTerminalConversation";
import type { Retake } from "./retake";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";

type Tab = "saved" | "conversation";

export function ConversationPanel({ conversation, projectId, width, retake }: {
  conversation: TerminalConversation; projectId: string | null; width: number; retake?: Retake;
}) {
  const [tab, setTab] = useState<Tab>("saved");
  return (
    <aside className={`cv-root tw-panel${tab === "conversation" && projectId ? " tw-panel-wide" : ""}`} style={{ flexBasis: width }} aria-label="Lo que salió de esta conversación">
      <h3 className="tw-panel-title" title={conversation.title}>{conversation.title}</h3>
      <div className="tb-tabs" role="tablist">
        <button type="button" role="tab" className="tw-panel-btn" aria-selected={tab === "saved"} aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>Lo guardado</button>
        {projectId && (
          <button type="button" role="tab" className="tw-panel-btn" aria-selected={tab === "conversation"} aria-pressed={tab === "conversation"} onClick={() => setTab("conversation")}>Conversación</button>
        )}
      </div>
      {tab === "saved" || !projectId
        ? <SavedCards entityId={conversation.entity_id} retake={retake} />
        : <ConversationReader projectId={projectId} conversation={conversation} />}
    </aside>
  );
}
