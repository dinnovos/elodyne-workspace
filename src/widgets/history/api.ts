// Types and calls of the History widget (routes in elodyne-core/src/routes/history.rs).

import { apiGet, apiPatch } from "../../lib/api/client";

export interface Entity {
  id: string;
  project_id: string | null;
  kind: string;
  subtype: string | null;
  title: string;
  summary: string;
  status: string;
  confirmation: string;
  /** When it happened (RFC 3339, UTC). */
  occurred_at: string | null;
  /** Only the day of occurred_at is known. */
  occurred_day_only: boolean;
  fields: Record<string, unknown>;
  /** Where it comes from, e.g. {"kind": "file", "ref": "docs/decisions.md"}. */
  origin: { kind?: string; ref?: unknown } | null;
  created_at: string;
}

export interface Link {
  relation: string;
  direction: "outgoing" | "incoming";
  ref: string;
  title: string | null;
  kind: string | null;
}

export interface CommitLine {
  sha: string;
  title: string;
  occurred_at: string;
  files_total: number;
}

export type TimelineItem =
  | { type: "entity"; entity: Entity; links: Link[] }
  | {
      type: "commits";
      id: string;
      day: string;
      occurred_at: string;
      person_id: string | null;
      author: string;
      components: string[];
      commits: CommitLine[];
    };

export interface TimelinePage {
  items: TimelineItem[];
  next_before: string | null;
  importing: boolean;
  import_error: string | null;
}

export interface Milestone {
  id: string;
  kind: string;
  subtype: string | null;
  title: string;
  occurred_at: string;
  occurred_day_only: boolean;
}

export interface Summary {
  weeks: { start: string; commits: number }[];
  milestones: Milestone[];
  undated: Entity[];
}

export interface Connection {
  relation: string;
  direction: "outgoing" | "incoming";
  confirmation: string;
  ref: string;
  other: Entity | null;
  commit: { sha: string; title: string; author: string; occurred_at: string } | null;
}

export interface Person {
  id: string;
  name: string;
  is_self: boolean;
}

export interface TimelineFilters {
  kinds: string[] | null;
  person: string | null;
  q: string;
}

/** Minutes east of UTC, so the server groups commits by the viewer's day. */
export const TZ = -new Date().getTimezoneOffset();

export function itemId(item: TimelineItem): string {
  return item.type === "entity" ? item.entity.id : item.id;
}

export function itemTime(item: TimelineItem): string {
  return item.type === "entity" ? (item.entity.occurred_at ?? "") : item.occurred_at;
}

export function fetchTimeline(projectId: string, filters: TimelineFilters, before?: string | null): Promise<TimelinePage> {
  const params: Record<string, string | number> = { tz: TZ };
  if (before) params.before = before;
  if (filters.kinds) params.kinds = filters.kinds.join(",");
  if (filters.person) params.person = filters.person;
  if (filters.q.trim()) params.q = filters.q.trim();
  return apiGet<TimelinePage>(`/api/v1/projects/${projectId}/timeline`, params);
}

export function fetchSummary(projectId: string): Promise<Summary> {
  return apiGet<Summary>(`/api/v1/projects/${projectId}/timeline/summary`, { tz: TZ, weeks: 26 });
}

export function fetchThread(selection: { ref: string } | { shas: string[] }): Promise<{ refs: string[] }> {
  return "ref" in selection
    ? apiGet("/api/v1/thread", { ref: selection.ref })
    : apiGet("/api/v1/thread", { shas: selection.shas.join(",") });
}

export function fetchConnections(id: string): Promise<{ entity: Entity; connections: Connection[] }> {
  return apiGet(`/api/v1/entities/${encodeURIComponent(id)}/connections`);
}

export function fetchPeople(): Promise<Person[]> {
  return apiGet<Person[]>("/api/v1/people");
}

/** Dates a fact: a day, or a day and a local time. */
export function setOccurredAt(id: string, day: string, time: string | null): Promise<Entity> {
  let value = day;
  if (time) {
    const sign = TZ >= 0 ? "+" : "-";
    const abs = Math.abs(TZ);
    const pad = (n: number) => String(n).padStart(2, "0");
    value = `${day}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  }
  return apiPatch<Entity>(`/api/v1/entities/${encodeURIComponent(id)}`, { occurred_at: value });
}
