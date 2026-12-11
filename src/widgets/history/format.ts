// Labels, colors and dates of the History widget.

import type { Entity, TimelineItem } from "./api";

export const KIND_LABEL: Record<string, string> = {
  decision: "Decisión",
  source: "Fuente",
  idea: "Idea",
  task: "Tarea",
  error: "Error",
  question: "Pregunta",
  requirement: "Requisito",
  lesson: "Lección",
  person: "Persona",
  component: "Componente",
  commits: "Commits",
};

const SUBTYPE_LABEL: Record<string, string> = {
  meeting: "Reunión",
  email: "Correo",
  conversation: "Conversación",
  document: "Documento",
};

/** Colors are CSS variables (HistoryWidget.css), so each theme has ones that can be read in it. */
export const KIND_COLOR: Record<string, string> = {
  decision: "var(--hw-decision)",
  source: "var(--hw-source)",
  idea: "var(--hw-idea)",
  task: "var(--hw-task)",
  error: "var(--hw-error)",
  question: "var(--hw-question)",
  requirement: "var(--hw-requirement)",
  lesson: "var(--hw-lesson)",
  person: "var(--hw-person)",
  component: "var(--hw-component)",
  commits: "var(--hw-commits)",
};

/** A value of a table by a key that comes from the server: only the table's own entries, never
 *  something inherited by every object (`constructor`, `toString`). */
export function own<T>(table: Record<string, T>, key: string | null | undefined): T | undefined {
  return key !== null && key !== undefined && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

export function kindLabel(kind: string | null | undefined, subtype?: string | null): string {
  return own(SUBTYPE_LABEL, subtype) ?? own(KIND_LABEL, kind) ?? kind ?? "";
}

export function kindColor(kind: string | null | undefined): string {
  return own(KIND_COLOR, kind) ?? "var(--hw-other)";
}

const STATUS_LABEL: Record<string, string> = {
  active: "activa",
  done: "atendido",
  superseded: "reemplazada",
  archived: "archivada",
};

export function statusLabel(entity: Entity): string | null {
  const state = entity.fields?.state;
  if (typeof state === "string" && state) return state;
  if (entity.status === "active" && entity.kind !== "decision") return null;
  return own(STATUS_LABEL, entity.status) ?? entity.status;
}

export type StateTone = "open" | "done" | "muted" | "info";

/** What a row says about the state of a thing. */
export interface StateChip {
  label: string;
  tone: StateTone;
}

/** Kinds that wait for someone until they are attended to. The server counts "abiertas" with the same
 *  rule (`kinds_open` in catalog.rs, `OPEN_STATES` and `OPEN_CLAUSE` in entity_store.rs): change one, change the other. */
const OPEN_KINDS = new Set(["task", "error", "question", "requirement"]);

/**
 * What a row says about a thing's state, and only when it is not the usual one: a decision that is
 * simply in force says nothing, a task nobody has attended to says "abierta".
 */
export function stateChip(entity: Entity, replaced: boolean): StateChip | null {
  if (replaced && entity.kind === "decision") return { label: "reemplazada", tone: "muted" };
  const label = statusLabel(entity);
  if (label === null) return OPEN_KINDS.has(entity.kind) ? { label: "abierta", tone: "open" } : null;
  if (label === "activa") return null;
  if (label === "atendido" || label === "done") return { label, tone: "done" };
  if (["reemplazada", "archivada", "revocada"].includes(label)) return { label, tone: "muted" };
  if (["abierta", "abierto", "open", "todo", "in_progress"].includes(label)) return { label, tone: "open" };
  return { label, tone: "info" };
}

export function statusColor(label: string): string {
  if (["activa", "abierta", "abierto", "open", "todo", "in_progress"].includes(label)) return "var(--hw-active)";
  if (["reemplazada", "archivada", "revocada", "atendido"].includes(label)) return "var(--hw-other)";
  return "var(--hw-info)";
}

const DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** The viewer's calendar day of an instant, as YYYY-MM-DD. A day-only date stays its own day. */
export function localDay(iso: string, dayOnly = false): string {
  if (!iso) return "";
  if (dayOnly) return iso.slice(0, 10);
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function localTime(iso: string, dayOnly = false): string {
  if (!iso || dayOnly) return "—";
  const d = new Date(iso);
  return d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** "lun 10 nov" (and the year when it is not this year). */
export function dayLabel(day: string): string {
  if (!day) return "sin fecha";
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const thisYear = new Date().getFullYear();
  const base = `${DAYS[date.getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
  return y === thisYear ? base : `${base} ${y}`;
}

/** The calendar day before `day` (YYYY-MM-DD). */
export function previousDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** "Hoy" and "Ayer" relative to `today` (the viewer's day now, which a screen left open must renew). */
export function relativeDayLabel(day: string, today: string = localDay(new Date().toISOString())): string {
  if (day === today) return "Hoy";
  if (day === previousDay(today)) return "Ayer";
  return dayLabel(day);
}

export function entityDate(entity: Entity): string {
  if (!entity.occurred_at) return "sin fecha";
  const day = dayLabel(localDay(entity.occurred_at, entity.occurred_day_only));
  return entity.occurred_day_only ? day : `${day} · ${localTime(entity.occurred_at)}`;
}

/** The day `n` days after (or before, if negative) a YYYY-MM-DD day. */
export function addDays(day: string, n: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

export function itemDay(item: TimelineItem): string {
  return item.type === "entity"
    ? localDay(item.entity.occurred_at ?? "", item.entity.occurred_day_only)
    : item.day;
}

const relative = new Intl.RelativeTimeFormat("es", { numeric: "auto" });

/** "hace 12 minutos", "ayer", or the date once it is old enough that "hace" stops helping. */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "ahora mismo";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  const days = Math.round(hours / 24);
  if (days < 14) return relative.format(-days, "day");
  return dayLabel(localDay(iso));
}

/** What the entity's own fields are called. Anything else is shown under its own name, tidied. */
const FIELD_LABEL: Record<string, string> = {
  alternatives: "Alternativas descartadas",
  priority: "Prioridad",
  state: "Estado",
  status: "Estado",
  due: "Vence",
  severity: "Gravedad",
  answer: "Respuesta",
  scope: "Alcance",
  statement: "Enunciado",
  participants: "Participantes",
  rationale: "Por qué",
  path: "Archivo",
  original_name: "Nombre original",
  bytes: "Tamaño (bytes)",
};

export function fieldLabel(key: string): string {
  const known = own(FIELD_LABEL, key);
  if (known) return known;
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** A field's value as text: what an agent wrote, never markup. Empty for what has no value. */
export function fieldValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(fieldValue).filter(Boolean).join(", ");
  return JSON.stringify(value);
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** Shortest sha prefix that identifies a commit (the server uses the same). */
export const MIN_SHA_PREFIX = 7;

/** The sha of a commit reference: `commit:<sha>` or `commit:<repo>:<sha>`. */
export function commitShaPart(ref: string): string | null {
  if (!ref.startsWith("commit:")) return null;
  const rest = ref.slice(7);
  return rest.slice(rest.lastIndexOf(":") + 1).toLowerCase();
}

/** Does a stored commit reference name this sha? */
export function refNamesCommit(ref: string, sha: string): boolean {
  const prefix = commitShaPart(ref);
  return prefix !== null && prefix.length >= MIN_SHA_PREFIX && sha.toLowerCase().startsWith(prefix);
}
