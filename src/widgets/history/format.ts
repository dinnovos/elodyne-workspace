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

/** The color of "por revisar" and other warnings. */
export const WARN_COLOR = "var(--hw-warn)";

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
  superseded: "reemplazada",
  archived: "archivada",
};

export function statusLabel(entity: Entity): string | null {
  const state = entity.fields?.state;
  if (typeof state === "string" && state) return state;
  if (entity.status === "active" && entity.kind !== "decision") return null;
  return own(STATUS_LABEL, entity.status) ?? entity.status;
}

export function statusColor(label: string): string {
  if (["activa", "abierta", "abierto", "open", "todo", "in_progress"].includes(label)) return "var(--hw-active)";
  if (["reemplazada", "archivada", "revocada"].includes(label)) return "var(--hw-other)";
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

export function itemDay(item: TimelineItem): string {
  return item.type === "entity"
    ? localDay(item.entity.occurred_at ?? "", item.entity.occurred_day_only)
    : item.day;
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
