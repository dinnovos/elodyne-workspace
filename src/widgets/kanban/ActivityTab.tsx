// "Actividad" tab of a project: what actually happened, read from git — commits and merges
// by everyone (not only the user), grouped by day, plus the active branches (who is working
// on what right now). Nobody has to record anything for their work to show up here.
// Design: docs/design/phase-2-living-project-map.md §4-§5.

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "../../lib/api/client";
import type { KanbanProject } from "../../lib/types/project";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { ModuleChips, PersonBadge, PersonPicker } from "../_shared/structure/StructureBits";
import "./ActivityTab.css";

interface ActivityEvent {
  sha:          string;
  kind:         "commit" | "merge";
  author_name:  string;
  person_id?:   string;
  occurred_at:  string;
  title:        string;
  body:         string;
  files:        string[];
  files_total:  number;
  module_ids:   string[];
}

interface GitBranch {
  name:           string;
  remote:         boolean;
  last_commit_at: string;
  author_name:    string;
  person_id?:     string;
  title:          string;
}

interface ImportState {
  last_import_at?: string;
  last_fetch_at?:  string;
  last_error?:     string;
}

/** Periods offered by the filter, in days. */
const PERIODS = [7, 14, 30, 90] as const;
const DEFAULT_PERIOD = 14;
const MAX_EVENTS = 500;
/** Files listed when an event is expanded. */
const MAX_FILES_SHOWN = 25;
const DAY_MS = 86_400_000;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - DAY_MS);
  if (d.toDateString() === today.toDateString()) return "Hoy";
  if (d.toDateString() === yesterday.toDateString()) return "Ayer";
  return d.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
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

