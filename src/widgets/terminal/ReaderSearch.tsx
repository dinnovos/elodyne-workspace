// Searching the conversation from the reader: a box, and under it the messages that have every word,
// each with the words around the match. Picking one takes the reader to that message.

import { useEffect, useState, type KeyboardEvent, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { dayLabel, localDay, localTime } from "../history/format";
import { markMatches } from "./searchMarks";
import { SEARCH_MAX_CHARS, searchMessages, type MessageHit, type SearchResults } from "./transcriptApi";

/** A search shorter than this would match nearly everything. */
export const MIN_QUERY_CHARS = 2;
/** Wait for the person to stop typing before asking the server. */
export const SEARCH_DEBOUNCE_MS = 300;

export type SearchState =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "done"; results: SearchResults }
  | { status: "error"; error: string };

export interface MessageSearch {
  query: string;
  setQuery: (query: string) => void;
  state: SearchState;
}

/** The search of one conversation: it starts over when the conversation changes. */
export function useMessageSearch(projectId: string, session: string): MessageSearch {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "idle" });

  useEffect(() => { setQuery(""); }, [projectId, session]);

  useEffect(() => {
    const text = query.trim();
    if ([...text].length < MIN_QUERY_CHARS) {
      setState({ status: "idle" });
      return;
    }
    let alive = true;
    setState({ status: "searching" });
    const timer = window.setTimeout(() => {
      searchMessages(projectId, session, text)
        .then(results => { if (alive) setState({ status: "done", results }); })
        .catch(e => { if (alive) setState({ status: "error", error: e instanceof Error ? e.message : String(e) }); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [query, projectId, session]);

  return { query, setQuery, state };
}

/** "16:47" for today, "4 dic" for another day. */
function whenOf(at: string | null): string {
  if (!at) return "";
  const day = localDay(at);
  return day === localDay(new Date().toISOString()) ? localTime(at) : dayLabel(day).split(" ").slice(1).join(" ");
}

export function SearchBox({ search, inputRef, onOpen, onClose, onSubmit, onDown }: {
  search: MessageSearch;
  inputRef: RefObject<HTMLInputElement>;
  /** The person is typing or came back to the box: show the results. */
  onOpen: () => void;
  /** Esc with the results showing: hide them (a second Esc clears the search). */
  onClose: () => boolean;
  onSubmit: () => void;
  onDown: () => void;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      if (onClose()) { e.preventDefault(); e.stopPropagation(); return; }
      if (search.query) { e.preventDefault(); e.stopPropagation(); search.setQuery(""); }
    } else if (e.key === "Enter") {
      e.preventDefault();
      onSubmit();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      onDown();
    }
  };
  return (
    <div className="rd-search" role="search">
      <Search size={14} aria-hidden="true" />
      <input
        ref={inputRef} type="text" value={search.query} maxLength={SEARCH_MAX_CHARS} spellCheck={false} autoComplete="off"
        placeholder="Buscar en la conversación" aria-label="Buscar en la conversación"
        onChange={e => { search.setQuery(e.target.value); onOpen(); }} onFocus={onOpen} onKeyDown={onKeyDown}
      />
      {search.query && (
        <button type="button" className="rd-search-clear" aria-label="Borrar la búsqueda" title="Borrar la búsqueda (Esc)"
          onClick={() => { search.setQuery(""); inputRef.current?.focus(); }}>
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function Hit({ hit, query, onPick }: { hit: MessageHit; query: string; onPick: (hit: MessageHit) => void }) {
  const when = whenOf(hit.at);
  return (
    <li>
      <button type="button" className="rd-found" onClick={() => onPick(hit)}>
        <span className="rd-found-head">
          <span className="rd-found-who">{hit.role === "user" ? "Tú" : "Claude"}</span>
          {when && <time dateTime={hit.at ?? undefined}>{when}</time>}
        </span>
        <span className="rd-found-text">
          {markMatches(hit.snippet, query).map((piece, i) => (piece.match ? <mark key={i}>{piece.text}</mark> : piece.text))}
        </span>
      </button>
    </li>
  );
}

export function SearchResultsPanel({ search, onPick, listRef }: {
  search: MessageSearch;
  onPick: (hit: MessageHit) => void;
  listRef: RefObject<HTMLDivElement>;
}) {
  const { state, query } = search;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".rd-found")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at === -1) return;
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))].focus();
  };
  return (
    <div className="rd-results" ref={listRef} onKeyDown={onKeyDown}>
      {state.status === "searching" && <p className="cv-muted" role="status">Buscando…</p>}
      {state.status === "error" && <p className="cv-error" role="alert">No pude buscar: {state.error}</p>}
      {state.status === "done" && (
        state.results.items.length === 0
          ? <p className="cv-muted" role="status">Ningún mensaje tiene «{query.trim()}».</p>
          : (
            <>
              <p className="cv-muted rd-results-count" role="status">
                {state.results.items.length} {state.results.items.length === 1 ? "resultado" : "resultados"}
                {state.results.truncated ? " · los más relevantes; escribe más para acotar" : ""}
              </p>
              <ul>{state.results.items.map(hit => <Hit key={hit.seq} hit={hit} query={query} onPick={onPick} />)}</ul>
            </>
          )
      )}
    </div>
  );
}
