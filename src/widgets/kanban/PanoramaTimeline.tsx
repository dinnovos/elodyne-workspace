// Timeline view of the Panorama: what happened, when and who did it — a few readable lines
// per day (commits grouped by person and goal, decisions, new goals), filterable by period,
// person, module and goal. Read-only.
// Design: docs/design/phase-2-living-project-map.md §4.

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet } from "../../lib/api/client";
import type { KanbanProject } from "../../lib/types/project";
import { listNodes } from "../knowledge/api";
import { NODE_TYPE_LABELS } from "../knowledge/types";
import type { NodeType } from "../knowledge/types";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { PersonBadge, PersonPicker, ProvenanceBadge } from "../_shared/structure/StructureBits";
import { openInKnowledge } from "../_shared/structure/openInKnowledge";
import { STRUCTURAL_NODE_TYPES } from "./StructureSections";
import {
  buildTimeline, dayLabel,
  type CommitGroup, type NodeEntry, type TimelineEvent, type TimelineGoal, type TimelineNode,
} from "./panoramaTimelineModel";

const DAY_MS = 86_400_000;
const PERIODS = [7, 14, 30, 90] as const;
const DEFAULT_PERIOD = 14;
/// Commits fetched for the period; a busy repo can exceed it.
const MAX_EVENTS = 1000;
const MAX_NODES = 500;
/** Commit titles listed when a group is expanded. */
const MAX_TITLES_SHOWN = 12;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
}

