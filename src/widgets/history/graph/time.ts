// The dates of what a graph holds, and the range of them the person keeps in view. Pure, so it is
// tested without WebGL; the time axis only shows its answers.

import type { Entity } from "../api";
import type { GraphIndex } from "./model";

/** From and to, in milliseconds since 1970, both included. */
export interface TimeRange {
  from: number;
  to: number;
}

/** The earliest and the latest date among the nodes. */
export interface TimeSpan {
  min: number;
  max: number;
}

/** When something happened; null when it has no date (people and components, mostly). */
export function instantOf(entity: Entity): number | null {
  if (!entity.occurred_at) return null;
  const ms = Date.parse(entity.occurred_at);
  return Number.isNaN(ms) ? null : ms;
}

/** The span of the dated nodes; null when there is nothing to choose between (fewer than two different dates). */
export function timeSpan(index: GraphIndex): TimeSpan | null {
  let min = Infinity;
  let max = -Infinity;
  for (const node of index.graph.nodes) {
    const ms = instantOf(node);
    if (ms === null) continue;
    min = Math.min(min, ms);
    max = Math.max(max, ms);
  }
  return max > min ? { min, max } : null;
}

/** How many dated nodes fall in each of `count` equal slices of the span (the last one includes the end). */
export function timeBuckets(index: GraphIndex, span: TimeSpan, count: number): number[] {
  const buckets = new Array<number>(count).fill(0);
  const width = (span.max - span.min) / count;
  for (const node of index.graph.nodes) {
    const ms = instantOf(node);
    if (ms === null) continue;
    buckets[Math.min(count - 1, Math.floor((ms - span.min) / width))] += 1;
  }
  return buckets;
}

/** The instant at a slice boundary: step 0 is the start of the span, step `count` its end. */
export function instantAtStep(span: TimeSpan, count: number, step: number): number {
  return Math.round(span.min + ((span.max - span.min) * step) / count);
}

/** The slice boundary nearest to an instant. */
export function stepAt(span: TimeSpan, count: number, instant: number): number {
  return Math.max(0, Math.min(count, Math.round(((instant - span.min) / (span.max - span.min)) * count)));
}

/** The range between two slice boundaries; null when it covers the whole span, which filters nothing. */
export function rangeBetween(span: TimeSpan, count: number, fromStep: number, toStep: number): TimeRange | null {
  const [lo, hi] = fromStep <= toStep ? [fromStep, toStep] : [toStep, fromStep];
  return lo === 0 && hi === count ? null : { from: instantAtStep(span, count, lo), to: instantAtStep(span, count, hi) };
}

/** Is it inside the range? What has no date always is: a person or a component belongs to every moment. */
export function inRange(entity: Entity, range: TimeRange): boolean {
  const ms = instantOf(entity);
  return ms === null || (ms >= range.from && ms <= range.to);
}
