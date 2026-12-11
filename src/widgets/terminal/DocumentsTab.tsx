// The documents of a conversation: the minutes, emails and files the person says were used in it.
// One is added by searching the project's sources or by dropping a text file here, which saves it as
// a source (like the Sources widget does) and links it. Nothing is added by itself: the person decides
// which document goes with which conversation. All text.

import { useEffect, useId, useMemo, useState, type PointerEvent } from "react";
import { useConversationItems } from "../conversations/useConversationItems";
import type { Entity } from "../history/api";
import { dayLabel, entityDate, kindLabel, localDay } from "../history/format";
import { DEFAULT_SUBTYPE, FolderPrompt, IntakeOptions, IntakeResults } from "../sources/IntakeParts";
import { SourceDropZone } from "../sources/SourceDropZone";
import { useDocumentFolders } from "../sources/useDocumentFolders";
import { useSourceIntake } from "../sources/useSourceIntake";
import { useSources } from "../sources/useSources";
import { USED_IN, linkDocument, unlinkDocument } from "./documents";
import { READ_TYPED_NOTE, RETAKE_NOT_CONNECTED_NOTE, type Retake } from "./retake";

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** When it happened, or the day it was saved when the file did not say (the Sources widget shows that day). */
function documentDate(entity: Entity): string {
  return entity.occurred_at ? entityDate(entity) : dayLabel(localDay(entity.created_at));
}

/** How long the note about what was typed stays on screen. */
const NOTE_MS = 6000;

function Row({ entity, action, label, disabled, onAction, onAsk, onDragStart }: {
  entity: Entity; action: string; label: string; disabled: boolean; onAction: () => void;
  /** Types the pointer to this document at the terminal; absent where there is no terminal to type at. */
  onAsk?: () => void;
  /** Starts the drag of this row toward the terminal. */
  onDragStart?: (event: PointerEvent<HTMLLIElement>) => void;
}) {
  return (
    <li className={`dc-row${onDragStart ? " dc-row--drag" : ""}`} onPointerDown={onDragStart}>
      <span className="dc-text">
        <span className="dc-title" title={entity.title}>{entity.title}</span>
        <span className="dc-meta">{kindLabel(entity.kind, entity.subtype)} · {documentDate(entity)}</span>
      </span>
      {onAsk && (
        <button type="button" className="dc-action" aria-label={`Pedir a Claude que lea ${entity.title}`}
          title="Escribe en la terminal el pedido para que Claude lo lea (o arrastra la fila a la terminal)" onClick={onAsk}>
          Pedir a Claude
        </button>
      )}
      <button type="button" className="dc-action" disabled={disabled} aria-label={label} onClick={onAction}>{action}</button>
    </li>
  );
}

export function DocumentsTab({ projectId, conversationId, retake }: { projectId: string; conversationId: string; retake?: Retake }) {
  const linked = useConversationItems(conversationId, false, USED_IN);
  const sources = useSources(projectId);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchId = useId();
  const [note, setNote] = useState<{ text: string; problem: boolean } | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  /** Types the pointer to a document at the terminal's prompt; the person presses Enter. */
  const ask = (entity: Entity) => {
    if (!retake) return;
    setNote(retake.sendDocument(entity)
      ? { text: READ_TYPED_NOTE, problem: false }
      : { text: RETAKE_NOT_CONNECTED_NOTE, problem: true });
  };
  const folders = useDocumentFolders(projectId);
  const [rootId, setRootId] = useState<string | null>(null);
  const [subtype, setSubtype] = useState<string>(DEFAULT_SUBTYPE);
  const root = folders.roots.find(r => r.id === rootId) ?? folders.roots[0] ?? null;
  useEffect(() => { setRootId(null); }, [projectId]);
  const intake = useSourceIntake({
    projectId, rootId: root?.id ?? null, subtype, maxBytes: sources.maxBytes, onDone: sources.reload,
    afterSaved: source => linkDocument(source.id, conversationId),
  });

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
      linked.reload();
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
      {note && <p className={note.problem ? "cv-error" : "dc-note"} role={note.problem ? "alert" : "status"}>{note.text}</p>}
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
      {folders.error && <p className="cv-error" role="alert">No pude leer las carpetas del proyecto: {folders.error}</p>}
      {!folders.loading && !folders.error && !root && <FolderPrompt folders={folders} />}
      {root && (
        <section className="dc-intake" aria-label="Añadir un documento nuevo">
          <IntakeOptions roots={folders.roots} root={root} onRoot={setRootId} subtype={subtype} onSubtype={setSubtype} />
          <SourceDropZone dropKey={`documents:${conversationId}`} busy={intake.busy}
            onFiles={files => void intake.upload(files)} onPaths={paths => void intake.uploadPaths(paths)} />
          <IntakeResults results={intake.results} onClose={intake.clearResults}
            saved={n => (n === 1 ? "Añadido 1 documento a esta conversación." : `Añadidos ${n} documentos a esta conversación.`)} />
        </section>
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
              disabled={busy} onAction={() => void change(() => unlinkDocument(entity.id, conversationId))}
              onAsk={retake ? () => ask(entity) : undefined}
              onDragStart={retake ? e => retake.beginDrag(entity, e, () => ask(entity)) : undefined} />
          ))}
        </ul>
      )}
    </div>
  );
}
