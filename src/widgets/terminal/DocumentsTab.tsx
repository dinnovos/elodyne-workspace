// The documents of a conversation: the minutes, emails and files the person says were used in it,
// and a search among the project's sources to add one. Nothing is added by itself: the person
// decides which document goes with which conversation. All text.

import { useId, useMemo, useState } from "react";
import { useConversationItems } from "../conversations/useConversationItems";
import type { Entity } from "../history/api";
import { dayLabel, entityDate, kindLabel, localDay } from "../history/format";
import { useSources } from "../sources/useSources";
import { USED_IN, linkDocument, unlinkDocument } from "./documents";

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** When it happened, or the day it was saved when the file did not say (the Sources widget shows that day). */
function documentDate(entity: Entity): string {
  return entity.occurred_at ? entityDate(entity) : dayLabel(localDay(entity.created_at));
}

function Row({ entity, action, label, disabled, onAction }: {
  entity: Entity; action: string; label: string; disabled: boolean; onAction: () => void;
}) {
  return (
    <li className="dc-row">
      <span className="dc-text">
        <span className="dc-title" title={entity.title}>{entity.title}</span>
        <span className="dc-meta">{kindLabel(entity.kind, entity.subtype)} · {documentDate(entity)}</span>
      </span>
      <button type="button" className="dc-action" disabled={disabled} aria-label={label} onClick={onAction}>{action}</button>
    </li>
  );
}

export function DocumentsTab({ projectId, conversationId }: { projectId: string; conversationId: string }) {
  const linked = useConversationItems(conversationId, false, USED_IN);
  const sources = useSources(projectId);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchId = useId();

  const linkedIds = useMemo(() => new Set((linked.items ?? []).map(e => e.id)), [linked.items]);
  const needle = query.trim().toLowerCase();
  // A conversation is not a document, and what is already here is not offered again.
  const candidates = useMemo(() => sources.items
    .map(item => item.entity)
    .filter(e => e.subtype !== "conversation" && !linkedIds.has(e.id))
    .filter(e => needle === "" || e.title.toLowerCase().includes(needle)),
  [sources.items, linkedIds, needle]);

  const change = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dc-root">
      <div className="dc-bar">
        <p className="dc-hint">Lo que se usó en esta conversación.</p>
        <button type="button" className="dc-add" aria-expanded={adding} onClick={() => { setAdding(a => !a); setQuery(""); }}>
          {adding ? "Cerrar" : "Añadir de las fuentes"}
        </button>
      </div>
      {error && <p className="cv-error" role="alert">{error}</p>}
      {adding && (
        <div className="dc-picker">
          <label htmlFor={searchId} className="dc-label">Buscar en las fuentes</label>
          <input id={searchId} className="dc-search" type="search" value={query} autoFocus
            onChange={e => setQuery(e.target.value)} placeholder="Título del documento" />
          {sources.loading && <p className="dc-empty">Cargando fuentes…</p>}
          {!sources.loading && candidates.length === 0 && (
            <p className="dc-empty">
              {needle ? "Ninguna fuente coincide con esa búsqueda." : "No hay fuentes que añadir. Sube archivos en el widget Fuentes."}
            </p>
          )}
          {candidates.length > 0 && (
            <ul className="dc-list">
              {candidates.map(entity => (
                <Row key={entity.id} entity={entity} action="Añadir" label={`Añadir ${entity.title} a esta conversación`}
                  disabled={busy} onAction={() => void change(() => linkDocument(entity.id, conversationId))} />
              ))}
            </ul>
          )}
        </div>
      )}
      {linked.error && <p className="cv-error" role="alert">No pude leer los documentos: {linked.error}</p>}
      {linked.items === null && !linked.error && <p className="dc-empty">Cargando…</p>}
      {linked.items?.length === 0 && (
        <p className="dc-empty">Esta conversación aún no tiene documentos. Añade uno de tus fuentes para dejarlo junto a ella.</p>
      )}
      {linked.items && linked.items.length > 0 && (
        <ul className="dc-list">
          {linked.items.map(entity => (
            <Row key={entity.id} entity={entity} action="Quitar" label={`Quitar ${entity.title} de esta conversación`}
              disabled={busy} onAction={() => void change(() => unlinkDocument(entity.id, conversationId))} />
          ))}
        </ul>
      )}
    </div>
  );
}
