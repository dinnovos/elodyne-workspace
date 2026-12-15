// The kinds of entity the interface knows, declared once: what each is called, how the buttons that save
// it read, which come first in the saved cards and which wait for someone until they are attended to.
// What is drawn (icons, flat shapes, solids) lives next to the code that draws it, typed by `KindKey`, so
// a kind added here makes the compiler ask for its drawings. Colours are the CSS variables `--hw-<kind>`
// (semantic-colors.css, one line per theme). The server's own list is `KIND_TRAITS` in catalog.rs: the
// kinds and the ones that wait must agree, and kinds.test.ts reads that file to check it.

interface KindInfo {
  /** What the person reads: "Decisión". */
  label: string;
  /** Waits for someone until it is attended to (the server counts "abiertas" by the same rule). */
  waits?: true;
  /** Place in the saved cards of a conversation: the smaller, the earlier. Without one, it comes last. */
  savedRank?: number;
  /** The button that saves a selection as this kind: its place among the buttons and its name. */
  save?: { order: number; label: string };
  /** Not an entity (commits are drawn in the History widget like one, but nothing of this kind is saved). */
  notAnEntity?: true;
}

/** In the order the legends list them. */
export const KINDS = {
  decision: { label: "Decisión", savedRank: 0, save: { order: 1, label: "Decisión" } },
  source: { label: "Fuente", savedRank: 8 },
  idea: { label: "Idea", savedRank: 6, save: { order: 0, label: "Idea" } },
  task: { label: "Tarea", waits: true, savedRank: 1, save: { order: 3, label: "Tarea" } },
  plan: { label: "Plan", waits: true, savedRank: 2, save: { order: 4, label: "Plan" } },
  error: { label: "Error", waits: true, savedRank: 4, save: { order: 5, label: "Error" } },
  question: { label: "Pregunta", waits: true, savedRank: 3, save: { order: 2, label: "Pregunta" } },
  requirement: { label: "Requisito", waits: true, savedRank: 5 },
  // The memory itself calls it a "Lección"; the button says "Conocimiento".
  lesson: { label: "Lección", savedRank: 7, save: { order: 6, label: "Conocimiento" } },
  diagram: { label: "Diagrama", savedRank: 9 },
  person: { label: "Persona" },
  component: { label: "Componente" },
  commits: { label: "Commits", notAnEntity: true },
} as const satisfies Record<string, KindInfo>;

/** Every kind the interface draws, commits included. */
export type KindKey = keyof typeof KINDS;
/** The kinds of entity: what can be a node, a card, a row. */
export type EntityKindKey = Exclude<KindKey, "commits">;
/** The kinds a selection can be saved as. */
export type SaveKind = { [K in KindKey]: (typeof KINDS)[K] extends { save: object } ? K : never }[KindKey];

const INFO: Readonly<Record<string, KindInfo>> = KINDS;

/** The registry's entry for a key that comes from the server: only a kind of its own, never something every object inherits. */
export function kindInfo(kind: string | null | undefined): KindInfo | undefined {
  return kind !== null && kind !== undefined && Object.prototype.hasOwnProperty.call(INFO, kind) ? INFO[kind] : undefined;
}

export const KIND_KEYS = Object.keys(KINDS) as KindKey[];
export const ENTITY_KIND_KEYS = KIND_KEYS.filter((k): k is EntityKindKey => k !== "commits");

/** The CSS variable that colours a kind. */
export const kindColorVariable = (kind: KindKey): string => `var(--hw-${kind})`;

export function waitsForSomeone(kind: string): boolean {
  return kindInfo(kind)?.waits === true;
}

/** The place of a kind in the saved cards; a kind that has none is after all the ones that do. */
export function savedRank(kind: string): number {
  return kindInfo(kind)?.savedRank ?? KIND_KEYS.length;
}

/** The kinds a selection can be saved as, in the order of the buttons. */
export const SAVE_KINDS: readonly SaveKind[] = KIND_KEYS
  .filter((k): k is SaveKind => "save" in KINDS[k])
  .sort((a, b) => saveOrder(a) - saveOrder(b));

function saveOrder(kind: SaveKind): number {
  return KINDS[kind].save.order;
}

export const SAVE_LABEL = Object.fromEntries(SAVE_KINDS.map(k => [k, KINDS[k].save.label])) as Record<SaveKind, string>;
