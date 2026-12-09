// One saved item in full, over the terminal: its text as markdown, who saved it and when, its own
// fields. It reads as a document and each part is edited where it is: a double click (or its pencil)
// turns the title, the summary or the text into a field; Enter (Ctrl+Enter in a text) or leaving the
// field saves, Esc cancels, and it reads as markdown again. From the top it is closed in one click or
// key: attended to (D), archived (A) or deleted (Supr), each with a way back in the panel; or taken up
// by Claude in the terminal (R).
// Esc leaves editing first, then closes. Focus stays inside and goes back to where it was.

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Archive, ArchiveRestore, Check, Copy, MessageSquareQuote, MessageSquareShare, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { fetchContent, fetchDetail, updateEntity, type Entity, type EntityDetail, type EntityEdit } from "../history/api";
import { authorLabel } from "../history/Detail";
import { entityDate, fieldLabel, fieldValue, kindColor, kindLabel } from "../history/format";
import { KindIcon } from "./kindIcons";
import { RichText } from "./RichText";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";
import "./TerminalWidget.css";

const FOCUSABLE = "button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex='-1'])";
const TITLE_MAX = 200;
const SUMMARY_MAX = 2000;
const CONTENT_MAX = 100_000;
const MIN_ROWS = 3;
const MAX_ROWS = 18;
const COPIED_MS = 1500;

type Part = "title" | "summary" | "content";

const STATUS_NOTE: Record<string, string> = { done: "Atendido", archived: "Archivado", superseded: "Reemplazada" };

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The edit that saves `value` as `part`, or null when nothing changed. */
export function editOf(part: Part, value: string, entity: Entity, content: string | null): EntityEdit | null {
  if (part === "title") return value.trim() === entity.title ? null : { title: value.trim() };
  if (part === "summary") return value.trim() === entity.summary.trim() ? null : { summary: value.trim() };
  const text = value.trim() === "" ? null : value;
  return text === content || (text === null && !content) ? null : { content: text };
}

function rowsFor(value: string): number {
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, value.split("\n").length + 1));
}

