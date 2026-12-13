// Search the project's memory from the terminal and point Claude at what is found. Picking an item types a
// one-line pointer at the prompt (`mentionPrompt`: kind and id only) and never presses Enter, like every other
// way of handing Claude something from Elodyne. It finds what the History search finds (decisions, people,
// components, lessons...); everything shown is plain text. ↑/↓ move, Enter picks, Esc closes.

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { useEntitySearch } from "../history/EntitySearch";
import type { Entity } from "../history/api";
import { kindColor, kindLabel } from "../history/format";
import { RETAKE_NOT_CONNECTED_NOTE } from "./retake";

/** Most results shown: it is a way to point at something, not to browse. */
const MAX_RESULTS = 8;

export function MemoryPicker({ projectId, onPick, onClose }: {
  projectId: string;
  /** Types the pointer at the terminal's prompt; false when it could not (not connected). */
  onPick: (entity: Entity) => boolean;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const found = useEntitySearch(projectId, text, null);
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const shown = found.items.slice(0, MAX_RESULTS);
  const current = Math.min(active, Math.max(shown.length - 1, 0));

  const pick = (entity: Entity) => {
    if (onPick(entity)) onClose();
    else setProblem(RETAKE_NOT_CONNECTED_NOTE);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === "ArrowDown" && shown.length > 0) { e.preventDefault(); setActive((current + 1) % shown.length); }
    else if (e.key === "ArrowUp" && shown.length > 0) { e.preventDefault(); setActive((current - 1 + shown.length) % shown.length); }
    else if (e.key === "Enter" && shown[current]) { e.preventDefault(); pick(shown[current]); }
  };

  return (
    <div className="mp-root" role="dialog" aria-label="Buscar en la memoria del proyecto">
      <label className="mp-field">
        <Search size={14} aria-hidden="true" />
        <input
          ref={input} autoFocus type="text" value={text} placeholder="Buscar decisiones, personas, componentes…"
          role="combobox" aria-expanded={shown.length > 0} aria-controls={list} aria-activedescendant={shown[current] ? `${list}-${current}` : undefined}
          aria-label="Buscar en la memoria" onChange={e => { setText(e.target.value); setActive(0); setProblem(null); }} onKeyDown={onKeyDown}
        />
      </label>
      {found.error && <p className="mp-note mp-error" role="alert">No pude buscar: {found.error}</p>}
      {problem && <p className="mp-note mp-error" role="alert">{problem}</p>}
      {!found.loading && !found.error && shown.length === 0 && (
        <p className="mp-note">{text.trim() ? "No encontré nada con eso." : "Todavía no hay nada guardado en este proyecto."}</p>
      )}
      <ul className="mp-list" id={list} role="listbox" aria-label="Resultados">
        {shown.map((entity, i) => (
          <li key={entity.id} id={`${list}-${i}`} role="option" aria-selected={i === current} className={`mp-item${i === current ? " on" : ""}`}
            onMouseEnter={() => setActive(i)} onMouseDown={e => e.preventDefault()} onClick={() => pick(entity)}>
            <i style={{ background: kindColor(entity.kind) }} aria-hidden="true" />
            <span className="mp-title">{entity.title}</span>
            <em>{kindLabel(entity.kind, entity.subtype)}</em>
          </li>
        ))}
      </ul>
      <p className="mp-hint">Enter lo escribe en la terminal sin enviarlo.</p>
    </div>
  );
}
