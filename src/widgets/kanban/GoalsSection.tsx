// "Objetivos" section of the Estructura tab: what the project must achieve, as a tree, with
// a status computed from the linked work (commits, tasks, sub-goals) and the alerts that
// matter — two people on the same goal, or a goal that stalled.

import { useCallback, useEffect, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api/client";
import { confirm } from "../../hooks/useConfirm";
import type { KanbanProject } from "../../lib/types/project";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { PersonBadge, ProvenanceBadge } from "../_shared/structure/StructureBits";

type GoalStatus = "todo" | "in_progress" | "done" | "blocked" | "dropped";

interface Goal {
  id:               string;
  parent_id?:       string;
  title:            string;
  description:      string;
  status:           GoalStatus;
  status_override?: GoalStatus;
  terms:            string[];
  due_date?:        string;
  owner_ids:        string[];
  contributor_ids:  string[];
  commits:          number;
  last_activity_at?: string;
  tasks:            { todo: number; doing: number; done: number };
  stalled:          boolean;
  overlap:          boolean;
  source?:          string;
  created_by?:      string;
  created_by_name?: string;
  created_at?:      string;
}

interface LinkedCommit {
  sha:         string;
  author_name: string;
  person_id?:  string;
  occurred_at: string;
  title:       string;
}

const STATUS_LABELS: Record<GoalStatus, string> = {
  todo:        "Por hacer",
  in_progress: "En curso",
  done:        "Hecho",
  blocked:     "Bloqueado",
  dropped:     "Descartado",
};
const STATUSES = Object.keys(STATUS_LABELS) as GoalStatus[];
/** Commits shown when a goal is expanded. */
const LINKED_COMMITS_SHOWN = 8;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function shortDate(iso?: string): string {
  return iso ? new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short" }) : "";
}

export function GoalsSection({ project, structure }: {
  project:   KanbanProject;
  structure: ProjectStructure;
}) {
  const [goals, setGoals]     = useState<Goal[]>([]);
  const [error, setError]     = useState<string | null>(null);
  const [openId, setOpenId]   = useState<string | null>(null);
  const [adding, setAdding]   = useState(false);
  const [newTitle, setNewTitle]   = useState("");
  const [newParent, setNewParent] = useState("");

  const base = `/api/v1/projects/${encodeURIComponent(project.id)}/goals`;
  const load = useCallback(async () => {
    try {
      setGoals(await apiGet<Goal[]>(base));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [base]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (["goals", "activity", "kanban", "people", "*"].includes(resource)) void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function create() {
    if (!newTitle.trim()) return;
    await run(() => apiPost(base, { title: newTitle.trim(), ...(newParent ? { parent_id: newParent } : {}) }));
    setNewTitle("");
    setAdding(false);
  }

  const depth = (g: Goal) => {
    let d = 0;
    let cur = g.parent_id;
    while (cur && d < 8) { d += 1; cur = goals.find(x => x.id === cur)?.parent_id; }
    return d;
  };
  const alerts = goals.filter(g => g.overlap || g.stalled).length;

  return (
    <section className="ps-section">
      <div className="ps-section-header">
        <div>
          <h3 className="ps-section-title">
            Objetivos{alerts > 0 && <span className="gs-alert-count" title="Objetivos con alertas">⚠ {alerts}</span>}
          </h3>
          <p className="ps-section-hint">
            Lo que el proyecto debe lograr. El estado se calcula solo con los commits, tareas y
            sub-objetivos enlazados; puedes fijarlo a mano.
          </p>
        </div>
        {!adding && <button className="ps-btn ps-btn--primary" onClick={() => setAdding(true)}>+ Objetivo</button>}
      </div>

      {error && (
        <div className="ps-error" role="alert">
          {error}
          <button className="ps-error-close" aria-label="Cerrar" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      {adding && (
        <div className="ps-create">
          <input className="ps-input" placeholder="Qué hay que lograr" value={newTitle} autoFocus
            onChange={e => setNewTitle(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") void create(); if (e.key === "Escape") setAdding(false); }} />
          {goals.length > 0 && (
            <select className="ps-select" value={newParent} onChange={e => setNewParent(e.target.value)}>
              <option value="">Objetivo principal</option>
              {goals.map(g => <option key={g.id} value={g.id}>{"  ".repeat(depth(g))}Dentro de: {g.title}</option>)}
            </select>
          )}
          <div className="ps-actions">
            <button className="ps-btn" onClick={() => setAdding(false)}>Cancelar</button>
            <button className="ps-btn ps-btn--primary" disabled={!newTitle.trim()} onClick={() => void create()}>Crear</button>
          </div>
        </div>
      )}

      {goals.length === 0 && !adding && (
        <div className="ps-empty">
          Sin objetivos todavía. Pídele a Claude: <em>«arma los objetivos del proyecto a partir de su plan»</em>
          {" "}(o que los proponga si no hay plan). Los commits que los mencionen se enlazarán solos.
        </div>
      )}

      <ul className="ps-module-list">
        {goals.map(g => (
          <GoalRow
            key={g.id}
            goal={g}
            depth={depth(g)}
            project={project}
            structure={structure}
            open={openId === g.id}
            onToggle={() => setOpenId(v => (v === g.id ? null : g.id))}
            onStatus={status => void run(() => apiPatch(`/api/v1/goals/${encodeURIComponent(g.id)}`, { status }))}
            onDelete={() => confirm({
              title: "Eliminar objetivo",
              message: `¿Eliminar «${g.title}»? Sus sub-objetivos suben un nivel; commits y tareas se conservan.`,
              confirmLabel: "Eliminar",
              danger: true,
              onConfirm: () => void run(() => apiDelete(`/api/v1/goals/${encodeURIComponent(g.id)}`)),
            })}
          />
        ))}
      </ul>
    </section>
  );
}

function GoalRow({ goal, depth, project, structure, open, onToggle, onStatus, onDelete }: {
  goal:      Goal;
  depth:     number;
  project:   KanbanProject;
  structure: ProjectStructure;
  open:      boolean;
  onToggle:  () => void;
  onStatus:  (status: GoalStatus | null) => void;
  onDelete:  () => void;
}) {
  const [commits, setCommits] = useState<LinkedCommit[] | null>(null);

  useEffect(() => {
    if (!open) return;
    const params = new URLSearchParams({ goal_id: goal.id, limit: String(LINKED_COMMITS_SHOWN) });
    apiGet<{ events: LinkedCommit[] }>(`/api/v1/projects/${encodeURIComponent(project.id)}/activity?${params}`)
      .then(r => setCommits(r.events))
      .catch(() => setCommits([]));
  }, [open, goal.id, goal.commits, project.id]);

  const people = (ids: string[]) => ids
    .map(id => structure.peopleById.get(id))
    .filter((p): p is NonNullable<typeof p> => !!p);
  const contributors = people(goal.contributor_ids);
  const t = goal.tasks;
  const totalTasks = t.todo + t.doing + t.done;

  return (
    <li className={`ps-module gs-goal${open ? " ps-module--open" : ""}`} style={{ marginLeft: depth * 16 }}>
      <button className="ps-module-summary" onClick={onToggle} aria-expanded={open}>
        <span className={`gs-status gs-status--${goal.status}`}>{STATUS_LABELS[goal.status]}</span>
        <span className="ps-module-title">{goal.title}</span>
        <ProvenanceBadge createdBy={goal.created_by} createdByName={goal.created_by_name} date={goal.created_at} />
        {goal.overlap && <span className="gs-flag gs-flag--overlap" title="Dos o más personas hicieron commits en este objetivo en los últimos días: ¿trabajo duplicado?">⚠ varias personas</span>}
        {goal.stalled && <span className="gs-flag" title="En curso pero sin actividad hace más de dos semanas">⏸ parado</span>}
        {goal.commits > 0 && <span className="ps-module-count">{goal.commits} commits · {shortDate(goal.last_activity_at)}</span>}
        {totalTasks > 0 && <span className="ps-module-count">{t.done}/{totalTasks} tareas</span>}
        <span className="ps-module-maintainers">
          {contributors.slice(0, 4).map(p => <PersonBadge key={p.id} person={p} />)}
        </span>
      </button>

      {open && (
        <div className="ps-editor">
          {goal.description && <p className="ps-hint">{goal.description}</p>}
          <div className="gs-meta">
            <label className="ps-label">Estado</label>
            <select
              className="ps-select gs-status-select"
              value={goal.status_override ?? ""}
              onChange={e => onStatus(e.target.value ? e.target.value as GoalStatus : null)}
            >
              <option value="">Automático ({STATUS_LABELS[goal.status]})</option>
              {STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </select>
          </div>
          {goal.owner_ids.length > 0 && (
            <p className="ps-hint">Responsable: {people(goal.owner_ids).map(p => p.name).join(", ")}</p>
          )}
          {goal.terms.length > 0 && (
            <p className="ps-hint">Se enlaza con commits que mencionan: {goal.terms.map(term => `«${term}»`).join(", ")}</p>
          )}
          {goal.source && <p className="ps-hint">Origen: {goal.source}</p>}

          <label className="ps-label">Últimos commits</label>
          {commits === null && <p className="ps-hint">Cargando…</p>}
          {commits?.length === 0 && <p className="ps-hint">Ninguno enlazado todavía.</p>}
          <ul className="ps-rel-list">
            {commits?.map(c => {
              const person = c.person_id ? structure.peopleById.get(c.person_id) : undefined;
              return (
                <li key={c.sha} className="ps-rel">
                  <span className="ps-person">
                    {person && <PersonBadge person={person} />}
                    <span className="gs-commit-date">{shortDate(c.occurred_at)}</span>
                    {c.title}
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="ps-actions">
            <button className="ps-btn ps-btn--danger" onClick={onDelete}>Eliminar</button>
          </div>
        </div>
      )}
    </li>
  );
}
