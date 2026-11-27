// One item of the inbox: what Claude was unsure about, what it is about, where it would go, and
// the two things the user can do. Everything shown is plain text: it comes from what Claude read
// (meetings, emails), so it is never interpreted as markup.

import { useState } from "react";
import type { ComponentRef, ReviewItem } from "./api";
import { entityDate, kindColor, kindLabel } from "../history/format";
import { timeAgo } from "./format";

interface Props {
  item: ReviewItem;
  /** The project's components, to choose another one. */
  components: ComponentRef[];
  busy: boolean;
  error?: string;
  /** Accepts; the components are the ones left selected (none: it is only confirmed). */
  onAccept: (componentIds: string[]) => void;
  onDismiss: () => void;
}

const STALE_TEXT = {
  gone: "Lo que Claude guardó ya no existe.",
  confirmed: "Ya está confirmado en otro sitio: no queda nada por decidir.",
} as const;

export function ReviewCard({ item, components, busy, error, onAccept, onDismiss }: Props) {
  const suggested = item.suggested_components;
  const [extra, setExtra] = useState<ComponentRef[]>([]);
  const [chosen, setChosen] = useState<string[]>(() => suggested.map(c => c.id));

  const e = item.entity;
  const shown = [...suggested, ...extra];
  const others = components.filter(c => !shown.some(s => s.id === c.id));
  const rationale = typeof e?.fields?.rationale === "string" ? e.fields.rationale : null;
  const why = rationale ?? (e?.summary || null);
  const source = typeof e?.origin?.ref === "string" ? e.origin.ref : null;
  const titleId = `rv-title-${item.id}`;

  const toggle = (id: string) => setChosen(c => (c.includes(id) ? c.filter(x => x !== id) : [...c, id]));
  const addOther = (id: string) => {
    const component = components.find(c => c.id === id);
    if (!component) return;
    setExtra(x => [...x, component]);
    setChosen(c => [...c, id]);
  };

  return (
    <article className="rv-card" aria-labelledby={titleId}>
      <header className="rv-card-head">
        <p className="rv-question" id={titleId}>{item.title}</p>
        <span className="rv-meta">{item.created_by_name ?? item.created_by} · {timeAgo(item.created_at)}</span>
      </header>

      {e ? (
        <div className="rv-entity">
          <span className="rv-kind" style={{ color: kindColor(e.kind) }}>{kindLabel(e.kind, e.subtype)}</span>
          <strong className="rv-entity-title">{e.title}</strong>
          {why && <p className="rv-why"><span className="rv-muted">{rationale ? "Por qué:" : "Resumen:"} </span>{why}</p>}
          <p className="rv-when rv-muted">{entityDate(e)}{source ? ` · de ${source}` : ""}</p>
        </div>
      ) : item.detail ? (
        <p className="rv-why">{item.detail}</p>
      ) : null}

      {item.stale ? (
        <>
          <p className="rv-stale" role="note">{STALE_TEXT[item.stale]}</p>
          <div className="rv-actions">
            <button type="button" className="rv-btn" disabled={busy} onClick={onDismiss}>Quitar de la lista</button>
          </div>
        </>
      ) : (
        <>
          {item.kind === "placement" && (
            <div className="rv-components">
              <span className="rv-label" id={`rv-comp-${item.id}`}>Componente</span>
              <div className="rv-chips" role="group" aria-labelledby={`rv-comp-${item.id}`}>
                {shown.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    className={`rv-chip${chosen.includes(c.id) ? " on" : ""}`}
                    aria-pressed={chosen.includes(c.id)}
                    onClick={() => toggle(c.id)}
                  >
                    {c.title}
                  </button>
                ))}
                {shown.length === 0 && <span className="rv-muted">Claude no sugirió ninguno.</span>}
              </div>
              {others.length > 0 && (
                <select
                  className="rv-select"
                  aria-label="Añadir otro componente"
                  value=""
                  onChange={ev => addOther(ev.target.value)}
                >
                  <option value="">Añadir otro componente…</option>
                  {others.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select>
              )}
              {chosen.length === 0 && shown.length > 0 && (
                <span className="rv-muted rv-hint">Sin componente: aceptar solo lo confirma.</span>
              )}
            </div>
          )}
          <div className="rv-actions">
            <button type="button" className="rv-btn rv-btn-primary" disabled={busy} onClick={() => onAccept(chosen)}>Aceptar</button>
            <button type="button" className="rv-btn" disabled={busy} onClick={onDismiss}>Descartar</button>
          </div>
        </>
      )}
      {error && <p className="rv-error" role="alert">{error}</p>}
    </article>
  );
}
