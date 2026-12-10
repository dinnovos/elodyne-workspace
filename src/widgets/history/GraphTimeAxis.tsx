// The dates of what the graph holds, as bars: how many nodes fall in each stretch of time, with two
// sliders to keep only a range in view. What has no date (people, components) always stays.

import { useMemo } from "react";
import { dayLabel, localDay } from "./format";
import { instantAtStep, rangeBetween, stepAt, timeBuckets, type TimeRange, type TimeSpan } from "./graph/time";
import type { GraphIndex } from "./graph/model";

/** Slices of the span: the number of bars, and of positions each slider can take. */
export const TIME_STEPS = 24;
/** The shortest a bar can be, as a share of the tallest, so a stretch with one node is still seen. */
const MIN_BAR_PERCENT = 12;
const FULL_PERCENT = 100;

interface Props {
  index: GraphIndex;
  span: TimeSpan;
  /** What is kept in view; null is all of it. */
  range: TimeRange | null;
  onChange: (range: TimeRange | null) => void;
}

const dateOf = (instant: number): string => dayLabel(localDay(new Date(instant).toISOString()));

export function GraphTimeAxis({ index, span, range, onChange }: Props) {
  const buckets = useMemo(() => timeBuckets(index, span, TIME_STEPS), [index, span]);
  const tallest = Math.max(1, ...buckets);
  const fromStep = range ? stepAt(span, TIME_STEPS, range.from) : 0;
  const toStep = range ? stepAt(span, TIME_STEPS, range.to) : TIME_STEPS;

  // A slider cannot pass the other: it carries it along, so there is always a stretch of time.
  const setFrom = (value: number) => onChange(rangeBetween(span, TIME_STEPS, value, Math.max(value, toStep)));
  const setTo = (value: number) => onChange(rangeBetween(span, TIME_STEPS, Math.min(value, fromStep), value));

  return (
    <div className="hw-g-time" role="group" aria-label="Fechas">
      <div className="hw-g-time-bars" aria-hidden="true">
        {buckets.map((count, i) => (
          <i key={i} className={i >= fromStep && i < toStep ? "in" : ""} style={{ height: `${count === 0 ? 0 : Math.max(MIN_BAR_PERCENT, (count / tallest) * FULL_PERCENT)}%` }} />
        ))}
      </div>
      <div className="hw-g-time-sliders">
        <label>
          <span>Desde <b>{dateOf(instantAtStep(span, TIME_STEPS, fromStep))}</b></span>
          <input type="range" min={0} max={TIME_STEPS} step={1} value={fromStep} aria-valuetext={dateOf(instantAtStep(span, TIME_STEPS, fromStep))} onChange={e => setFrom(Number(e.target.value))} />
        </label>
        <label>
          <span>Hasta <b>{dateOf(instantAtStep(span, TIME_STEPS, toStep))}</b></span>
          <input type="range" min={0} max={TIME_STEPS} step={1} value={toStep} aria-valuetext={dateOf(instantAtStep(span, TIME_STEPS, toStep))} onChange={e => setTo(Number(e.target.value))} />
        </label>
        {range && <button type="button" onClick={() => onChange(null)}>Todo el período</button>}
      </div>
    </div>
  );
}
