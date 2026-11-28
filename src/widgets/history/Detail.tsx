// The detail of one entity, under the relations: where it was saved and by whom, its own fields, how
// a person is known, where a component lives, the latest commits of either, and its full text on
// request. Everything is plain text: it comes from what Claude read (meetings, emails, documents).

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchContent, fetchDetail, type EntityDetail } from "./api";
import { fieldLabel, fieldValue, shortSha, timeAgo } from "./format";

const LIVE_RESOURCES = new Set(["memory", "*"]);
const DEBOUNCE_MS = 800;

/** The detail of an entity, kept current: read again when the memory changes, once the changes
 *  pause. An answer that arrives after a newer one is thrown away. */
function useDetail(id: string): { detail: EntityDetail | null; error: string | null } {
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const read = useCallback(() => {
    const mine = ++sequence.current;
    fetchDetail(id)
      .then(d => { if (mine === sequence.current) { setDetail(d); setError(null); } })
      .catch(e => { if (mine === sequence.current) setError(e instanceof Error ? e.message : String(e)); });
  }, [id]);

  useEffect(() => {
    setDetail(null);
    setError(null);
    read();
    let timer: number | undefined;
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource ?? "*";
      if (!LIVE_RESOURCES.has(resource)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(read, DEBOUNCE_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      sequence.current += 1; // nothing that is still on its way is shown
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [id, read]);

  return { detail, error };
}

/** Who saved something, for a person to read: the name if there is one, else what kind of author. */
export function authorLabel(name: string | null, by: string): string {
  if (name) return name;
  const kinds: Record<string, string> = { user: "ti", agent: "un agente", auto: "Elodyne" };
  return Object.prototype.hasOwnProperty.call(kinds, by) ? kinds[by] : by;
}

interface Props {
  id: string;
  /** Shows everything of a person in the timeline. */
  onShowPerson?: (personId: string) => void;
}

export function Detail({ id, onShowPerson }: Props) {
  const { detail, error } = useDetail(id);
  if (error && !detail) return <div className="hw-detail hw-note hw-error">No pude leer el detalle: {error}</div>;
  if (!detail) return <div className="hw-detail hw-muted">Cargando detalle…</div>;

  const e = detail.entity;
  const origin = typeof e.origin?.ref === "string" ? e.origin.ref : null;
  const meta = [
    `Guardado por ${authorLabel(e.created_by_name, e.created_by)} ${timeAgo(e.created_at)}`.trim(),
    detail.project_name ? `en ${detail.project_name}` : null,
    origin ? `de ${origin}` : null,
    e.confirmation === "suggested" ? "sin confirmar" : null,
  ].filter(Boolean).join(" · ");

  // The reason is already on the card in the middle.
  const fields = Object.entries(detail.fields)
    .filter(([key]) => key !== "rationale")
    .map(([key, value]) => [key, fieldValue(value)] as const)
    .filter(([, value]) => value !== "");
  const hasCommits = e.kind === "person" || e.kind === "component";

  return (
    <section className="hw-detail" aria-label="Detalle">
      <h3 className="hw-section-title">Detalle</h3>
      <p className="hw-detail-meta hw-muted">{meta}</p>

      {fields.length > 0 && (
        <dl className="hw-fields">
          {fields.map(([key, value]) => (
            <div key={key} className="hw-field">
              <dt>{fieldLabel(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {detail.person && (
        <div className="hw-detail-block">
          <div className="hw-group-label">Se le conoce como</div>
          {detail.person.is_self && <p className="hw-detail-line">Eres tú.</p>}
          {[...detail.person.emails, ...detail.person.aliases].length > 0
            ? <p className="hw-detail-line">{[...detail.person.emails, ...detail.person.aliases].join(", ")}</p>
            : <p className="hw-detail-line hw-muted">Sin correos ni alias todavía.</p>}
        </div>
      )}

      {detail.anchors && (
        <div className="hw-detail-block">
          <div className="hw-group-label">Vive en</div>
          {detail.anchors.length === 0 && <p className="hw-detail-line hw-muted">Sin carpetas todavía.</p>}
          {detail.anchors.map(a => (
            <p key={`${a.folder}:${a.glob}:${a.symbol ?? ""}`} className="hw-detail-line">
              <span className="hw-sha">{a.folder}</span> {a.glob}{a.symbol ? ` · ${a.symbol}` : ""}
            </p>
          ))}
        </div>
      )}

      {hasCommits && (
        <div className="hw-detail-block">
          <div className="hw-group-label">Últimos commits</div>
          {detail.commits.length === 0 && <p className="hw-detail-line hw-muted">Sin commits todavía.</p>}
          {detail.commits.map(c => (
            <p key={c.sha} className="hw-detail-line hw-detail-commit">
              <span className="hw-sha">{shortSha(c.sha)}</span>
              <span>{c.title}</span>
              <span className="hw-muted">{c.author} · {timeAgo(c.occurred_at)}</span>
            </p>
          ))}
          {e.kind === "person" && onShowPerson && (
            <button type="button" className="hw-link-button hw-detail-more" onClick={() => onShowPerson(e.id)}>
              Ver todo lo de {e.title} en la Historia
            </button>
          )}
        </div>
      )}

      {detail.content_chars > 0 && <FullText key={e.id} id={e.id} chars={detail.content_chars} />}
    </section>
  );
}

/** The full text of an entity, fetched only when asked for: it can be a whole meeting's minutes. */
function FullText({ id, chars }: { id: string; chars: number }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);

  const show = () => {
    setOpen(true);
    if (text !== null) return;
    const mine = ++sequence.current;
    setLoading(true);
    setError(null);
    fetchContent(id)
      .then(r => { if (mine === sequence.current) setText(r.content ?? ""); })
      .catch(e => { if (mine === sequence.current) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (mine === sequence.current) setLoading(false); });
  };

  useEffect(() => () => { sequence.current += 1; }, []);

  if (!open) {
    return (
      <button type="button" className="hw-small" onClick={show}>
        Ver texto completo ({chars.toLocaleString("es")} caracteres)
      </button>
    );
  }
  return (
    <div className="hw-detail-block">
      <button type="button" className="hw-small" onClick={() => setOpen(false)}>Ocultar texto</button>
      {loading && <p className="hw-detail-line hw-muted">Cargando…</p>}
      {error && (
        <p className="hw-detail-line hw-error" role="alert">
          No pude leer el texto: {error}{" "}
          <button type="button" className="hw-small" onClick={show}>Reintentar</button>
        </p>
      )}
      {text !== null && <pre className="hw-fulltext">{text}</pre>}
    </div>
  );
}