export function PanoramaTimeline({ project, structure }: {
  project:   KanbanProject;
  structure: ProjectStructure;
}) {
  const [goals, setGoals]   = useState<TimelineGoal[]>([]);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [nodes, setNodes]   = useState<TimelineNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError]   = useState<string | null>(null);
  const [period, setPeriod] = useState<number>(DEFAULT_PERIOD);
  const [personId, setPersonId] = useState("");
  const [moduleId, setModuleId] = useState("");
  const [goalId, setGoalId]     = useState("");
  const [openKey, setOpenKey]   = useState<string | null>(null);

  const base = `/api/v1/projects/${encodeURIComponent(project.id)}`;
  const sinceMs = useMemo(() => Date.now() - period * DAY_MS, [period]);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ since: new Date(sinceMs).toISOString(), limit: String(MAX_EVENTS) });
      const [g, a, n] = await Promise.all([
        apiGet<TimelineGoal[]>(`${base}/goals`),
        project.path
          ? apiGet<{ events: TimelineEvent[]; importing?: boolean }>(`${base}/activity?${params}`)
          : Promise.resolve({ events: [] as TimelineEvent[], importing: false }),
        listNodes({ project_id: project.id, limit: MAX_NODES, sort_by: "created_at", sort_dir: "desc" }),
      ]);
      setGoals(g);
      setEvents(a.events);
      setImporting(a.importing ?? false);
      setNodes(n.filter(x => !STRUCTURAL_NODE_TYPES.has(x.node_type)));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [base, sinceMs, project.id, project.path]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (["activity", "goals", "knowledge", "people", "modules", "*"].includes(resource)) void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  const nameOf = useCallback((id: string) => structure.peopleById.get(id)?.name ?? "Alguien", [structure.peopleById]);
  const days = useMemo(() => buildTimeline({
    goals, events, nodes, sinceMs, nameOf,
    filters: { personId, moduleId, goalId },
    moduleTitleOf: id => structure.modulesById.get(id)?.title,
  }), [goals, events, nodes, sinceMs, nameOf, personId, moduleId, goalId, structure.modulesById]);

  const person = (id?: string) => (id ? structure.peopleById.get(id) : undefined);
  const capped = events.length >= MAX_EVENTS;

  return (
    <div className="pt-root">
      <div className="pt-toolbar">
        <select className="ps-select pt-select" aria-label="Periodo" value={period} onChange={e => setPeriod(Number(e.target.value))}>
          {PERIODS.map(d => <option key={d} value={d}>Últimos {d} días</option>)}
        </select>
        <PersonPicker className="ps-select pt-select" people={structure.people} value={personId} onChange={setPersonId} emptyLabel="Todas las personas" />
        {structure.modules.length > 0 && (
          <select className="ps-select pt-select" aria-label="Módulo" value={moduleId} onChange={e => setModuleId(e.target.value)}>
            <option value="">Todos los módulos</option>
            {structure.modules.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        )}
        {goals.length > 0 && (
          <select className="ps-select pt-select" aria-label="Objetivo" value={goalId} onChange={e => setGoalId(e.target.value)}>
            <option value="">Todos los objetivos</option>
            {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select>
        )}
      </div>

      {error && <div className="ps-error" role="alert">{error}</div>}
      {loading && <p className="pn-muted">Cargando…</p>}
      {importing && <p className="pn-muted" role="status">Leyendo el historial de git… la primera vez puede tardar un poco. Esto se actualiza solo.</p>}
      {!loading && !importing && days.length === 0 && <p className="pn-muted">Nada en este periodo con estos filtros.</p>}
      {goalId && <p className="pn-muted">Con un objetivo elegido solo se muestran sus commits; las decisiones no se filtran por objetivo.</p>}
      {capped && <p className="pn-muted">Se leyeron los últimos {MAX_EVENTS} commits del periodo; los más antiguos pueden faltar.</p>}

      {days.map(d => (
        <section key={d.day} className="pt-day">
          <h4 className="pt-day-title">{dayLabel(d.day)}</h4>
          <ul className="pt-list">
            {d.items.map(item => {
              if (item.kind === "commits") {
                const g: CommitGroup = item;
                const p = person(g.personId);
                const open = openKey === g.key;
                return (
                  <li key={g.key} className="pt-item">
                    <button className="pt-row" onClick={() => setOpenKey(open ? null : g.key)} aria-expanded={open}>
                      <span className="pt-time">{timeLabel(g.at)}</span>
                      {p ? <PersonBadge person={p} /> : <span className="pt-badge-gap" />}
                      <span className="pt-text">
                        <strong>{g.name}</strong>: {g.commits.length} {g.commits.length === 1 ? "commit" : "commits"}
                        {g.target && <> en <span className={`pt-target pt-target--${g.target.type}`}>{g.target.title}</span></>}
                      </span>
                    </button>
                    {open && (
                      <ul className="pt-commits">
                        {g.commits.slice(0, MAX_TITLES_SHOWN).map(c => <li key={c.sha}>{c.title}</li>)}
                        {g.commits.length > MAX_TITLES_SHOWN && <li className="pn-muted">… y {g.commits.length - MAX_TITLES_SHOWN} más</li>}
                      </ul>
                    )}
                  </li>
                );
              }
              if (item.kind === "node") {
                const n: NodeEntry = item;
                const p = person(n.personId);
                const label = NODE_TYPE_LABELS[n.nodeType as NodeType] ?? n.nodeType;
                return (
                  <li key={n.key} className="pt-item">
                    <button className="pt-row" onClick={() => openInKnowledge(n.nodeId)} title="Abrir en Knowledge">
                      <span className="pt-time">{timeLabel(n.at)}</span>
                      {p ? <PersonBadge person={p} /> : <span className="pt-badge-gap" />}
                      <span className="pt-text">
                        <span className="pt-node-type">{label}</span> «{n.title}»
                        {n.name && <span className="pn-muted"> — {n.name}</span>}
                      </span>
                      <ProvenanceBadge createdBy={n.byAgent ? "agent" : "user"} createdByName={n.byAgent ? "Claude" : undefined} />
                    </button>
                  </li>
                );
              }
              return (
                <li key={item.key} className="pt-item">
                  <div className="pt-row pt-row--static">
                    <span className="pt-time">{timeLabel(item.at)}</span>
                    <span className="pt-badge-gap" />
                    <span className="pt-text">★ Nuevo objetivo: <strong>{item.title}</strong></span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
