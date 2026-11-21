// Home: one card per project with the signals that say which one needs the user today —
// blocked or duplicated goals, the user's own work gone quiet, what others did, and what
// waits in the review inbox. Opening a card opens that project's desktop.
// Design: docs/design/phase-2-living-project-map.md §4.

import { useCallback, useEffect, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopStore } from "../../canvas/layout/store";
import { apiGet } from "../../lib/api/client";
import "./HomeWidget.css";

interface ProjectSignals {
  project_id:        string;
  name:              string;
  color:             string;
  has_folder:        boolean;
  goals:             { total: number; done: number; in_progress: number; blocked: number; todo: number };
  alerts:            { overlap: number; stalled: number; blocked: number };
  yours_stalled:     { id: string; title: string }[];
  open_reviews:      number;
  others:            { commits: number; people: number };
  last_activity_at?: string;
  last_import_at?:   string;
  attention:         number;
}

/** Window the backend uses for "what others did lately". */
const RECENT_DAYS = 7;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function relative(iso?: string): string {
  if (!iso) return "nunca";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.round(hours / 24)} d`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function HomeWidget(_props: WidgetProps) {
  const openProjectDesktop = useDesktopStore(s => s.openProjectDesktop);
  const [cards, setCards] = useState<ProjectSignals[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCards(await apiGet<ProjectSignals[]>("/api/v1/home"));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (["goals", "activity", "reviews", "projects", "people", "*"].includes(resource)) void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  const needing = cards.filter(c => c.attention > 0).length;

  return (
    <div className="hm-root">
      <div className="hm-header">
        <div>
          <h2 className="hm-title">Inicio</h2>
          <p className="hm-sub">
            {!loaded ? "Cargando…"
              : cards.length === 0 ? "Aún no hay proyectos."
              : needing === 0 ? "Ningún proyecto te necesita hoy. ✓"
              : `${plural(needing, "proyecto te necesita", "proyectos te necesitan")} hoy`}
          </p>
        </div>
        <button className="hm-refresh" onClick={() => void load()} title="Volver a calcular">↻</button>
      </div>

      {error && <div className="hm-error" role="alert">{error}</div>}

      <ul className="hm-list">
        {cards.map(c => {
          const { goals, alerts } = c;
          const pct = (n: number) => (goals.total > 0 ? `${(n / goals.total) * 100}%` : "0%");
          const quiet = c.attention === 0;
          return (
            <li key={c.project_id}>
              <button
                className={`hm-card${quiet ? " hm-card--quiet" : ""}`}
                onClick={() => openProjectDesktop(c.project_id, c.name)}
                title="Abrir el escritorio del proyecto"
              >
                <div className="hm-card-head">
                  <span className="hm-dot" style={{ background: c.color }} />
                  <span className="hm-name">{c.name}</span>
                  {!quiet && <span className="hm-attention" title="Cosas que piden tu atención">{c.attention}</span>}
                </div>

                {goals.total > 0 ? (
                  <>
                    <div className="hm-bar" role="img" aria-label={`${goals.done} de ${goals.total} objetivos hechos`}>
                      <span className="hm-seg hm-seg--done" style={{ width: pct(goals.done) }} />
                      <span className="hm-seg hm-seg--in_progress" style={{ width: pct(goals.in_progress) }} />
                      <span className="hm-seg hm-seg--blocked" style={{ width: pct(goals.blocked) }} />
                    </div>
                    <p className="hm-legend">{goals.done} de {goals.total} objetivos hechos · {goals.in_progress} en curso</p>
                  </>
                ) : (
                  <p className="hm-legend">Sin objetivos todavía.</p>
                )}

                <div className="hm-chips">
                  {alerts.blocked > 0 && <span className="hm-chip hm-chip--danger">⛔ {plural(alerts.blocked, "bloqueado", "bloqueados")}</span>}
                  {alerts.overlap > 0 && (
                    <span className="hm-chip hm-chip--warn" title="Dos o más personas trabajaron en el mismo objetivo">
                      ⚠ {alerts.overlap} con varias personas
                    </span>
                  )}
                  {alerts.stalled > 0 && <span className="hm-chip">⏸ {plural(alerts.stalled, "parado", "parados")}</span>}
                  {c.open_reviews > 0 && <span className="hm-chip hm-chip--info">● {c.open_reviews} por revisar</span>}
                  {c.others.commits > 0 && (
                    <span className="hm-chip" title={`Últimos ${RECENT_DAYS} días`}>
                      {plural(c.others.commits, "commit", "commits")} de {plural(c.others.people, "persona", "personas")}
                    </span>
                  )}
                </div>

                {c.yours_stalled.length > 0 && (
                  <p className="hm-yours">Tuyo parado: {c.yours_stalled.map(g => g.title).join(", ")}</p>
                )}
                {quiet && <p className="hm-legend">Todo tranquilo. ✓</p>}

                <p className="hm-foot">
                  {c.has_folder ? `git leído ${relative(c.last_import_at)}` : "sin carpeta vinculada"}
                  {c.last_activity_at && ` · último commit ${relative(c.last_activity_at)}`}
                </p>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
