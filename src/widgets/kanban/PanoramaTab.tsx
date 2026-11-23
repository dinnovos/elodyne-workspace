// "Panorama" tab of a project: where it stands, what needs attention and what changed since
// the user last looked — in one screen, instead of opening goals, activity and the inbox.
// Everything here is read from data Elodyne already has; nothing is written to the project.
// Design: docs/design/phase-2-living-project-map.md §4.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "../../lib/api/client";
import type { KanbanProject } from "../../lib/types/project";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { PersonBadge } from "../_shared/structure/StructureBits";
import {
  daysSince, summarize,
  type PanoramaEvent, type PanoramaGoal, type PanoramaReview,
} from "./panoramaSummary";
import { PanoramaTimeline } from "./PanoramaTimeline";
import { PanoramaGraph } from "./PanoramaGraph";
import "./PanoramaTab.css";

export type PanoramaTarget = "estructura" | "actividad";

const DAY_MS = 86_400_000;
/** Window shown the first time, before there is a previous visit to compare with. */
const FIRST_VISIT_DAYS = 7;
const MAX_EVENTS = 1000;

const VISIT_KEY = (projectId: string) => `elodyne:panorama-visit:${projectId}`;

// Browser storage can be unavailable (private window, blocked data): the tab must work without.
function readVisit(projectId: string): string | null {
  try { return localStorage.getItem(VISIT_KEY(projectId)); } catch { return null; }
}
function writeVisit(projectId: string, iso: string) {
  try { localStorage.setItem(VISIT_KEY(projectId), iso); } catch { /* optional convenience */ }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function when(iso: string): string {
  return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short" });
}

export function PanoramaTab({ project, structure, onOpenTab }: {
  project:   KanbanProject;
  structure: ProjectStructure;
  onOpenTab: (tab: PanoramaTarget) => void;
}) {
  const [goals, setGoals]     = useState<PanoramaGoal[]>([]);
  const [reviews, setReviews] = useState<PanoramaReview[]>([]);
  const [events, setEvents]   = useState<PanoramaEvent[]>([]);
  const [loaded, setLoaded]   = useState(false);
  const [error, setError]     = useState<string | null>(null);
  /** Elodyne is still reading the project's git history: what is shown may be incomplete. */
  const [importing, setImporting] = useState(false);
  const [view, setView]       = useState<"resumen" | "linea" | "nodos">("resumen");

  // The previous visit is fixed for this session so the "what changed" list doesn't vanish
  // the moment the tab opens. It moves forward only when the user presses "Marcar como visto",
  // or when the tab closes AFTER having shown real data to someone who had a previous visit:
  // saving it from a screen that was empty (still loading, history not read yet) would make
  // everything that arrives later look already seen.
  const storedVisit = useMemo(() => readVisit(project.id), [project.id]);
  const [hasVisit, setHasVisit] = useState(storedVisit !== null);
  const [since, setSince] = useState(
    () => storedVisit ?? new Date(Date.now() - FIRST_VISIT_DAYS * DAY_MS).toISOString(),
  );
  const canSaveVisit = useRef(false);
  canSaveVisit.current = hasVisit && loaded && !importing && !error;
  useEffect(() => {
    const save = () => { if (canSaveVisit.current) writeVisit(project.id, new Date().toISOString()); };
    window.addEventListener("pagehide", save);
    return () => { window.removeEventListener("pagehide", save); save(); };
  }, [project.id]);

  const base = `/api/v1/projects/${encodeURIComponent(project.id)}`;
  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ since, limit: String(MAX_EVENTS) });
      const [g, r, a] = await Promise.all([
        apiGet<PanoramaGoal[]>(`${base}/goals`),
        apiGet<PanoramaReview[]>(`${base}/reviews`),
        project.path
          ? apiGet<{ events: PanoramaEvent[]; importing?: boolean }>(`${base}/activity?${params}`)
          : Promise.resolve({ events: [] as PanoramaEvent[], importing: false }),
      ]);
      setGoals(g);
      setReviews(r);
      setEvents(a.events);
      setImporting(a.importing ?? false);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoaded(true);
    }
  }, [base, since, project.path]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (["goals", "activity", "reviews", "people", "*"].includes(resource)) void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  const self = structure.people.find(p => p.is_self);
  const nameOf = useCallback(
    (id: string) => structure.peopleById.get(id)?.name ?? "Alguien",
    [structure.peopleById],
  );
  const summary = useMemo(
    () => summarize({ goals, events, reviews, selfId: self?.id, since, nameOf }),
    [goals, events, reviews, self?.id, since, nameOf],
  );

  function markSeen() {
    const now = new Date().toISOString();
    writeVisit(project.id, now);
    setHasVisit(true);
    setSince(now);
  }

  const { counts, total, alerts, changed, yours } = summary;
  const done = counts.done;
  // The inbox is one row however many items wait in it.
  const attentionRows = alerts.length + (reviews.length > 0 ? 1 : 0);
  const pct = (n: number) => (total > 0 ? `${(n / total) * 100}%` : "0%");

  return (
    <div className="pn-root">
      <div className="pn-views" role="tablist" aria-label="Vista del panorama">
        {([["resumen", "Resumen"], ["linea", "Línea de tiempo"], ["nodos", "Nodos"]] as const).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={view === id}
            className={`pn-view${view === id ? " pn-view--active" : ""}`} onClick={() => setView(id)}>
            {label}
          </button>
        ))}
      </div>

      {view === "linea" && <PanoramaTimeline project={project} structure={structure} />}
      {view === "nodos" && <PanoramaGraph project={project} structure={structure} onOpenTab={onOpenTab} />}
      {view === "resumen" && <>
      {error && <div className="ps-error" role="alert">{error}</div>}

      {/* Where the project stands */}
      <section className="pn-card">
        <h3 className="pn-title">Dónde está el proyecto</h3>
        {!loaded && <p className="pn-muted">Cargando…</p>}
        {loaded && total === 0 && (
          <p className="pn-muted">
            Aún no hay objetivos. Pídele a Claude: <em>«arma los objetivos del proyecto a partir de su plan»</em>
            {" "}y aquí verás el avance.
          </p>
        )}
        {total > 0 && (
          <>
            <div className="pn-bar" role="img" aria-label={`${done} de ${total} objetivos hechos`}>
              <span className="pn-seg pn-seg--done" style={{ width: pct(counts.done) }} />
              <span className="pn-seg pn-seg--in_progress" style={{ width: pct(counts.in_progress) }} />
              <span className="pn-seg pn-seg--blocked" style={{ width: pct(counts.blocked) }} />
            </div>
            <p className="pn-legend">
              <strong>{done}</strong> de {total} hechos
              {counts.in_progress > 0 && <> · {counts.in_progress} en curso</>}
              {counts.blocked > 0 && <> · {counts.blocked} bloqueados</>}
              {counts.todo > 0 && <> · {counts.todo} por hacer</>}
            </p>
          </>
        )}
      </section>

      {/* What needs attention */}
      <section className="pn-card">
        <h3 className="pn-title">Requiere atención{attentionRows > 0 && <span className="pn-count">{attentionRows}</span>}</h3>
        {loaded && alerts.length === 0 && reviews.length === 0 && (
          <p className="pn-muted">Nada pendiente. ✓</p>
        )}
        <ul className="pn-list">
          {reviews.length > 0 && (
            <li>
              <button className="pn-item" onClick={() => onOpenTab("estructura")}>
                <span className="pn-flag">●</span>
                <span><strong>{reviews.length}</strong> {reviews.length === 1 ? "cosa espera" : "cosas esperan"} tu decisión en «Por revisar»</span>
              </button>
            </li>
          )}
          {alerts.map(a => (
            <li key={`${a.kind}-${a.goalId}`}>
              <button className="pn-item" onClick={() => onOpenTab("estructura")}>
                <span className="pn-flag">{a.kind === "overlap" ? "⚠" : a.kind === "stalled" ? "⏸" : "⛔"}</span>
                <span>
                  <strong>{a.title}</strong>
                  {a.kind === "overlap" && <> — {a.people.join(" y ")} trabajaron en lo mismo hace poco: ¿trabajo duplicado?</>}
                  {a.kind === "stalled" && <> — en curso, sin actividad hace {a.days ?? "más de 14"} días</>}
                  {a.kind === "blocked" && <> — marcado como bloqueado</>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* What changed since the last visit */}
      <section className="pn-card">
        <div className="pn-head">
          <h3 className="pn-title">
            Desde tu última visita
            <span className="pn-muted pn-since">{hasVisit ? when(since) : `últimos ${FIRST_VISIT_DAYS} días`}</span>
          </h3>
          <button className="ps-btn" onClick={markSeen} disabled={changed.commits + changed.newGoals + changed.newReviews === 0}>
            Marcar como visto
          </button>
        </div>
        {importing && (
          <p className="pn-muted" role="status">
            Leyendo el historial de git… la primera vez puede tardar un poco. Esto se actualiza solo.
          </p>
        )}
        {loaded && !importing && changed.commits + changed.newGoals + changed.newReviews === 0 && (
          <p className="pn-muted">Sin novedades de otras personas.</p>
        )}
        {changed.commits > 0 && (
          <>
            <p className="pn-legend">
              <strong>{changed.commits}</strong> {changed.commits === 1 ? "commit" : "commits"} de {changed.byPerson.length}{" "}
              {changed.byPerson.length === 1 ? "persona" : "personas"}
              {" "}(<button className="pn-link" onClick={() => onOpenTab("actividad")}>ver actividad</button>)
            </p>
            <ul className="pn-people">
              {changed.byPerson.map(p => {
                const person = p.personId ? structure.peopleById.get(p.personId) : undefined;
                return (
                  <li key={p.key}>
                    {person && <PersonBadge person={person} />}
                    <span>{p.name}</span>
                    <span className="pn-muted">{p.commits}</span>
                  </li>
                );
              })}
            </ul>
            {changed.touchedGoals.length > 0 && (
              <p className="pn-muted">
                En: {changed.touchedGoals.map(g => `${g.title} (+${g.commits})`).join(" · ")}
              </p>
            )}
          </>
        )}
        {changed.newGoals > 0 && <p className="pn-muted">{changed.newGoals} objetivo(s) nuevo(s).</p>}
        {changed.newReviews > 0 && <p className="pn-muted">{changed.newReviews} aviso(s) nuevo(s) por revisar.</p>}
      </section>

      {/* The user's own work */}
      <section className="pn-card">
        <h3 className="pn-title">Para ti</h3>
        {loaded && yours.length === 0 && (
          <p className="pn-muted">{self ? "Nada tuyo parado. ✓" : "Cuando Elodyne te reconozca como autor, aquí verás lo tuyo que se quedó parado."}</p>
        )}
        <ul className="pn-list">
          {yours.map(g => (
            <li key={g.id}>
              <button className="pn-item" onClick={() => onOpenTab("estructura")}>
                <span className="pn-flag">⏸</span>
                <span><strong>{g.title}</strong> — tuyo, sin actividad hace {daysSince(g.last_activity_at) ?? "más de 14"} días</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      </>}
    </div>
  );
}
