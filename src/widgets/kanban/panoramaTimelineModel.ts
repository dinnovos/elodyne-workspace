// The Panorama timeline: what happened in a project, told as a few readable lines per day
// instead of one line per commit. Commits of one person on one goal in one day become a
// single entry; decisions and new goals sit between them.
// Pure on purpose (no fetching, no React) so the grouping rules read in one place.

export interface TimelineGoal {
  id:         string;
  parent_id?: string;
  title:      string;
  created_at?: string;
}

export interface TimelineEvent {
  sha:         string;
  kind:        "commit" | "merge";
  author_name: string;
  person_id?:  string;
  occurred_at: string;
  title:       string;
  module_ids:  string[];
  goal_ids?:   string[];
}

export interface TimelineNode {
  id:               string;
  node_type:        string;
  title:            string;
  created_at:       string;
  author_id?:       string;
  module_ids?:      string[];
  created_by?:      string;
  created_by_name?: string;
}

export interface TimelineFilters {
  personId: string;
  moduleId: string;
  goalId:   string;
}

export interface CommitGroup {
  kind:      "commits";
  key:       string;
  at:        string;
  personId?: string;
  name:      string;
  /** Where the work went: a goal, else a module, else nothing known. */
  target?:   { type: "goal" | "module"; id: string; title: string };
  commits:   { sha: string; title: string }[];
}

export interface NodeEntry {
  kind:      "node";
  key:       string;
  at:        string;
  nodeId:    string;
  nodeType:  string;
  title:     string;
  personId?: string;
  /** Who decided it, or who recorded it when nobody is named. */
  name:      string;
  byAgent:   boolean;
}

export interface GoalEntry {
  kind:   "goal";
  key:    string;
  at:     string;
  goalId: string;
  title:  string;
}

export type TimelineItem = CommitGroup | NodeEntry | GoalEntry;

export interface TimelineDay {
  /** Local calendar day, `YYYY-MM-DD`. */
  day:   string;
  items: TimelineItem[];
}

const DAY_MS = 86_400_000;

/** Local calendar day of an ISO instant, `YYYY-MM-DD`. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayLabel(day: string, now = new Date()): string {
  if (day === localDay(now.toISOString())) return "Hoy";
  if (day === localDay(new Date(now.getTime() - DAY_MS).toISOString())) return "Ayer";
  const [y, m, d] = day.split("-").map(Number);
  const text = new Date(y, m - 1, d).toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
  // Only the first letter: CSS `capitalize` would also turn "de" into "De".
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function buildTimeline(input: {
  goals:   TimelineGoal[];
  events:  TimelineEvent[];
  /** Decisions and notes (structure and goals already excluded by the caller). */
  nodes:   TimelineNode[];
  filters: TimelineFilters;
  sinceMs: number;
  nameOf:  (personId: string) => string;
  moduleTitleOf: (moduleId: string) => string | undefined;
}): TimelineDay[] {
  const { goals, events, nodes, filters, sinceMs, nameOf, moduleTitleOf } = input;
  const byId = new Map(goals.map(g => [g.id, g]));

  const depth = (id: string): number => {
    let d = 0;
    for (let cur = byId.get(id)?.parent_id; cur && d < 10; cur = byId.get(cur)?.parent_id) d += 1;
    return d;
  };
  // A filter on a goal includes its sub-goals: filtering a phase shows its items.
  const inFilteredGoal = (goalIds: string[]): boolean => {
    if (!filters.goalId) return true;
    return goalIds.some(id => {
      for (let cur: string | undefined = id, n = 0; cur && n < 10; cur = byId.get(cur)?.parent_id, n += 1) {
        if (cur === filters.goalId) return true;
      }
      return false;
    });
  };

  const groups = new Map<string, CommitGroup>();
  for (const e of events) {
    if (e.kind !== "commit" || new Date(e.occurred_at).getTime() < sinceMs) continue;
    if (filters.personId && e.person_id !== filters.personId) continue;
    if (filters.moduleId && !e.module_ids.includes(filters.moduleId)) continue;
    const goalIds = (e.goal_ids ?? []).filter(id => byId.has(id));
    if (!inFilteredGoal(goalIds)) continue;

    // The most specific goal tells the story best ("Item 6", not "Phase 3").
    const goalId = [...goalIds].sort((a, b) => depth(b) - depth(a))[0];
    const moduleId = e.module_ids[0];
    const target: CommitGroup["target"] = goalId
      ? { type: "goal", id: goalId, title: byId.get(goalId)?.title ?? goalId }
      : moduleId && moduleTitleOf(moduleId)
        ? { type: "module", id: moduleId, title: moduleTitleOf(moduleId) ?? moduleId }
        : undefined;
    const person = e.person_id ?? `name:${e.author_name}`;
    const key = `c|${localDay(e.occurred_at)}|${person}|${target ? `${target.type}:${target.id}` : "none"}`;
    const group = groups.get(key) ?? {
      kind: "commits" as const, key, at: e.occurred_at, personId: e.person_id,
      name: e.person_id ? nameOf(e.person_id) : e.author_name, target, commits: [],
    };
    group.commits.push({ sha: e.sha, title: e.title });
    if (e.occurred_at > group.at) group.at = e.occurred_at;
    groups.set(key, group);
  }

  const items: TimelineItem[] = [...groups.values()];

  // Decisions and notes have no goal link we can filter on, so a goal filter hides them.
  if (!filters.goalId) {
    for (const n of nodes) {
      if (new Date(n.created_at).getTime() < sinceMs) continue;
      if (filters.personId && n.author_id !== filters.personId) continue;
      if (filters.moduleId && !(n.module_ids ?? []).includes(filters.moduleId)) continue;
      const byAgent = n.created_by === "agent";
      items.push({
        kind: "node", key: `n|${n.id}`, at: n.created_at, nodeId: n.id, nodeType: n.node_type, title: n.title,
        personId: n.author_id,
        name: n.author_id ? nameOf(n.author_id) : (n.created_by_name ?? (byAgent ? "Claude" : "")),
        byAgent,
      });
    }
  }

  // New goals, unless a person or module filter makes them irrelevant.
  if (!filters.personId && !filters.moduleId) {
    for (const g of goals) {
      if (!g.created_at || new Date(g.created_at).getTime() < sinceMs) continue;
      if (filters.goalId && g.id !== filters.goalId) continue;
      items.push({ kind: "goal", key: `g|${g.id}`, at: g.created_at, goalId: g.id, title: g.title });
    }
  }

  const days = new Map<string, TimelineItem[]>();
  for (const item of items) {
    const day = localDay(item.at);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, list]) => ({ day, items: list.sort((a, b) => (a.at < b.at ? 1 : -1)) }));
}
