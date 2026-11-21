import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api/client";
import type {
  Module, ModuleOverview, ModulePath, ModuleRelation, ModuleRelationType, Person,
} from "../../lib/types/structure";

/** Data-changed resources that can alter a project's modules or the people list. */
const STRUCTURE_RESOURCES = new Set(["modules", "people", "knowledge", "projects", "*"]);

const EMPTY_OVERVIEW: ModuleOverview = { modules: [], relations: [], maintainers: [] };

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Modules (with relations and maintainers) of one project, plus every person.
 * People are loaded even without a project so task authors can always be shown.
 */
export function useProjectStructure(projectId: string | null) {
  const [overview, setOverview] = useState<ModuleOverview>(EMPTY_OVERVIEW);
  const [people,   setPeople]   = useState<Person[]>([]);
  const [error,    setError]    = useState<string | null>(null);

  // Ignore responses for a project that is no longer selected.
  const projectRef = useRef(projectId);
  projectRef.current = projectId;

  const reload = useCallback(async () => {
    const requested = projectRef.current;
    try {
      const [ov, ppl] = await Promise.all([
        requested
          ? apiGet<ModuleOverview>(`/api/v1/projects/${encodeURIComponent(requested)}/modules`)
          : Promise.resolve(EMPTY_OVERVIEW),
        apiGet<Person[]>("/api/v1/people"),
      ]);
      if (projectRef.current !== requested) return;
      setOverview(ov ?? EMPTY_OVERVIEW);
      setPeople(ppl ?? []);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    setOverview(EMPTY_OVERVIEW);
    void reload();
  }, [projectId, reload]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (STRUCTURE_RESOURCES.has(resource)) void reload();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [reload]);

  /** Runs a mutation, reloads, and surfaces errors; resolves `false` on failure. */
  const mutate = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await action();
      await reload();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  }, [reload]);

  const createModule = useCallback((title: string, description: string) => mutate(() => {
    if (!projectRef.current) throw new Error("no project selected");
    return apiPost<Module>(`/api/v1/projects/${encodeURIComponent(projectRef.current)}/modules`, {
      title, ...(description.trim() ? { description } : {}),
    });
  }), [mutate]);

  const updateModule = useCallback(
    (id: string, patch: { title?: string; description?: string; paths?: ModulePath[] }) =>
      mutate(() => apiPatch<Module>(`/api/v1/modules/${encodeURIComponent(id)}`, patch)),
    [mutate],
  );

  const deleteModule = useCallback(
    (id: string) => mutate(() => apiDelete(`/api/v1/modules/${encodeURIComponent(id)}`)),
    [mutate],
  );

  const addLink = useCallback(
    (fromId: string, toId: string, relation: ModuleRelationType | "maintains") =>
      mutate(() => apiPost("/api/v1/knowledge/links", { from_id: fromId, to_id: toId, relation_type: relation })),
    [mutate],
  );

  const removeLink = useCallback(
    (link: ModuleRelation) => mutate(() => apiDelete(`/api/v1/knowledge/links/${encodeURIComponent(link.id)}`)),
    [mutate],
  );

  const modulesById = useMemo(
    () => new Map(overview.modules.map(m => [m.id, m])),
    [overview.modules],
  );
  const peopleById = useMemo(() => new Map(people.map(p => [p.id, p])), [people]);
  const self = useMemo(() => people.find(p => p.is_self) ?? null, [people]);

  return {
    projectId,
    ...overview,
    people, self, modulesById, peopleById,
    error, clearError: () => setError(null),
    reload, createModule, updateModule, deleteModule, addLink, removeLink,
  };
}

export type ProjectStructure = ReturnType<typeof useProjectStructure>;

/** Lets deeply nested task cards read modules and people without prop drilling. */
export const ProjectStructureContext = createContext<ProjectStructure | null>(null);

export function useStructureContext(): ProjectStructure | null {
  return useContext(ProjectStructureContext);
}
