// One saved item in full, over the terminal: its text as markdown, who saved it and when, its own
// fields. It can be reworded here (title, summary, text, state); the kind never changes.
// Esc leaves editing first, then closes. Focus stays inside and goes back to where it was.

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Pencil, X } from "lucide-react";
import {
  fetchContent, fetchDetail, updateEntity, type Entity, type EntityDetail, type EntityEdit,
} from "../history/api";
import { authorLabel } from "../history/Detail";
import { entityDate, fieldLabel, fieldValue, kindColor, kindLabel } from "../history/format";
import { KindIcon } from "./kindIcons";
import { RichText } from "./RichText";

const STATUSES: { value: string; label: string }[] = [
  { value: "active", label: "Activa" },
  { value: "superseded", label: "Reemplazada" },
  { value: "archived", label: "Archivada" },
];
const FOCUSABLE = "button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex='-1'])";

interface Draft { title: string; summary: string; content: string; status: string }

function draftOf(entity: Entity, content: string | null): Draft {
  return { title: entity.title, summary: entity.summary, content: content ?? "", status: entity.status };
}

/** Only what the person changed, so nothing else is rewritten. */
function changes(entity: Entity, content: string | null, draft: Draft): EntityEdit {
  const edit: EntityEdit = {};
  if (draft.title.trim() !== entity.title) edit.title = draft.title.trim();
  if (draft.summary !== entity.summary) edit.summary = draft.summary;
  if (draft.content !== (content ?? "")) edit.content = draft.content.trim() === "" ? null : draft.content;
  if (draft.status !== entity.status) edit.status = draft.status;
  return edit;
}

export function EntityModal({ entity, onClose }: { entity: Entity; onClose: () => void }) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async (alive: () => boolean) => {
    try {
      const d = await fetchDetail(entity.id);
      const text = d.content_chars > 0 ? (await fetchContent(entity.id)).content : null;
      if (alive()) { setDetail(d); setContent(text); setLoadError(null); }
    } catch (e) {
      if (alive()) setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [entity.id]);

  useEffect(() => {
    let alive = true;
    void load(() => alive);
    return () => { alive = false; };
  }, [load, entity.title, entity.summary, entity.status]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => before?.focus?.();
  }, []);

  const current = detail?.entity ?? entity;
  const editing = draft !== null;

  // Switching between reading and editing removes the button that had the focus: put it back inside
  // the dialog, or Esc and Tab would act on the page underneath.
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current !== editing) {
      wasEditing.current = editing;
      dialog.current?.querySelector<HTMLElement>(editing ? "input" : FOCUSABLE)?.focus();
    }
  }, [editing]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation(); // the terminal underneath must not see these keys
    if (e.key === "Escape") {
      e.preventDefault();
      if (editing && !saving) { setDraft(null); setSaveError(null); } else if (!saving) onClose();
      return;
    }
    if (e.key !== "Tab" || !dialog.current) return;
    const focusable = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const save = async () => {
    if (!draft || saving) return;
    if (draft.title.trim() === "") { setSaveError("El título no puede quedar vacío."); return; }
    const edit = changes(current, content, draft);
    if (Object.keys(edit).length === 0) { setDraft(null); return; }
    setSaving(true);
    setSaveError(null);
    try {
      await updateEntity(current.id, edit);
      await load(() => true);
      setDraft(null);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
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

  return createPortal(
    <div className="cv-root em-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div
        ref={dialog} className="em-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={onKeyDown}
      >
        <header className="em-head">
          <span className="em-kind" style={{ color: kindColor(current.kind) }}>
            <KindIcon kind={current.kind} /> {kindLabel(current.kind, current.subtype)}
          </span>
          <div className="em-head-actions">
            {!editing && detail && (
              <button type="button" className="tw-panel-btn tb-kind-btn" onClick={() => setDraft(draftOf(current, content))}>
                <Pencil size={13} aria-hidden="true" /> Editar
              </button>
            )}
            <button type="button" className="tw-panel-btn tb-kind-btn" aria-label="Cerrar" onClick={onClose}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>

        {editing && draft ? (
          <div className="em-form">
            <label className="em-field">Título
              <input value={draft.title} maxLength={200} onChange={e => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label className="em-field">Resumen
              <textarea rows={3} value={draft.summary} maxLength={2000} onChange={e => setDraft({ ...draft, summary: e.target.value })} />
            </label>
            <label className="em-field">Texto completo (markdown)
              <textarea rows={10} value={draft.content} maxLength={100000} onChange={e => setDraft({ ...draft, content: e.target.value })} />
            </label>
            <label className="em-field">Estado
              <select value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value })}>
                {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
            {saveError && <p className="cv-error" role="alert">{saveError}</p>}
            <div className="em-form-actions">
              <button type="button" className="tw-panel-btn" disabled={saving} onClick={() => { setDraft(null); setSaveError(null); }}>Cancelar</button>
              <button type="button" className="tw-panel-btn em-primary" disabled={saving} onClick={() => void save()}>
                {saving ? "Guardando…" : "Guardar cambios"}
              </button>
            </div>
          </div>
        ) : (
          <div className="em-body">
            <h2 id={titleId} className="em-title">{current.title}</h2>
            {meta && <p className="cv-muted em-meta">{meta}</p>}
            {loadError && !detail && <p className="cv-error">No pude leer el detalle: {loadError}</p>}
            {current.summary && <div className="em-summary"><RichText text={current.summary} /></div>}
            {content && <RichText text={content} />}
            {fields.length > 0 && (
              <dl className="em-fields">
                {fields.map(([key, value]) => (
                  <div key={key}><dt>{fieldLabel(key)}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
