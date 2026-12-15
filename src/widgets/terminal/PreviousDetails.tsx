// What an earlier conversation holds, shown under its row in the sessions list: when it started, its
// first and last message, what came out of it (grouped by kind) and its id. It is only mounted while
// the row is open, so nothing is read for a conversation nobody looks at. Everything shown was typed
// by a person or written by Claude, so it is always text.

import { useEffect, useRef, useState } from "react";
import { dayLabel, kindColor, kindLabel, localDay, localTime } from "../history/format";
import type { Entity } from "../history/api";
import type { Conversation } from "../conversations/api";
import { useConversationItems } from "../conversations/useConversationItems";

const COPIED_FOR_MS = 2_000;

function when(iso: string): string {
  return `${dayLabel(localDay(iso))} · ${localTime(iso)}`;
}

function SavedByKind({ entityId }: { entityId: string }) {
  const { items, error } = useConversationItems(entityId);
  if (error && !items) return <p className="cv-error">No pude leer lo que salió de esta conversación: {error}</p>;
  if (!items) return <p className="cv-muted">Cargando…</p>;
  if (items.length === 0) return <p className="cv-muted">Todavía no se ha guardado nada que venga de esta conversación.</p>;

  const groups = new Map<string, Entity[]>();
  for (const entity of items) groups.set(entity.kind, [...(groups.get(entity.kind) ?? []), entity]);
  return (
    <div className="sr-saved">
      {[...groups.entries()].map(([kind, entities]) => (
        <div key={kind}>
          <div className="sr-saved-kind" style={{ color: kindColor(kind) }}>{kindLabel(kind)} ({entities.length})</div>
          <ul className="sr-saved-items">
            {entities.map(entity => <li key={entity.id}>{entity.title}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function PreviousDetails({ conversation, id }: { conversation: Conversation; id: string }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(conversation.id);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), COPIED_FOR_MS);
  };

  return (
    <div className="sr-details" id={id}>
      {conversation.started_at && <p className="sr-fact"><span className="sr-label">Empezó</span> {when(conversation.started_at)}</p>}
      {conversation.git_branch && <p className="sr-fact"><span className="sr-label">Rama</span> {conversation.git_branch}</p>}
      <p className="sr-fact"><span className="sr-label">Primer mensaje</span></p>
      <p className="sr-quote">{conversation.first_prompt}</p>
      {conversation.last_prompt && (
        <>
          <p className="sr-fact"><span className="sr-label">Último mensaje</span></p>
          <p className="sr-quote">{conversation.last_prompt}</p>
        </>
      )}
      {conversation.entity_id && (
        <>
          <p className="sr-fact"><span className="sr-label">Salió de aquí</span></p>
          <SavedByKind entityId={conversation.entity_id} />
        </>
      )}
      <div className="sr-details-foot">
        <button type="button" className="sr-link" onClick={() => void copyId()}>Copiar id</button>
        {copied === "yes" && <span className="cv-muted" role="status">Copiado</span>}
        {copied === "failed" && <span className="cv-error" role="status">No pude copiar</span>}
      </div>
    </div>
  );
}
