// What the Panorama summary says, computed from goals, recent activity and the review inbox.
// Pure on purpose: no fetching and no React, so the rules read in one place.

export type GoalStatus = "todo" | "in_progress" | "done" | "blocked" | "dropped";

export interface PanoramaGoal {
  id:                string;
  parent_id?:        string;
  title:             string;
  status:            GoalStatus;
  contributor_ids:   string[];
  commits:           number;
  last_activity_at?: string;
  stalled:           boolean;
  overlap:           boolean;
  created_at?:       string;
}

export interface PanoramaEvent {
  sha:         string;
  kind:        "commit" | "merge";
  author_name: string;
  person_id?:  string;
  occurred_at: string;
  goal_ids?:   string[];
}

export interface PanoramaReview {
  id:         string;
  title:      string;
  created_at: string;
}

const DAY_MS = 86_400_000;
/** Goals listed under "since your last visit". */
const MAX_TOUCHED_GOALS = 5;

export interface StatusCounts {
  todo: number; in_progress: number; done: number; blocked: number;
}

export interface Alert {
  kind:   "overlap" | "stalled" | "blocked";
  goalId: string;
  title:  string;
  /** People involved, for "overlap". */
  people: string[];
  /** Days without activity, for "stalled". */
  days?:  number;
}

export interface WhatChanged {
  commits:      number;
  /** Commits per author (not the user), most active first. */
  byPerson:     { key: string; name: string; personId?: string; commits: number }[];
  touchedGoals: { id: string; title: string; commits: number }[];
  newGoals:     number;
  newReviews:   number;
}

export interface PanoramaSummary {
  /** Leaf goals only: a phase is the sum of its items and would count twice. */
  counts:   StatusCounts;
  total:    number;
  alerts:   Alert[];
  changed:  WhatChanged;
  /** The user's own goals that are in progress but stalled. */
  yours:    PanoramaGoal[];
}

export function daysSince(iso?: string, now = Date.now()): number | undefined {
  return iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY_MS)) : undefined;
}

export function summarize(input: {
  goals:    PanoramaGoal[];
  events:   PanoramaEvent[];
  reviews:  PanoramaReview[];
  selfId?:  string;
  /** ISO time of the user's previous visit. */
  since:    string;
  /** Resolves a person id to a display name. */
  nameOf:   (personId: string) => string;
  now?:     number;
}): PanoramaSummary {
  const { goals, events, reviews, selfId, since, nameOf } = input;
  const now = input.now ?? Date.now();
  const sinceMs = new Date(since).getTime();

  const parents = new Set(goals.map(g => g.parent_id).filter((p): p is string => !!p));
  const leaves = goals.filter(g => !parents.has(g.id) && g.status !== "dropped");
  const counts: StatusCounts = { todo: 0, in_progress: 0, done: 0, blocked: 0 };
  for (const g of leaves) {
    if (g.status !== "dropped") counts[g.status] += 1;
  }

  const alerts: Alert[] = [];
  for (const g of goals) {
    if (g.overlap) {
      alerts.push({ kind: "overlap", goalId: g.id, title: g.title, people: g.contributor_ids.map(nameOf) });
    }
    if (g.stalled) {
      alerts.push({ kind: "stalled", goalId: g.id, title: g.title, people: [], days: daysSince(g.last_activity_at, now) });
    }
    if (g.status === "blocked") {
      alerts.push({ kind: "blocked", goalId: g.id, title: g.title, people: [] });
    }
  }

  // What others did since the last visit: the user's own commits and merges are not news.
  const others = events.filter(e =>
    e.kind === "commit"
    && new Date(e.occurred_at).getTime() > sinceMs
    && !(selfId && e.person_id === selfId));
  const byPersonMap = new Map<string, { key: string; name: string; personId?: string; commits: number }>();
  const byGoal = new Map<string, number>();
  for (const e of others) {
    const key = e.person_id ?? `name:${e.author_name}`;
    const entry = byPersonMap.get(key) ?? { key, name: e.person_id ? nameOf(e.person_id) : e.author_name, personId: e.person_id, commits: 0 };
    entry.commits += 1;
    byPersonMap.set(key, entry);
    for (const id of new Set(e.goal_ids ?? [])) byGoal.set(id, (byGoal.get(id) ?? 0) + 1);
  }
  const titleOf = new Map(goals.map(g => [g.id, g.title]));
  const touchedGoals = [...byGoal.entries()]
    .filter(([id]) => titleOf.has(id))
    .map(([id, n]) => ({ id, title: titleOf.get(id) ?? id, commits: n }))
    .sort((a, b) => b.commits - a.commits)
    .slice(0, MAX_TOUCHED_GOALS);

  const changed: WhatChanged = {
    commits: others.length,
    byPerson: [...byPersonMap.values()].sort((a, b) => b.commits - a.commits),
    touchedGoals,
    newGoals: goals.filter(g => g.created_at && new Date(g.created_at).getTime() > sinceMs).length,
    newReviews: reviews.filter(r => new Date(r.created_at).getTime() > sinceMs).length,
  };

  const yours = selfId
    ? goals.filter(g => g.status === "in_progress" && g.stalled && g.contributor_ids.includes(selfId))
    : [];
  // A stalled goal of the user's own is listed under "Para ti"; don't repeat it as an alert.
  const yoursIds = new Set(yours.map(g => g.id));
  const shownAlerts = alerts.filter(a => !(a.kind === "stalled" && yoursIds.has(a.goalId)));

  return { counts, total: leaves.length, alerts: shownAlerts, changed, yours };
}
