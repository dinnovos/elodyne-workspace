// Project structure types — folders (roots), modules and people.
// Mirrors elodyne-memory's ProjectRoot / Module / ModuleOverview / Person.
// Design: docs/design/phase-1-project-foundations.md

export type RootRole = "primary" | "documents";

export interface ProjectRoot {
  id:              string;
  path:            string;
  label:           string;
  role:            RootRole;
  index_documents: boolean;
  exclude:         string[];
}

export interface ModulePath {
  /** Root (folder) id of the project, e.g. "main". */
  root: string;
  /** Glob relative to that folder, e.g. "src/payments/**". */
  glob: string;
}

export interface Module {
  /** `knowledge_node:<uuid>` — the value stored in tasks' / nodes' `module_ids`. */
  id:          string;
  project_id:  string;
  title:       string;
  description: string;
  paths:       ModulePath[];
  created_at:  string;
  updated_at:  string;
}

export type ModuleRelationType = "part_of" | "uses" | "related";

export interface ModuleRelation {
  /** Link id (`links:<id>`), used to delete the relation. */
  id:            string;
  from_id:       string;
  to_id:         string;
  relation_type: string;
}

export interface ModuleOverview {
  modules:     Module[];
  relations:   ModuleRelation[];
  /** `maintains` links: `from_id` is a person, `to_id` a module. */
  maintainers: ModuleRelation[];
}

export interface Person {
  /** `knowledge_node:<uuid>` — the value stored in `author_id`. */
  id:           string;
  name:         string;
  aliases:      string[];
  emails:       string[];
  /** The Elodyne user. */
  is_self:      boolean;
  /** Created from an unknown author name; may be a duplicate. */
  auto_created: boolean;
  created_at:   string;
  updated_at:   string;
}

export const MODULE_RELATION_LABELS: Record<ModuleRelationType, string> = {
  part_of: "forma parte de",
  uses:    "usa",
  related: "relacionado con",
};

/** Up to two initials from a person's name, e.g. "Ana Pérez" → "AP". */
export function personInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1
    ? [words[0][0], words[words.length - 1][0]]
    : [...(words[0] ?? "?")].slice(0, 2);
  return letters.join("").toUpperCase();
}

/** Stable hue (0-359) derived from an id, so a person keeps the same color everywhere. */
export function personHue(id: string): number {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 360;
}