/** A part shown as it reads, which a double click or its pencil turns into a field. */
function Editable({ label, empty, filled, onEdit, children }: {
  label: string; empty: string; filled: boolean; onEdit: () => void; children: ReactNode;
}) {
  return (
    <div className={`em-part${filled ? "" : " em-part-empty"}`} onDoubleClick={onEdit}>
      {filled ? children : <button type="button" className="em-add" onClick={onEdit}>{empty}</button>}
      {filled && (
        <button type="button" className="em-pencil" aria-label={`Editar ${label}`} title={`Editar ${label} (doble clic)`} onClick={onEdit}>
          <Pencil size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function EntityModal({ entity, status, onStatus, onDelete, onRetake, onSeeOrigin, extra, extraTools, onClose }: {
  entity: Entity;
  /** The status shown (the one just chosen, before the server's list catches up). */
  status: string;
  onStatus: (status: string) => void;
  onDelete: () => void;
  /** Types the item into the terminal for Claude to pick up; absent when there is no terminal to type in. */
  onRetake?: () => void;
  /** Present when the item knows where in the conversation it was said. */
  onSeeOrigin?: () => void;
  /** More to read under the item's own text (what it is connected to, a question to answer). */
  extra?: ReactNode;
  /** More buttons at the start of the header's tools. */
  extraTools?: ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ part: Part; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** Esc was pressed: the blur that follows must not save. */
  const cancelled = useRef(false);

  const load = useCallback(async (alive: () => boolean) => {
    try {
      const d = await fetchDetail(entity.id);
      const text = d.content_chars > 0 ? (await fetchContent(entity.id)).content : null;
      if (alive()) { setDetail(d); setContent(text); setLoadError(null); }
    } catch (e) {
      if (alive()) setLoadError(errorText(e));
    }
  }, [entity.id]);

  useEffect(() => {
    let alive = true;
    void load(() => alive);
    return () => { alive = false; };
  }, [load, entity.title, entity.summary]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => before?.focus?.();
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const current = detail?.entity ?? entity;

  const startEditing = (part: Part) => {
    if (saving || !detail) return;
    cancelled.current = false;
    setSaveError(null);
    setEditing({ part, value: part === "title" ? current.title : part === "summary" ? current.summary : (content ?? "") });
  };

  const stopEditing = () => {
    // The field goes away now; the blur that may follow is not a request to save again.
    cancelled.current = true;
    setEditing(null);
    setSaveError(null);
    dialog.current?.focus();
  };

  const save = async () => {
    if (!editing || saving) return;
    if (editing.part === "title" && editing.value.trim() === "") { setSaveError("El título no puede quedar vacío."); return; }
    const edit = editOf(editing.part, editing.value, current, content);
    if (!edit) { stopEditing(); return; }
    setSaving(true);
    setSaveError(null);
    try {
      await updateEntity(current.id, edit);
      await load(() => true);
      stopEditing();
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const onFieldKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelled.current = true;
      stopEditing();
    } else if (e.key === "Enter" && (editing?.part === "title" ? !e.shiftKey : e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void save();
    }
  };

  const onFieldBlur = () => {
    if (cancelled.current) { cancelled.current = false; return; }
    void save();
  };

  const copy = () => {
    const text = [`# ${current.title}`, current.summary, content ?? ""].filter(Boolean).join("\n\n");
    navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(e => setSaveError(`No pude copiar: ${errorText(e)}`));
  };

  const toggleDone = () => onStatus(status === "done" ? "active" : "done");
  const toggleArchive = () => onStatus(status === "archived" ? "active" : "archived");

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation(); // the terminal underneath must not see these keys
    if (e.key === "Escape") {
      e.preventDefault();
      if (!saving) onClose();
      return;
    }
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (!typing && !editing && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "d") { e.preventDefault(); toggleDone(); return; }
      if (key === "a") { e.preventDefault(); toggleArchive(); return; }
      if (key === "e") { e.preventDefault(); startEditing("content"); return; }
      if (key === "r" && onRetake) { e.preventDefault(); onRetake(); return; }
      if (key === "v" && onSeeOrigin) { e.preventDefault(); onSeeOrigin(); return; }
      if (e.key === "Delete") { e.preventDefault(); onDelete(); return; }
    }
    if (e.key !== "Tab" || !dialog.current) return;
    const focusable = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { e.preventDefault(); first.focus(); }
  };

  const fields = Object.entries(detail?.fields ?? {})
    .map(([key, value]) => [key, fieldValue(value)] as const)
    .filter(([, value]) => value !== "");
  const meta = detail
    ? [
      `Guardado por ${authorLabel(detail.entity.created_by_name, detail.entity.created_by)}`,
      entityDate(current) || null,
      current.confirmation === "suggested" ? "sin confirmar" : null,
    ].filter(Boolean).join(" · ")
    : "";

  const field = (part: Part) => {
    if (!editing || editing.part !== part) return null;
    const common = {
      value: editing.value,
      autoFocus: true,
      disabled: saving,
      onChange: (e: { target: { value: string } }) => setEditing({ part, value: e.target.value }),
      onKeyDown: onFieldKeyDown,
      onBlur: onFieldBlur,
    };
    return (
      <div className="em-editing">
        {part === "title"
          ? <input {...common} className="em-input em-input-title" aria-label="Título" maxLength={TITLE_MAX} />
          : <textarea {...common} className="em-input" aria-label={part === "summary" ? "Resumen" : "Texto completo (markdown)"}
              rows={rowsFor(editing.value)} maxLength={part === "summary" ? SUMMARY_MAX : CONTENT_MAX} />}
        <p className="em-hint">
          {saving ? "Guardando…" : part === "title" ? "Enter guarda · Esc cancela" : "Ctrl+Enter guarda · Esc cancela · markdown"}
        </p>
      </div>
    );
  };

  const closedNote = STATUS_NOTE[status];

  return createPortal(
    <div className="cv-root em-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div
        ref={dialog} className="em-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="em-head">
          <span className="em-kind" style={{ color: kindColor(current.kind) }}>
            <KindIcon kind={current.kind} /> {kindLabel(current.kind, current.subtype)}
            {closedNote && <span className="em-state">{closedNote}</span>}
          </span>
          <div className="em-tools">
            {extraTools}
            {onSeeOrigin && (
              <button type="button" className="em-tool" onClick={onSeeOrigin} title="Ir al mensaje de la conversación donde se dijo (V)">
                <MessageSquareQuote size={14} aria-hidden="true" /> Ver dónde se dijo
              </button>
            )}
            {onRetake && (
              <button type="button" className="em-tool em-tool-main" onClick={onRetake} title="Escribirlo en la terminal para que Claude lo retome (R)">
                <MessageSquareShare size={14} aria-hidden="true" /> Retomar en Claude
              </button>
            )}
            <button type="button" className={`em-tool${onRetake || status === "done" ? "" : " em-tool-main"}`} onClick={toggleDone}
              title={status === "done" ? "Reabrir (D)" : "Marcar como atendido (D)"}>
              {status === "done" ? <RotateCcw size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
              {status === "done" ? "Reabrir" : "Atendido"}
            </button>
            <button type="button" className="em-tool" onClick={toggleArchive} title={status === "archived" ? "Desarchivar (A)" : "Archivar (A)"}>
              {status === "archived" ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
              {status === "archived" ? "Desarchivar" : "Archivar"}
            </button>
            <button type="button" className="em-tool em-tool-danger" onClick={onDelete} title="Eliminar (Supr)">
              <Trash2 size={14} aria-hidden="true" /> Eliminar
            </button>
            <span className="em-sep" aria-hidden="true" />
            <button type="button" className="em-icon" onClick={copy} aria-label={copied ? "Copiado" : "Copiar como markdown"} title="Copiar como markdown">
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            </button>
            <button type="button" className="em-icon" aria-label="Cerrar" title="Cerrar (Esc)" onClick={onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="em-body">
          {field("title") ?? (
            <Editable label="el título" empty="" filled onEdit={() => startEditing("title")}>
              <h2 id={titleId} className={`em-title${status === "done" ? " em-title-done" : ""}`}>{current.title}</h2>
            </Editable>
          )}
          {meta && <p className="cv-muted em-meta">{meta}</p>}
          {loadError && !detail && <p className="cv-error">No pude leer el detalle: {loadError}</p>}
          {saveError && <p className="cv-error" role="alert">{saveError}</p>}
          {field("summary") ?? (
            <Editable label="el resumen" empty="+ Añadir un resumen" filled={current.summary.trim() !== ""} onEdit={() => startEditing("summary")}>
              <div className="em-summary"><RichText text={current.summary} /></div>
            </Editable>
          )}
          {field("content") ?? (
            <Editable label="el texto" empty="+ Añadir el texto completo" filled={Boolean(content)} onEdit={() => startEditing("content")}>
              <div className="em-content"><RichText text={content ?? ""} /></div>
            </Editable>
          )}
          {extra}
          {fields.length > 0 && (
            <dl className="em-fields">
              {fields.map(([key, value]) => (
                <div key={key}><dt>{fieldLabel(key)}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          )}
        </div>
        <footer className="em-foot">Doble clic para editar · {onRetake && "R retomar en Claude · "}{onSeeOrigin && "V ver dónde se dijo · "}D atendido · A archivar · Supr eliminar · Esc cerrar</footer>
      </div>
    </div>,
    document.body,
  );
}
