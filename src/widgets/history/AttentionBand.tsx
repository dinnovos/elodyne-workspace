// The band above the timeline: what is waiting for someone, as three figures that filter the list
// (new since the last visit, saved with a doubt, open). Picking one again shows everything. "New" has
// its own button to say it has all been seen, which can be undone for a few seconds.

import type { AttentionCounts, AttentionKind } from "./api";
import { Glyph } from "./icons";

interface Props {
  /** What the server counted; nothing is shown until it has. */
  counts: AttentionCounts | null;
  /** The figure whose filter is on. */
  active: AttentionKind | null;
  onPick: (kind: AttentionKind | null) => void;
  /** Everything up to now has been seen. */
  onMarkSeen: () => void;
  /** Present while the last "Marcar como visto" can still be undone. */
  onUndo: (() => void) | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function AttentionBand({ counts, active, onPick, onMarkSeen, onUndo }: Props) {
  if (!counts) return null;
  const figures: { kind: AttentionKind; count: number; label: string }[] = [];
  if (counts.new !== null) figures.push({ kind: "new", count: counts.new, label: plural(counts.new, "nueva", "nuevas") });
  figures.push({ kind: "review", count: counts.review, label: `${counts.review} por revisar` });
  figures.push({ kind: "open", count: counts.open, label: plural(counts.open, "abierta", "abiertas") });

  return (
    <div className="hw-attention" role="group" aria-label="Lo que espera atención">
      {figures.map(f => {
        const on = active === f.kind;
        return (
          <button
            key={f.kind}
            type="button"
            className={`hw-att hw-att--${f.kind}${on ? " on" : ""}`}
            aria-pressed={on}
            // Nothing to show is nothing to filter by, unless the filter is on and must be turned off.
            disabled={f.count === 0 && !on}
            onClick={() => onPick(on ? null : f.kind)}
          >
            {f.kind === "review" && <Glyph name="review" />}
            {f.kind === "open" && <Glyph name="open" />}
            {f.kind === "new" && <i className="hw-att-dot" aria-hidden="true" />}
            {f.label}
          </button>
        );
      })}
      {counts.new !== null && counts.new > 0 && (
        <button type="button" className="hw-small hw-att-mark" onClick={onMarkSeen}>Marcar como visto</button>
      )}
      <span className="hw-att-undo" role="status">
        {onUndo && (
          <>
            Marcado como visto.{" "}
            <button type="button" className="hw-small" onClick={onUndo}>Deshacer</button>
          </>
        )}
      </span>
    </div>
  );
}
