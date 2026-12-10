// The activity map above the list: one column per week, with the commits as a bar and what was saved
// as dots, one colour per kind. Picking a week takes the list to it. It folds into a single line, and a
// dashed line marks where the last visit falls.

import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Summary } from "./api";
import { kindColor, kindLabel } from "./format";

const FOLDED_KEY = "elodyne:history-map-folded";
/** Most dots drawn for a week; the rest are told as a number. */
const MAX_DOTS = 10;
/** The tallest a bar goes, in pixels, and the least a week with commits shows. */
const BAR_MAX_PX = 36;
const BAR_MIN_PX = 3;
const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

/** Where the kinds go in a column, from what matters most; any other kind follows by name. */
const KIND_ORDER = ["decision", "source", "idea", "task", "requirement", "error", "question"];

/** The kinds of a week in the order they are drawn. */
export function orderedKinds(kinds: Record<string, number>): [string, number][] {
  const rank = (k: string) => { const i = KIND_ORDER.indexOf(k); return i === -1 ? KIND_ORDER.length : i; };
  return Object.entries(kinds)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

function readFolded(): boolean {
  try { return localStorage.getItem(FOLDED_KEY) === "1"; } catch { return false; }
}

function writeFolded(folded: boolean): void {
  try { localStorage.setItem(FOLDED_KEY, folded ? "1" : "0"); } catch { /* it just is not remembered */ }
}

const dayLabel = (start: string) =>
  new Date(`${start}T00:00:00`).toLocaleDateString("es", { day: "numeric", month: "short" });

interface Props {
  summary: Summary;
  /** The last visit, drawn as a dashed line when it falls in the weeks shown. */
  since: string | null;
  /** The list goes to this week (its first day, YYYY-MM-DD). */
  onPickWeek: (start: string) => void;
}

export function ActivityMap({ summary, since, onPickWeek }: Props) {
  const weeks = summary.weeks;
  const [folded, setFolded] = useState(readFolded);
  const [active, setActive] = useState(Math.max(0, weeks.length - 1));
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  if (weeks.length === 0) return null;

  const start = Date.parse(`${weeks[0].start}T00:00:00`);
  const end = Date.parse(`${weeks[weeks.length - 1].start}T00:00:00`) + WEEK_DAYS * DAY_MS;
  const maxCommits = Math.max(1, ...weeks.map(w => w.commits));
  const sinceMs = since ? Date.parse(since) : NaN;
  const visitAt = Number.isFinite(sinceMs) && sinceMs >= start && sinceMs <= end ? ((sinceMs - start) / (end - start)) * 100 : null;
  const savedTotal = weeks.reduce((sum, w) => sum + Object.values(w.kinds).reduce((a, b) => a + b, 0), 0);
  const commitsTotal = weeks.reduce((sum, w) => sum + w.commits, 0);

  const months: { label: string; left: number }[] = [];
  weeks.forEach((w, i) => {
    const label = new Date(`${w.start}T00:00:00`).toLocaleDateString("es", { month: "short" });
    if (i === 0 || months[months.length - 1].label !== label) months.push({ label, left: (i / weeks.length) * 100 });
  });

  const toggle = () => { writeFolded(!folded); setFolded(!folded); };

  // One stop for the Tab key and the arrows between weeks: 26 stops would be a wall.
  const onKeyDown = (event: KeyboardEvent) => {
    const target: Record<string, number> = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: weeks.length - 1 };
    const to = target[event.key];
    if (to === undefined || to === active || to < 0 || to >= weeks.length) return;
    event.preventDefault();
    setActive(to);
    refs.current[to]?.focus();
  };

  return (
    <div className="hw-map">
      <div className="hw-map-head">
        <span>Actividad · últimos 6 meses</span>
        <span className="hw-map-legend">
          {folded ? `${commitsTotal} commits · ${savedTotal} guardados` : "barras: commits · puntos: lo guardado"}
        </span>
        <button type="button" className="hw-map-fold" aria-expanded={!folded} onClick={toggle}>{folded ? "Mostrar" : "Plegar"}</button>
      </div>
      {!folded && (
        <>
          <div className="hw-map-weeks" role="group" aria-label="Actividad por semana" onKeyDown={onKeyDown}>
            {weeks.map((w, i) => {
              const kinds = orderedKinds(w.kinds);
              const saved = kinds.reduce((sum, [, n]) => sum + n, 0);
              const empty = saved === 0 && w.commits === 0;
              const told = [
                `${w.commits} ${w.commits === 1 ? "commit" : "commits"}`,
                ...kinds.map(([k, n]) => `${kindLabel(k)} ×${n}`),
              ].join(" · ");
              const label = `Semana del ${dayLabel(w.start)}: ${told}`;
              const dots = kinds.flatMap(([k, n]) => Array.from({ length: n }, () => k)).slice(0, MAX_DOTS);
              return (
                <button
                  key={w.start}
                  ref={el => { refs.current[i] = el; }}
                  type="button"
                  className={`hw-week${empty ? " empty" : ""}`}
                  title={label}
                  aria-label={label}
                  aria-disabled={empty}
                  tabIndex={i === active ? 0 : -1}
                  onFocus={() => setActive(i)}
                  onClick={() => { if (!empty) onPickWeek(w.start); }}
                >
                  <span className="hw-week-dots" aria-hidden="true">
                    {dots.map((k, d) => <i key={d} style={{ "--k": kindColor(k) } as CSSProperties} />)}
                    {saved > MAX_DOTS && <b>+{saved - MAX_DOTS}</b>}
                  </span>
                  <span className="hw-week-barbox" aria-hidden="true">
                    <span className="hw-week-bar" style={{ height: `${w.commits === 0 ? 0 : BAR_MIN_PX + (w.commits / maxCommits) * (BAR_MAX_PX - BAR_MIN_PX)}px` }} />
                  </span>
                </button>
              );
            })}
            {visitAt !== null && <i className="hw-map-visit" style={{ left: `${visitAt}%` }} title="Tu última visita" aria-hidden="true" />}
          </div>
          <div className="hw-months" aria-hidden="true">
            {months.map(m => <span key={`${m.label}-${m.left}`} style={{ left: `${m.left}%` }}>{m.label}</span>)}
          </div>
        </>
      )}
    </div>
  );
}
