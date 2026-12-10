// Test builders for the History widget: entities, timeline items and API pages.

import type { Entity, EntityDetail, Graph, Link, Summary, TimelineItem, TimelinePage } from "./api";

export function entity(id: string, title: string, at: string | null, over: Partial<Entity> = {}): Entity {
  return {
    id: `entity:${id}`, project_id: "p1", kind: "decision", subtype: null, title, summary: "",
    status: "active", confirmation: "confirmed", occurred_at: at, occurred_day_only: false,
    fields: {}, origin: null, created_at: "2026-11-01T00:00:00+00:00", ...over,
  };
}

export function entityItem(id: string, title: string, at: string | null, over: Partial<Entity> = {}, links: Link[] = []): TimelineItem {
  return { type: "entity", entity: entity(id, title, at, over), links };
}

export function commitItem(
  day: string, who: string, shas: string[], at: string, components: string[] = [],
): TimelineItem {
  return {
    type: "commits", id: `commits:${day}:${who}`, day, occurred_at: at, person_id: null, author: who, components,
    commits: shas.map((sha, i) => ({
      sha, title: `work ${sha.slice(0, 7)}`, files_total: 1,
      occurred_at: new Date(Date.parse(at) - i * 60_000).toISOString(),
    })),
  };
}

export function page(items: TimelineItem[], nextBefore: string | null = null, over: Partial<TimelinePage> = {}): TimelinePage {
  return { items, next_before: nextBefore, importing: false, import_error: null, ...over };
}

export function summary(over: Partial<Summary> = {}): Summary {
  return {
    weeks: [{ start: "2026-11-23", commits: 3 }], milestones: [], undated: [],
    attention: { new: null, review: 0, open: 0 }, ...over,
  };
}

export function link(relation: string, direction: "outgoing" | "incoming", title: string, kind: string): Link {
  return { relation, direction, confirmation: "confirmed", ref: `entity:${title}`, title, kind };
}

/** A promise settled from outside, to control the order in which requests answer. */
export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** The detail of an entity; override what a test is about. */
export function detail(over: Partial<EntityDetail> = {}): EntityDetail {
  return {
    entity: {
      ...entity("d", "Cachear consultas de Superset", "2026-11-19T17:10:00+00:00", { origin: { kind: "file", ref: "decisions.md" } }),
      created_by: "agent", created_by_name: "Claude",
      created_at: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
    project_name: "Albi", fields: {}, person: null, anchors: null, commits: [], content_chars: 0, ...over,
  };
}

export function detailCommit(sha: string, title = `work ${sha}`, author = "Ana Ruiz", minutesAgo = 60) {
  return { sha, title, author, occurred_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), files_total: 2 };
}

/** A graph from entities and `[from, to]` pairs of ids (without the `entity:` prefix); the first entity is the centre. */
export function graphOf(nodes: Entity[], pairs: [string, string][], over: Partial<Graph> = {}): Graph {
  return {
    center: nodes[0].id, nodes, truncated: false, depth: 2,
    edges: pairs.map(([from, to], i) => ({
      id: `r${i}`, from: `entity:${from}`, to: `entity:${to}`, relation: "related_to", confirmation: "confirmed",
    })),
    ...over,
  };
}