export function ActivityTab({ project, structure }: {
  project:   KanbanProject;
  structure: ProjectStructure;
}) {
  const [events, setEvents]     = useState<ActivityEvent[]>([]);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [importState, setImportState] = useState<ImportState>({});
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [loading, setLoading]   = useState(true);
  const [busy, setBusy]         = useState<"import" | "fetch" | null>(null);
  const [error, setError]       = useState<string | null>(null);
  const [period, setPeriod]     = useState<number>(DEFAULT_PERIOD);
  const [personId, setPersonId] = useState("");
  const [moduleId, setModuleId] = useState("");
  const [openSha, setOpenSha]   = useState<string | null>(null);

  const hasFolder = !!project.path;

  const load = useCallback(async () => {
    if (!hasFolder) { setLoading(false); return; }
    const params = new URLSearchParams({
      since: new Date(Date.now() - period * DAY_MS).toISOString(),
      limit: String(MAX_EVENTS),
    });
    if (personId) params.set("person_id", personId);
    if (moduleId) params.set("module_id", moduleId);
    try {
      const [act, br] = await Promise.all([
        apiGet<{ events: ActivityEvent[]; import: ImportState; import_error?: string | null; importing?: boolean }>(
          `/api/v1/projects/${encodeURIComponent(project.id)}/activity?${params}`),
        apiGet<{ branches: GitBranch[] }>(`/api/v1/projects/${encodeURIComponent(project.id)}/branches`),
      ]);
      setEvents(act.events);
      setImportState(act.import);
      setImportError(act.import_error ?? null);
      setImporting(act.importing ?? false);
      setBranches(br.branches);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [project.id, hasFolder, period, personId, moduleId]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource === "activity" || resource === "people" || resource === "modules") void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  async function refresh(fetch: boolean) {
    setBusy(fetch ? "fetch" : "import");
    setError(null);
    try {
      await apiPost(`/api/v1/projects/${encodeURIComponent(project.id)}/activity/refresh`, { fetch });
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  // Group by local day, newest first (events already come sorted).
  const days = useMemo(() => {
    const groups: { day: string; items: ActivityEvent[] }[] = [];
    for (const e of events) {
      const day = new Date(e.occurred_at).toDateString();
      const last = groups[groups.length - 1];
      if (last && last.day === day) last.items.push(e);
      else groups.push({ day, items: [e] });
    }
    return groups;
  }, [events]);

  const recentBranches = branches.filter(b =>
    Date.now() - new Date(b.last_commit_at).getTime() < period * DAY_MS
    && (!personId || b.person_id === personId));
  const nameOf = (pid: string | undefined, fallback: string) =>
    (pid && structure.peopleById.get(pid)?.name) || fallback;

  if (!hasFolder) {
    return (
      <div className="at-root">
        <div className="at-empty">
          Este proyecto no tiene carpeta. Vincúlala (menú ⋮ del proyecto o pestaña «Info») y aquí verás
          lo que cada persona hizo en el código, sin que nadie tenga que registrarlo.
        </div>
      </div>
    );
  }

  return (
    <div className="at-root">
      <div className="at-toolbar">
        <select className="at-select" aria-label="Periodo" value={period} onChange={e => setPeriod(Number(e.target.value))}>
          {PERIODS.map(d => <option key={d} value={d}>Últimos {d} días</option>)}
        </select>
        <PersonPicker
          className="at-select"
          people={structure.people}
          value={personId}
          onChange={setPersonId}
          emptyLabel="Todas las personas"
        />
        {structure.modules.length > 0 && (
          <select className="at-select" aria-label="Módulo" value={moduleId} onChange={e => setModuleId(e.target.value)}>
            <option value="">Todos los módulos</option>
            {structure.modules.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        )}
        <span className="at-spacer" />
        <span className="at-status" title={importState.last_fetch_at ? `Último fetch: ${relative(importState.last_fetch_at)}` : undefined}>
          Actualizado {relative(importState.last_import_at)}
        </span>
        <button className="at-btn" disabled={!!busy} onClick={() => void refresh(false)}>
          {busy === "import" ? "Leyendo…" : "Actualizar"}
        </button>
        <button
          className="at-btn"
          disabled={!!busy}
          title="Ejecuta git fetch para ver las ramas que otros subieron. Solo actualiza referencias en .git; no toca tus archivos."
          onClick={() => void refresh(true)}
        >
          {busy === "fetch" ? "Trayendo…" : "Traer cambios del equipo"}
        </button>
      </div>

      {(error || importError) && <div className="at-error" role="alert">{error ?? importError}</div>}
      {importing && <div className="at-hint" role="status">Leyendo el historial de git… la primera vez puede tardar un poco. Esta pantalla se actualiza sola.</div>}

      <div className="at-body">
        <div className="at-timeline">
          {loading && <div className="at-empty">Cargando…</div>}
          {!loading && !importing && events.length === 0 && (
            <div className="at-empty">No hay commits en este periodo con estos filtros.</div>
          )}
          {days.map(group => (
            <section key={group.day} className="at-day">
              <h4 className="at-day-title">{dayLabel(group.items[0].occurred_at)}</h4>
              <ul className="at-list">
                {group.items.map(e => {
                  const person = e.person_id ? structure.peopleById.get(e.person_id) : undefined;
                  const open = openSha === e.sha;
                  return (
                    <li key={e.sha} className={`at-event${e.kind === "merge" ? " at-event--merge" : ""}`}>
                      <button className="at-event-row" onClick={() => setOpenSha(open ? null : e.sha)} aria-expanded={open}>
                        <span className="at-time">{timeLabel(e.occurred_at)}</span>
                        {person ? <PersonBadge person={person} /> : <span className="at-badge-placeholder" />}
                        <span className="at-who">{nameOf(e.person_id, e.author_name)}</span>
                        <span className="at-title">{e.kind === "merge" ? "⑃ " : ""}{e.title}</span>
                        <ModuleChips moduleIds={e.module_ids} modulesById={structure.modulesById} compact />
                        <span className="at-files">{e.files_total} arch.</span>
                      </button>
                      {open && (
                        <div className="at-detail">
                          <div className="at-sha">{e.sha}</div>
                          {e.body && <pre className="at-message">{e.body}</pre>}
                          {e.files.length > 0 && (
                            <ul className="at-file-list">
                              {e.files.slice(0, MAX_FILES_SHOWN).map(f => <li key={f}>{f}</li>)}
                              {e.files_total > MAX_FILES_SHOWN && <li className="at-more">… y {e.files_total - MAX_FILES_SHOWN} más</li>}
                            </ul>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <aside className="at-branches">
          <h4 className="at-day-title">Ramas activas</h4>
          {recentBranches.length === 0 && <div className="at-hint">Ninguna en este periodo.</div>}
          <ul className="at-branch-list">
            {recentBranches.map(b => {
              const person = b.person_id ? structure.peopleById.get(b.person_id) : undefined;
              return (
                <li key={`${b.remote}-${b.name}`} className="at-branch" title={b.title}>
                  <span className="at-branch-name">{b.name}</span>
                  <span className="at-branch-meta">
                    {person && <PersonBadge person={person} />}
                    {nameOf(b.person_id, b.author_name)} · {relative(b.last_commit_at)}
                  </span>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}
