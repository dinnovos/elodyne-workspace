// A search box inside the graph: type part of a title and pick a result, and the camera flies to it.
// It looks only among the nodes already read, so it answers as you type. A combobox: the arrow keys
// move through the results, Enter picks, Escape clears.

import { useId, useMemo, useState, type RefObject } from "react";
import { kindColor, kindLabel } from "./format";
import { searchNodes } from "./graph/explore";
import type { GraphIndex } from "./graph/model";

interface Props {
  index: GraphIndex;
  inputRef: RefObject<HTMLInputElement>;
  onPick: (id: string) => void;
  /** The search is over (a pick, or Escape on an empty box): the keyboard goes back to the graph. */
  onLeave: () => void;
}

export function GraphSearch({ index, inputRef, onPick, onLeave }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const results = useMemo(() => searchNodes(index, query), [index, query]);
  const open = query.trim() !== "";
  const hasResults = open && results.length > 0;
  // A refresh can leave fewer results than the highlighted position.
  const current = Math.min(active, Math.max(0, results.length - 1));
  const optionId = (i: number) => `${listId}-${i}`;

  const close = () => { setQuery(""); setActive(0); };

  const pick = (id: string) => {
    close();
    onPick(id);
    onLeave();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (results.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(() => (current + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = results[current];
      if (chosen) pick(chosen.id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (open) close(); else onLeave();
    }
  };

  return (
    <div className="hw-g-search">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Buscar en el grafo"
        aria-expanded={hasResults}
        aria-controls={hasResults ? listId : undefined}
        aria-activedescendant={hasResults ? optionId(current) : undefined}
        aria-autocomplete="list"
        placeholder="Ir a… (/)"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={e => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={onKeyDown}
      />
      {hasResults && (
        <ul id={listId} role="listbox" aria-label="Resultados" className="hw-g-results">
          {results.map((entity, i) => (
            <li
              key={entity.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              className={i === current ? "on" : ""}
              // The box keeps the focus: a click on a result must not take it away before it is picked.
              onMouseDown={e => { e.preventDefault(); pick(entity.id); }}
              onMouseEnter={() => setActive(i)}
            >
              <i aria-hidden="true" style={{ "--k": kindColor(entity.kind) } as React.CSSProperties} />
              <span>{entity.title}</span>
              <em>{kindLabel(entity.kind, entity.subtype)}</em>
            </li>
          ))}
        </ul>
      )}
      {open && results.length === 0 && <div className="hw-g-results none">Nada con ese nombre en este grafo.</div>}
      <span className="hw-sr" role="status">
        {open ? (results.length === 0 ? "Sin resultados." : `${results.length} ${results.length === 1 ? "resultado" : "resultados"}.`) : ""}
      </span>
    </div>
  );
}
