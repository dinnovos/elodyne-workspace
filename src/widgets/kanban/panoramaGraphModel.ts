// The Panorama node view: "how it connects" — goals, modules, decisions/notes and people, and
// the links between them, narrowed by goal, module or person so it never becomes a tangle.
// Pure on purpose (no fetching, no canvas) so what connects to what reads in one place.

export type MapKind = "goal" | "module" | "note" | "person";
export type MapRelation = "part" | "contributes" | "member" | "authored" | "works" | "owns" | "maintains" | "module";

export interface MapNode {
  id:         string;
  kind:       MapKind;
  label:      string;
  /** Goals: their computed status. */
  status?:    string;
  /** Notes: the knowledge node type (decision, concept, ...). */
  nodeType?:  string;
  /** Goals: has sub-goals (drawn larger). */
  isPhase?:   boolean;
}

export interface MapEdge {
  id:       string;
  source:   string;
  target:   string;
  relation: MapRelation;
}

export interface MapGraph {
  nodes: MapNode[];
  edges: MapEdge[];
}

export interface MapGoal {
  id:              string;
  parent_id?:      string;
  title:           string;
  status:          string;
  owner_ids:       string[];
  contributor_ids: string[];
}

export interface MapNote {
  id:         string;
  title:      string;
  node_type:  string;
  author_id?: string;
  module_ids?: string[];
}

export interface MapFilters {
  personId: string;
  moduleId: string;
  goalId:   string;
}

interface Link { from_id: string; to_id: string; relation_type: string }

/** Neighbours reached from `seeds` within `hops` links, seeds included. */
function neighborhood(seeds: Iterable<string>, edges: MapEdge[], hops: number): Set<string> {
  const out = new Set(seeds);
  let frontier = [...out];
  for (let i = 0; i < hops && frontier.length > 0; i += 1) {
    const next: string[] = [];
    for (const e of edges) {
      for (const [a, b] of [[e.source, e.target], [e.target, e.source]] as const) {
        if (frontier.includes(a) && !out.has(b)) { out.add(b); next.push(b); }
      }
    }
    frontier = next;
  }
  return out;
}

export function buildMap(input: {
  goals:       MapGoal[];
  notes:       MapNote[];
  modules:     { id: string; title: string }[];
  /** Module ↔ module links (`part_of`, `uses`, `related`). */
  moduleLinks: Link[];
  /** `maintains` links: a person maintains a module. */
  maintainers: Link[];
  /** `contributes_to` links: a note or task contributes to a goal. */
  contributes: Link[];
  people:      { id: string; name: string }[];
}): MapGraph {
  const nodes = new Map<string, MapNode>();
  const parents = new Set(input.goals.map(g => g.parent_id).filter((p): p is string => !!p));
  for (const g of input.goals) {
    nodes.set(g.id, { id: g.id, kind: "goal", label: g.title, status: g.status, isPhase: parents.has(g.id) });
  }
  for (const m of input.modules) nodes.set(m.id, { id: m.id, kind: "module", label: m.title });
  for (const n of input.notes) nodes.set(n.id, { id: n.id, kind: "note", label: n.title, nodeType: n.node_type });

  const edges: MapEdge[] = [];
  const seen = new Set<string>();
  const add = (source: string, target: string, relation: MapRelation) => {
    const id = `${relation}|${source}|${target}`;
    if (seen.has(id) || !nodes.has(source) || !nodes.has(target)) return;
    seen.add(id);
    edges.push({ id, source, target, relation });
  };

  // People appear only when they have something to connect to; they are added as needed.
  const personName = new Map(input.people.map(p => [p.id, p.name]));
  const personEdge = (personId: string, other: string, relation: MapRelation) => {
    if (!nodes.has(other) || !personName.has(personId)) return;
    if (!nodes.has(personId)) nodes.set(personId, { id: personId, kind: "person", label: personName.get(personId) ?? "" });
    add(personId, other, relation);
  };

  for (const g of input.goals) {
    if (g.parent_id) add(g.parent_id, g.id, "part");
    for (const p of g.owner_ids) personEdge(p, g.id, "owns");
    for (const p of g.contributor_ids) personEdge(p, g.id, "works");
  }
  for (const n of input.notes) {
    for (const m of n.module_ids ?? []) add(m, n.id, "member");
    if (n.author_id) personEdge(n.author_id, n.id, "authored");
  }
  for (const l of input.contributes) add(l.from_id, l.to_id, "contributes");
  for (const l of input.moduleLinks) add(l.from_id, l.to_id, "module");
  for (const l of input.maintainers) personEdge(l.from_id, l.to_id, "maintains");

  return { nodes: [...nodes.values()], edges };
}

/**
 * Narrows the map. Each active filter keeps the thing itself and what is directly connected
 * to it, plus the goals above it for context; with several filters only what all of them
 * keep stays.
 */
export function filterMap(map: MapGraph, filters: MapFilters, goalParent: Map<string, string | undefined>): MapGraph {
  const { personId, moduleId, goalId } = filters;
  if (!personId && !moduleId && !goalId) return map;
  const kind = new Map(map.nodes.map(n => [n.id, n.kind]));

  const withAncestors = (ids: Set<string>) => {
    for (const id of [...ids]) {
      for (let cur = goalParent.get(id), n = 0; cur && n < 10; cur = goalParent.get(cur), n += 1) ids.add(cur);
    }
    return ids;
  };
  /** Modules and goals that touch the kept notes: how a note ties into the rest. */
  const withNoteContext = (ids: Set<string>, kinds: MapKind[]) => {
    const notes = [...ids].filter(id => kind.get(id) === "note");
    for (const id of neighborhood(notes, map.edges, 1)) {
      if (kinds.includes(kind.get(id) as MapKind)) ids.add(id);
    }
    return ids;
  };

  const sets: Set<string>[] = [];
  if (goalId) {
    const subtree = new Set([goalId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [id, parent] of goalParent) {
        if (parent && subtree.has(parent) && !subtree.has(id)) { subtree.add(id); grew = true; }
      }
    }
    sets.push(withAncestors(withNoteContext(neighborhood(subtree, map.edges, 1), ["module"])));
  }
  if (moduleId) sets.push(withAncestors(withNoteContext(neighborhood([moduleId], map.edges, 1), ["goal"])));
  if (personId) sets.push(withAncestors(withNoteContext(neighborhood([personId], map.edges, 1), ["goal", "module"])));

  const keep = new Set([...sets[0]].filter(id => sets.every(s => s.has(id))));
  return {
    nodes: map.nodes.filter(n => keep.has(n.id)),
    edges: map.edges.filter(e => keep.has(e.source) && keep.has(e.target)),
  };
}
