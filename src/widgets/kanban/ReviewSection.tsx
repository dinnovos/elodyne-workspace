// "Por revisar" section of the Estructura tab: what Elodyne or Claude is not sure about,
// waiting for one click — two people that may be the same, something Claude recorded without
// knowing where it belongs, a question. Nothing here is applied until the user decides.

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "../../lib/api/client";
import { confirm } from "../../hooks/useConfirm";
import type { KanbanProject } from "../../lib/types/project";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { ModulePicker, ProvenanceBadge } from "../_shared/structure/StructureBits";

type ReviewKind = "person_merge" | "placement" | "question";

interface ReviewItem {
  id:               string;
  kind:             ReviewKind;
  title:            string;
  detail:           string;
  payload:          Record<string, unknown>;
  created_by:       string;
  created_by_name?: string;
  agent_context?:   string;
  created_at:       string;
}

interface GoalOption {
  id:    string;
  title: string;
}

interface ResolveBody {
  action:      "accept" | "dismiss";
  swap?:       boolean;
  goal_id?:    string;
  module_ids?: string[];
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function text(payload: Record<string, unknown>, key: string): string {
  const v = payload[key];
  return typeof v === "string" ? v : "";
}

export function ReviewSection({ project, structure }: {
  project:   KanbanProject;
  structure: ProjectStructure;
}) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [goals, setGoals] = useState<GoalOption[]>([]);
  const [error, setError] = useState<string | null>(null);

  const projectPath = `/api/v1/projects/${encodeURIComponent(project.id)}`;
  const load = useCallback(async () => {
    try {
      const open = await apiGet<ReviewItem[]>(`${projectPath}/reviews`);
      setItems(open);
      // Goals are only needed to place something, so they are fetched only then.
      if (open.some(i => i.kind === "placement")) {
        setGoals(await apiGet<GoalOption[]>(`${projectPath}/goals`));
      }
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [projectPath]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (["reviews", "people", "knowledge", "*"].includes(resource)) void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  async function resolve(item: ReviewItem, body: ResolveBody) {
    try {
      await apiPost(`/api/v1/reviews/${encodeURIComponent(item.id)}/resolve`, body);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (items.length === 0 && !error) return null;

  return (
    <section className="ps-section rv-section">
      <div className="ps-section-header">
        <div>
          <h3 className="ps-section-title">
            Por revisar<span className="gs-alert-count" title="Pendientes">{items.length}</span>
          </h3>
          <p className="ps-section-hint">
            Cosas de las que Elodyne o Claude no están seguros. Nada se aplica hasta que lo decidas.
          </p>
        </div>
      </div>

      {error && (
        <div className="ps-error" role="alert">
          {error}
          <button className="ps-error-close" aria-label="Cerrar" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      <ul className="rv-list">
        {items.map(item => (
          <li key={item.id} className="rv-item">
            <div className="rv-head">
              <span className="rv-title">{item.title}</span>
              <ProvenanceBadge
                createdBy={item.created_by}
                createdByName={item.created_by_name}
                agentContext={item.agent_context}
                date={item.created_at}
              />
            </div>
            {item.detail && <p className="ps-hint">{item.detail}</p>}
            {item.agent_context && <p className="rv-context">{item.agent_context}</p>}

            {item.kind === "person_merge" && <MergeActions item={item} onResolve={resolve} />}
            {item.kind === "placement" && (
              <PlacementActions item={item} goals={goals} structure={structure} onResolve={resolve} />
            )}
            {item.kind === "question" && (
              <div className="ps-actions">
                <button className="ps-btn" onClick={() => void resolve(item, { action: "dismiss" })}>Descartar</button>
                <button className="ps-btn ps-btn--primary" onClick={() => void resolve(item, { action: "accept" })}>Resuelta</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function MergeActions({ item, onResolve }: {
  item:      ReviewItem;
  onResolve: (item: ReviewItem, body: ResolveBody) => Promise<void>;
}) {
  const keepName  = text(item.payload, "keep_name");
  const mergeName = text(item.payload, "merge_name");

  const merge = (swap: boolean) => {
    const [into, from] = swap ? [mergeName, keepName] : [keepName, mergeName];
    confirm({
      title: "Fusionar personas",
      message: `«${from}» se fusiona en «${into}»: sus commits, tareas y notas pasan a «${into}». No se puede deshacer.`,
      confirmLabel: "Fusionar",
      danger: true,
      onConfirm: () => void onResolve(item, { action: "accept", swap }),
    });
  };

  return (
    <div className="ps-actions">
      <button className="ps-btn" onClick={() => void onResolve(item, { action: "dismiss" })}>No son la misma</button>
      <button className="ps-btn" onClick={() => merge(true)}>Fusionar en «{mergeName}»</button>
      <button className="ps-btn ps-btn--primary" onClick={() => merge(false)}>Fusionar en «{keepName}»</button>
    </div>
  );
}

function PlacementActions({ item, goals, structure, onResolve }: {
  item:      ReviewItem;
  goals:     GoalOption[];
  structure: ProjectStructure;
  onResolve: (item: ReviewItem, body: ResolveBody) => Promise<void>;
}) {
  const suggestedModules = Array.isArray(item.payload.suggested_module_ids)
    ? (item.payload.suggested_module_ids as unknown[]).filter((m): m is string => typeof m === "string")
    : [];
  const [goalId, setGoalId]   = useState(text(item.payload, "suggested_goal_id"));
  const [modules, setModules] = useState<string[]>(suggestedModules);
  const nothingChosen = !goalId && modules.length === 0;

  return (
    <div className="rv-place">
      {goals.length > 0 && (
        <select className="ps-select" aria-label="Objetivo" value={goalId} onChange={e => setGoalId(e.target.value)}>
          <option value="">Sin objetivo</option>
          {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
        </select>
      )}
      {structure.modules.length > 0 && (
        <ModulePicker modules={structure.modules} selected={modules} onChange={setModules} />
      )}
      <div className="ps-actions">
        <button className="ps-btn" onClick={() => void onResolve(item, { action: "dismiss" })}>Dejar como está</button>
        <button
          className="ps-btn ps-btn--primary"
          disabled={nothingChosen}
          title={nothingChosen ? "Elige un objetivo o un módulo" : undefined}
          onClick={() => void onResolve(item, {
            action: "accept",
            ...(goalId ? { goal_id: goalId } : {}),
            module_ids: modules,
          })}
        >
          Colocar
        </button>
      </div>
    </div>
  );
}
