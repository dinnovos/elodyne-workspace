import { useState, useEffect, useCallback, useRef } from "react";
import type { KnowledgeNode } from "../types";
import { NodeTypeIcon } from "../NodeTypeIcon";
import "./CommandPalette.css";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectNode: (id: string) => void;
  onCreateNode: (title: string) => Promise<void>;
  searchFn: (query: string) => Promise<KnowledgeNode[]>;
}

export function CommandPalette({
  isOpen,
  onClose,
  onSelectNode,
  onCreateNode,
  searchFn,
}: CommandPaletteProps) {
  const [query, setQuery]             = useState("");
  const [results, setResults]         = useState<KnowledgeNode[]>([]);
  const [cursor, setCursor]           = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isCreating, setIsCreating]   = useState(false);

  const inputRef    = useRef<HTMLInputElement>(null);
  const listRef     = useRef<HTMLUListElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showCreateOption =
    query.trim().length > 0 &&
    !results.some(n => n.title.toLowerCase() === query.trim().toLowerCase());

  const totalItems = results.length + (showCreateOption ? 1 : 0);

  // ── Search ─────────────────────────────────────────────────────────────────

  const runSearch = useCallback(async (q: string) => {
    setIsSearching(true);
    setSearchError(null);
    try {
      const nodes = await searchFn(q);
      setResults(nodes);
    } catch (err) {
      setSearchError((err as Error).message);
      setResults([]);
    } finally {
      setIsSearching(false);
    }
  }, [searchFn]);

  const handleQueryChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.slice(0, 200);
    setQuery(val);
    setCursor(0);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void runSearch(val), 150);
  }, [runSearch]);

  // ── Open / close lifecycle ─────────────────────────────────────────────────

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setCursor(0);
    setSearchError(null);
    setIsCreating(false);
    void runSearch("");
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cleanup debounce on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  // Reset cursor when results change
  useEffect(() => {
    setCursor(0);
  }, [results]);

  // Scroll selected item into view
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const selected = list.querySelector('[aria-selected="true"]') as HTMLElement | null;
    selected?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  // ── Create ─────────────────────────────────────────────────────────────────

  const handleCreate = useCallback(async () => {
    const title = query.trim();
    if (!title || isCreating) return;
    setIsCreating(true);
    try {
      await onCreateNode(title);
      setIsCreating(false);
      onClose();
    } catch (err) {
      setSearchError((err as Error).message);
      setIsCreating(false);
    }
  }, [query, isCreating, onCreateNode, onClose]);

  // ── Keyboard ───────────────────────────────────────────────────────────────

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setCursor(c => Math.min(c + 1, totalItems - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setCursor(c => Math.max(c - 1, 0));
        break;
      case "Enter":
        e.preventDefault();
        if (totalItems === 0) return;
        if (cursor < results.length) {
          onSelectNode(results[cursor].id);
        } else if (showCreateOption) {
          void handleCreate();
        }
        break;
      case "Escape":
        e.preventDefault();
        onClose();
        break;
    }
  }, [cursor, results, totalItems, showCreateOption, onSelectNode, onClose, handleCreate]);

  if (!isOpen) return null;

  return (
    <div
      className="cp-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Buscar nodos"
    >
      <div
        className="cp-panel"
        onClick={e => e.stopPropagation()}
      >
        {/* Input */}
        <div className="cp-input-row">
          <span className="cp-search-icon" aria-hidden="true">🔍</span>
          <input
            ref={inputRef}
            className="cp-input"
            type="text"
            value={query}
            onChange={handleQueryChange}
            onKeyDown={handleKeyDown}
            placeholder="Buscar nodos… (Esc para cerrar)"
            autoComplete="off"
            spellCheck={false}
            aria-label="Buscar nodos"
            aria-autocomplete="list"
            aria-controls="cp-results"
            aria-activedescendant={totalItems > 0 ? `cp-item-${cursor}` : undefined}
          />
          {isSearching && <span className="cp-spinner" aria-hidden="true" />}
        </div>

        {/* Error */}
        {searchError && (
          <div className="cp-error" role="alert">{searchError}</div>
        )}

        {/* Results */}
        <ul
          id="cp-results"
          ref={listRef}
          className="cp-results"
          role="listbox"
          aria-label="Resultados de búsqueda"
        >
          {results.map((node, i) => (
            <li
              key={node.id}
              id={`cp-item-${i}`}
              className={`cp-item${cursor === i ? " cp-item--selected" : ""}`}
              role="option"
              aria-selected={cursor === i}
              onClick={() => onSelectNode(node.id)}
              onMouseEnter={() => setCursor(i)}
            >
              <NodeTypeIcon type={node.node_type} />
              <span className="cp-item-title">{node.title}</span>
              <div className="cp-item-tags">
                {node.tags.slice(0, 3).map(tag => (
                  <span key={tag} className="cp-item-tag">#{tag}</span>
                ))}
              </div>
            </li>
          ))}

          {showCreateOption && (
            <li
              id={`cp-item-${results.length}`}
              className={`cp-item cp-item--create${cursor === results.length ? " cp-item--selected" : ""}`}
              role="option"
              aria-selected={cursor === results.length}
              onClick={() => void handleCreate()}
              onMouseEnter={() => setCursor(results.length)}
            >
              {isCreating
                ? <span className="cp-spinner" aria-hidden="true" />
                : <span className="cp-create-icon" aria-hidden="true">＋</span>
              }
              <span className="cp-item-title">
                Crear <strong>&ldquo;{query.trim()}&rdquo;</strong>
              </span>
            </li>
          )}

          {!isSearching && results.length === 0 && !showCreateOption && (
            <li className="cp-empty" role="option" aria-selected={false}>
              No se encontraron nodos
            </li>
          )}
        </ul>

        {/* Footer */}
        <div className="cp-footer" aria-hidden="true">
          <span>↑↓ navegar</span>
          <span>Enter abrir</span>
          <span>Esc cerrar</span>
        </div>
      </div>
    </div>
  );
}
