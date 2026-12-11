// Types and calls of the History widget (routes in elodyne-core/src/routes/history.rs).

import { apiDelete, apiGet, apiPatch } from "../../lib/api/client";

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
  origin: { kind?: string; ref?: unknown; session?: string; message?: string; seq?: number; quote?: string } | null;
  created_at: string;
}

export interface Link {
  relation: string;
  direction: "outgoing" | "incoming";
  confirmation: string;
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

/** What waits for someone, among the dated things of the project. */
export type AttentionKind = "new" | "review" | "open";

export interface AttentionCounts {
  /** Saved after the last visit; null when no visit was given to count from. */
  new: number | null;
  review: number;
  open: number;
}

export interface Summary {
  /** Per week (its Monday, YYYY-MM-DD): the commits, and what was saved by kind. */
  weeks: { start: string; commits: number; kinds: Record<string, number> }[];
  undated: Entity[];
  attention: AttentionCounts;
}

export interface Connection {
  relation: string;
  direction: "outgoing" | "incoming";
  confirmation: string;
  ref: string;
  other: Entity | null;
  commit: { sha: string; title: string; author: string; occurred_at: string } | null;
}

/** Everything about one entity that the list and the relations leave out. */
export interface EntityDetail {
  entity: Entity & { created_by: string; created_by_name: string | null };
  project_name: string | null;
  /** Its own fields (the ones the stores keep for themselves are already left out). */
  fields: Record<string, unknown>;
  person: { emails: string[]; aliases: string[]; is_self: boolean } | null;
  /** A component's folders; null for anything else. */
  anchors: { folder: string; glob: string; symbol: string | null }[] | null;
  /** The latest commits of a person or a component; empty for anything else. */
  commits: { sha: string; title: string; author: string; occurred_at: string; files_total: number }[];
  /** How long its full text is (0: it has none); the text itself comes from fetchContent. */
  content_chars: number;
}

export interface SearchResult {
  items: Entity[];
  /** There were more than it shows. */
  truncated: boolean;
}

/** Any entity of the project (and the global ones: people...) by name, alias, email, summary or text.
 *  With nothing typed, the latest changed. `kind` narrows it to one type. */
export function searchEntities(projectId: string, text: string, kind: string | null): Promise<SearchResult> {
  const params: Record<string, string> = {};
  if (text.trim()) params.q = text.trim();
  if (kind) params.kind = kind;
  return apiGet<SearchResult>(`/api/v1/projects/${encodeURIComponent(projectId)}/entities`, params);
}

export function fetchDetail(id: string): Promise<EntityDetail> {
  return apiGet(`/api/v1/entities/${encodeURIComponent(id)}/detail`);
}

export function fetchContent(id: string): Promise<{ content: string | null }> {
  return apiGet(`/api/v1/entities/${encodeURIComponent(id)}/content`);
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
  /** Only what waits for someone. */
  attention?: AttentionKind | null;
  /** The last visit, for `attention: "new"`. */
  since?: string | null;
}

/** Minutes east of UTC now, so the server groups commits by the viewer's day. Read on every
 *  request: a window left open across a daylight-saving change must not keep the old offset. */
export function currentTz(): number {
  return -new Date().getTimezoneOffset();
}

export function itemId(item: TimelineItem): string {
  return item.type === "entity" ? item.entity.id : item.id;
}

export function itemTime(item: TimelineItem): string {
  return item.type === "entity" ? (item.entity.occurred_at ?? "") : item.occurred_at;
}

/** The instant of an item in ms; 0 when it has none, so sorting never meets NaN. */
export function itemInstant(item: TimelineItem): number {
  const t = Date.parse(itemTime(item));
  return Number.isNaN(t) ? 0 : t;
}

export function fetchTimeline(projectId: string, filters: TimelineFilters, before?: string | null): Promise<TimelinePage> {
  const params: Record<string, string | number> = { tz: currentTz() };
  if (before) params.before = before;
  if (filters.kinds) params.kinds = filters.kinds.join(",");
  if (filters.person) params.person = filters.person;
  if (filters.q.trim()) params.q = filters.q.trim();
  if (filters.attention) {
    params.attention = filters.attention;
    if (filters.attention === "new" && filters.since) params.since = filters.since;
  }
  return apiGet<TimelinePage>(`/api/v1/projects/${encodeURIComponent(projectId)}/timeline`, params);
}

/** `since` is the last visit: with it the answer says how much was saved after it. */
export function fetchSummary(projectId: string, since?: string | null): Promise<Summary> {
  const params: Record<string, string | number> = { tz: currentTz(), weeks: 26 };
  if (since) params.since = since;
  return apiGet<Summary>(`/api/v1/projects/${encodeURIComponent(projectId)}/timeline/summary`, params);
}

export function fetchThread(selection: { ref: string } | { shas: string[] }): Promise<{ refs: string[] }> {
  return "ref" in selection
    ? apiGet("/api/v1/thread", { ref: selection.ref })
    : apiGet("/api/v1/thread", { shas: selection.shas.join(",") });
}

export interface Connections {
  entity: Entity;
  connections: Connection[];
  /** There were more than the server returns. */
  truncated: boolean;
}

/** `withArchived`: also what was archived (the History widget leaves it out). `relation`: only those connections. */
export function fetchConnections(id: string, withArchived = false, relation?: string): Promise<Connections> {
  const params: Record<string, string> = {};
  if (withArchived) params.archived = "true";
  if (relation) params.relation = relation;
  return apiGet(`/api/v1/entities/${encodeURIComponent(id)}/connections`, Object.keys(params).length > 0 ? params : undefined);
}

export interface GraphEdge {
  id: string;
  /** Entity references (`entity:<id>`); the relation reads from `from` to `to`. */
  from: string;
  to: string;
  relation: string;
  confirmation: string;
}

/** An entity's neighbourhood: the entities within `depth` hops and the relations among them. */
export interface Graph {
  center: string;
  /** Nearest first. */
  nodes: Entity[];
  edges: GraphEdge[];
  /** More entities were around than the server returns. */
  truncated: boolean;
  depth: number;
}

export function fetchGraph(id: string, depth: number, withArchived = false): Promise<Graph> {
  const query: Record<string, string> = { depth: String(depth) };
  if (withArchived) query.archived = "true";
  return apiGet(`/api/v1/entities/${encodeURIComponent(id)}/graph`, query);
}

/** The people a project has to do with (they wrote one of its commits, or something of it is related to them). */
export function fetchPeople(projectId: string): Promise<Person[]> {
  return apiGet<Person[]>("/api/v1/people", { project_id: projectId });
}

/** Dates a fact: a day, or a day and a local time. */
export function setOccurredAt(id: string, day: string, time: string | null): Promise<Entity> {
  let value = day;
  if (time) {
    // The offset the viewer had on that day, not today's.
    const tz = -new Date(`${day}T${time}:00`).getTimezoneOffset();
    const sign = tz >= 0 ? "+" : "-";
    const abs = Math.abs(tz);
    const pad = (n: number) => String(n).padStart(2, "0");
    value = `${day}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  }
  return apiPatch<Entity>(`/api/v1/entities/${encodeURIComponent(id)}`, { occurred_at: value });
}

/** What a person can reword by hand: the kind never changes. `content: null` clears the full text. */
export interface EntityEdit {
  title?: string;
  summary?: string;
  content?: string | null;
  status?: string;
}

export function updateEntity(id: string, edit: EntityEdit): Promise<Entity> {
  return apiPatch<Entity>(`/api/v1/entities/${encodeURIComponent(id)}`, edit);
}

/** Deletes it for good, with every relation that touches it. */
export function deleteEntity(id: string): Promise<void> {
  return apiDelete(`/api/v1/entities/${encodeURIComponent(id)}`);
}
