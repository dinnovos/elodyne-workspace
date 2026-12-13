// Search for any entity to open it: a person, a component, a lesson, a decision... Where the
// timeline only has what happened, this finds everything by name (or alias, email, summary, and
// the words inside its text). Nothing typed lists what changed last, to browse. Everything shown is
// plain text.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { searchEntities, type Entity } from "./api";
import { entityDate, kindColor, kindLabel } from "./format";

const DEBOUNCE_MS = 300;
const KINDS: { key: string | null; label: string }[] = [
  { key: null, label: "Todo" },
  { key: "person", label: "Personas" },
  { key: "component", label: "Componentes" },
  { key: "lesson", label: "Lecciones" },
];
const EXCERPT = 90;

interface Found {
  items: Entity[];
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

/** What `text` and `kind` find. Typing settles first; an answer that arrives after a newer search
 *  is thrown away. */
export function useEntitySearch(projectId: string, text: string, kind: string | null): Found {
  const [found, setFound] = useState<Found>({ items: [], truncated: false, loading: true, error: null });
  const sequence = useRef(0);

  useEffect(() => {
    const mine = ++sequence.current;
    setFound(f => ({ ...f, loading: true, error: null }));
    const timer = window.setTimeout(() => {
      searchEntities(projectId, text, kind)
        .then(r => { if (mine === sequence.current) setFound({ items: r.items, truncated: r.truncated, loading: false, error: null }); })
        .catch(e => {
          if (mine === sequence.current) setFound(f => ({ ...f, loading: false, error: e instanceof Error ? e.message : String(e) }));
        });
    }, text.trim() ? DEBOUNCE_MS : 0);
    return () => {
      window.clearTimeout(timer);
      sequence.current += 1;
    };
  }, [projectId, text, kind]);

  return found;
}

function subtitle(e: Entity): string {
  if (e.occurred_at) return entityDate(e);
  const summary = e.summary.trim().replace(/\s+/g, " ");
  return summary.length > EXCERPT ? `${summary.slice(0, EXCERPT)}…` : summary;
}

interface Props {
  projectId: string;
  onPick: (entityId: string) => void;
  /** Leaves the search without choosing (there is something else to go back to). */
  onClose?: () => void;
}

export function EntitySearch({ projectId, onPick, onClose }: Props) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<string | null>(null);
  const { items, truncated, loading, error } = useEntitySearch(projectId, text, kind);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && items[0] && !loading) onPick(items[0].id);
    if (e.key === "Escape" && onClose) onClose();
  };

  const status = loading ? "Buscando…" : `${items.length} ${items.length === 1 ? "resultado" : "resultados"}`;

  return (
    <div className="hw-search-panel">
      <div className="hw-search-head">
        <label className="hw-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
          </svg>
          <span className="hw-sr">Buscar una persona, un componente, una lección…</span>
          <input
            type="search"
            autoFocus
            value={text}
            placeholder="Buscar una persona, un componente, una lección…"
            onChange={e => setText(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </label>
        {onClose && <button type="button" className="hw-ghost hw-bordered" onClick={onClose}>Cancelar</button>}
      </div>

      <div className="hw-filters hw-search-filters" role="group" aria-label="Tipo de cosa">
        {KINDS.map(k => (
          <button
            key={k.label}
            type="button"
            aria-pressed={kind === k.key}
            className={`hw-chip${kind === k.key ? " on" : ""}`}
            onClick={() => setKind(k.key)}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div className="hw-sr" role="status" aria-live="polite">{status}</div>

      {error && <p className="hw-note hw-error">No pude buscar: {error}</p>}
      {loading && items.length === 0 && !error && <p className="hw-empty">Buscando…</p>}
      {!loading && !error && items.length === 0 && (
        <p className="hw-empty">
          {text.trim() ? `No encontré nada con «${text.trim()}».` : "Todavía no hay nada de este tipo."}
        </p>
      )}
      <ul className="hw-results">
        {items.map(e => (
          <li key={e.id}>
            <button type="button" className="hw-result" onClick={() => onPick(e.id)}>
              <span className="hw-kind" style={{ color: kindColor(e.kind) }}>{kindLabel(e.kind, e.subtype)}</span>
              <span className="hw-result-title">{e.title}</span>
              <span className="hw-result-sub hw-muted">{subtitle(e)}</span>
            </button>
          </li>
        ))}
      </ul>
      {truncated && <p className="hw-note">Hay más: escribe algo más para afinar.</p>}
      {items.length > 0 && <p className="hw-note">Enter abre el primero.</p>}
    </div>
  );
}
