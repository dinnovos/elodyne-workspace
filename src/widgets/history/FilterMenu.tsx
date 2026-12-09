// The "Filtrar" button of the timeline and what it opens: which kinds of thing and which person to
// show. It replaces a row of chips that took up to five lines of a narrow widget; what is on is
// counted on the button, so a filter left on is never forgotten.

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { Person, TimelineFilters } from "./api";
import { KIND_COLOR, own } from "./format";
import { Glyph, KindIcon } from "./icons";

/** The kinds the person can pick, grouped the way they think of them. */
export const TYPE_GROUPS: readonly { key: string; label: string; kinds: readonly string[] }[] = [
  { key: "decision", label: "Decisiones", kinds: ["decision"] },
  { key: "source", label: "Reuniones y fuentes", kinds: ["source"] },
  { key: "idea", label: "Ideas", kinds: ["idea"] },
  { key: "task", label: "Tareas", kinds: ["task", "requirement"] },
  { key: "error", label: "Errores", kinds: ["error", "question"] },
  { key: "commits", label: "Commits", kinds: ["commits"] },
];

type Group = (typeof TYPE_GROUPS)[number];

/** Is every kind of the group in the filter? */
export function groupIsOn(filters: TimelineFilters, group: Group): boolean {
  return filters.kinds !== null && group.kinds.every(k => filters.kinds?.includes(k));
}

/** The kinds after switching a group on or off; none left means "everything". */
export function toggleGroup(kinds: string[] | null, group: Group): string[] | null {
  const current = kinds ?? [];
  const on = group.kinds.every(k => current.includes(k));
  const next = on ? current.filter(k => !group.kinds.includes(k)) : [...new Set([...current, ...group.kinds])];
  return next.length > 0 ? next : null;
}

/** How many things are being filtered: the groups on, and the person. */
export function activeFilterCount(filters: TimelineFilters): number {
  return TYPE_GROUPS.filter(g => groupIsOn(filters, g)).length + (filters.person ? 1 : 0);
}

interface Props {
  filters: TimelineFilters;
  setFilters: (f: TimelineFilters) => void;
  people: Person[];
}

export function FilterMenu({ filters, setFilters, people }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const count = activeFilterCount(filters);

  // It closes with Escape (the focus goes back to the button) or by clicking anywhere else.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div
      className="hw-filter"
      ref={rootRef}
      onBlur={e => {
        // Tabbing out of the menu closes it; focus moving inside it does not.
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="hw-filter-btn"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(o => !o)}
      >
        <Glyph name="filter" />
        Filtrar
        {count > 0 && <span className="hw-filter-count" aria-label={`${count} ${count === 1 ? "activo" : "activos"}`}>{count}</span>}
      </button>
      {open && (
        <div id={panelId} className="hw-filter-panel" role="group" aria-label="Filtrar la línea de tiempo">
          <div className="hw-section-title">Tipo</div>
          <div className="hw-filter-opts">
            {TYPE_GROUPS.map(g => {
              const on = groupIsOn(filters, g);
              return (
                <button
                  key={g.key}
                  type="button"
                  aria-pressed={on}
                  className={`hw-opt${on ? " on" : ""}`}
                  style={{ "--k": own(KIND_COLOR, g.key) } as CSSProperties}
                  onClick={() => setFilters({ ...filters, kinds: toggleGroup(filters.kinds, g) })}
                >
                  <KindIcon kind={g.key} />
                  {g.label}
                </button>
              );
            })}
          </div>
          {people.length > 0 && (
            <>
              <div className="hw-section-title">Persona</div>
              <div className="hw-filter-opts">
                <button
                  type="button"
                  aria-pressed={filters.person === null}
                  className={`hw-opt${filters.person === null ? " on" : ""}`}
                  onClick={() => setFilters({ ...filters, person: null })}
                >
                  Todas las personas
                </button>
                {people.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={filters.person === p.id}
                    className={`hw-opt${filters.person === p.id ? " on" : ""}`}
                    onClick={() => setFilters({ ...filters, person: p.id })}
                  >
                    {p.is_self ? `${p.name} (yo)` : p.name}
                  </button>
                ))}
              </div>
            </>
          )}
          {count > 0 && (
            <button type="button" className="hw-ghost hw-filter-clear" onClick={() => setFilters({ ...filters, kinds: null, person: null })}>
              Quitar filtros
            </button>
          )}
        </div>
      )}
    </div>
  );
}
