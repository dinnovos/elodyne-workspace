import { useCallback, useEffect, useReducer, useRef } from "react";
import { apiDelete, apiGet, apiPatch, apiPatchVoid, apiPost, apiPostVoid } from "../../lib/api/client";
import type {
  KanbanProject, KanbanTask, TaskPriority, TaskStatus,
} from "./types";
import type { ProjectKind, ProjectStatus } from "../../lib/types/project";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface KanbanState {
  projects:          KanbanProject[];
  tasks:             KanbanTask[];
  selectedProjectId: string | null; // null = all, "unassigned" = no project
  loading:           boolean;
  error:             string | null;
}

type KanbanAction =
  | { type: "SET_PROJECTS";   projects: KanbanProject[] }
  | { type: "ADD_PROJECT";    project:  KanbanProject }
  | { type: "UPDATE_PROJECT"; id: string; patch: Partial<KanbanProject> }
  | { type: "REMOVE_PROJECT"; id: string }
  | { type: "SET_TASKS";      tasks:    KanbanTask[] }
  | { type: "ADD_TASK";       task:     KanbanTask }
  | { type: "UPDATE_TASK";    id: string; patch: Partial<KanbanTask> }
  | { type: "REMOVE_TASK";    id: string }
  | { type: "SELECT_PROJECT"; id: string | null }
  | { type: "SET_LOADING";    loading: boolean }
  | { type: "SET_ERROR";      error:   string | null };

function reducer(state: KanbanState, action: KanbanAction): KanbanState {
  switch (action.type) {
    case "SET_PROJECTS":  return { ...state, projects: action.projects };
    case "ADD_PROJECT":   return { ...state, projects: [...state.projects, action.project] };
    case "UPDATE_PROJECT":
      return { ...state, projects: state.projects.map(p => p.id === action.id ? { ...p, ...action.patch } : p) };
    case "REMOVE_PROJECT":
      return {
        ...state,
        projects:          state.projects.filter(p => p.id !== action.id),
        selectedProjectId: state.selectedProjectId === action.id ? null : state.selectedProjectId,
      };
    case "SET_TASKS":   return { ...state, tasks: action.tasks };
    case "ADD_TASK":    return { ...state, tasks: [...state.tasks, action.task] };
    case "UPDATE_TASK":
      return { ...state, tasks: state.tasks.map(t => t.id === action.id ? { ...t, ...action.patch } : t) };
    case "REMOVE_TASK": return { ...state, tasks: state.tasks.filter(t => t.id !== action.id) };
    case "SELECT_PROJECT": return { ...state, selectedProjectId: action.id };
    case "SET_LOADING": return { ...state, loading: action.loading };
    case "SET_ERROR":   return { ...state, error: action.error };
    default: return state;
  }
}

const INITIAL: KanbanState = {
  projects:          [],
  tasks:             [],
  selectedProjectId: null,
  loading:           false,
  error:             null,
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useKanban(initialProjectId?: string) {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const initialApplied = useRef(false);

  const fetchTasks = useCallback(async () => {
    try {
      const tasks = await apiGet<KanbanTask[]>("/api/v1/kanban/tasks");
      dispatch({ type: "SET_TASKS", tasks });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const [projects, tasks] = await Promise.all([
        apiGet<KanbanProject[]>("/api/v1/projects"),
        apiGet<KanbanTask[]>("/api/v1/kanban/tasks"),
      ]);
      dispatch({ type: "SET_PROJECTS", projects });
      dispatch({ type: "SET_TASKS",    tasks });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      dispatch({ type: "SET_LOADING", loading: true });
      try {
        const [projects, tasks] = await Promise.all([
          apiGet<KanbanProject[]>("/api/v1/projects"),
          apiGet<KanbanTask[]>("/api/v1/kanban/tasks"),
        ]);
        dispatch({ type: "SET_PROJECTS", projects });
        dispatch({ type: "SET_TASKS",    tasks });
      } catch (e) {
        dispatch({ type: "SET_ERROR", error: String(e) });
      } finally {
        dispatch({ type: "SET_LOADING", loading: false });
      }
    })();
  }, []);

  const fetchAllRef = useRef(fetchAll);
  useEffect(() => { fetchAllRef.current = fetchAll; }, [fetchAll]);

  // Apply initialProjectId once after first project load.
  useEffect(() => {
    if (!initialProjectId || initialApplied.current) return;
    if (state.projects.length === 0) return;
    const exists = state.projects.some(p => p.id === initialProjectId);
    if (exists) {
      dispatch({ type: "SELECT_PROJECT", id: initialProjectId });
      initialApplied.current = true;
    }
  }, [initialProjectId, state.projects]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource === "kanban" || resource === "projects" || resource === "*") {
        void fetchAllRef.current();
      }
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, []);

  // ── Projects ───────────────────────────────────────────────────────────────

  const createProject = useCallback(async (
    name:         string,
    color:        string,
    kind?:        ProjectKind,
    path?:        string,
    stack?:       string,
    conventions?: string,
  ) => {
    try {
      const project = await apiPost<KanbanProject>("/api/v1/projects", {
        name, color,
        kind: kind ?? "code",
        ...(path        ? { path }        : {}),
        ...(stack       ? { stack }       : {}),
        ...(conventions ? { conventions } : {}),
      });
      dispatch({ type: "ADD_PROJECT", project });
      return project;
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const setupAgents = useCallback(async (projectId: string): Promise<string> => {
    const res = await apiPost<{ content: { type: string; text: string }[]; isError: boolean }>(
      "/api/v1/mcp/call",
      { name: "project_setup_agents", arguments: { project_id: projectId } },
    );
    if (res.isError) throw new Error(res.content[0]?.text ?? "setup failed");
    return res.content[0]?.text ?? "";
  }, []);

  const updateProject = useCallback(async (id: string, patch: {
    name?:        string;
    color?:       string;
    description?: string | null;
    path?:        string | null;
    kind?:        ProjectKind;
    status?:      ProjectStatus;
  }) => {
    try {
      await apiPatchVoid(`/api/v1/projects/${id}`, patch);
      dispatch({ type: "UPDATE_PROJECT", id, patch });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const deleteProject = useCallback(async (id: string) => {
    try {
      await apiDelete(`/api/v1/projects/${id}`);
      dispatch({ type: "REMOVE_PROJECT", id });
      void fetchTasks();
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, [fetchTasks]);

  const selectProject = useCallback((id: string | null) => {
    dispatch({ type: "SELECT_PROJECT", id });
  }, []);

  // ── Tasks ──────────────────────────────────────────────────────────────────

  const createTask = useCallback(async (
    title:      string,
    status:     TaskStatus,
    projectId?: string,
  ) => {
    if (!title.trim()) return;
    try {
      const task = await apiPost<KanbanTask>("/api/v1/kanban/tasks", {
        title: title.trim(),
        status,
        project_id: projectId ?? state.selectedProjectId ?? undefined,
      });
      dispatch({ type: "ADD_TASK", task });
      return task;
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, [state.selectedProjectId]);

  const updateTask = useCallback(async (
    id:    string,
    patch: {
      title?:       string;
      description?: string | null;
      priority?:    TaskPriority | null;
      status?:      TaskStatus;
      due_date?:    string | null;
      project_id?:  string | null;
    },
  ) => {
    try {
      const updated = await apiPatch<KanbanTask>(`/api/v1/kanban/tasks/${id}`, patch);
      dispatch({ type: "UPDATE_TASK", id, patch: updated });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const movingTasksRef = useRef(new Set<string>());

  const moveTask = useCallback(async (id: string, status: TaskStatus) => {
    if (movingTasksRef.current.has(id)) return; // already in-flight for this task
    movingTasksRef.current.add(id);
    dispatch({ type: "UPDATE_TASK", id, patch: { status } });
    try {
      const updated = await apiPost<KanbanTask>(`/api/v1/kanban/tasks/${id}/move`, { status });
      dispatch({ type: "UPDATE_TASK", id, patch: updated });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
      void fetchTasks();
    } finally {
      movingTasksRef.current.delete(id);
    }
  }, [fetchTasks]);

  const reorderTasks = useCallback(async (
    items: { id: string; position: number; status: TaskStatus }[],
  ) => {
    items.forEach(({ id, position, status }) =>
      dispatch({ type: "UPDATE_TASK", id, patch: { position, status } }),
    );
    try {
      await apiPostVoid("/api/v1/kanban/tasks/reorder", { items });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
      void fetchTasks();
    }
  }, [fetchTasks]);

  const deleteTask = useCallback(async (id: string) => {
    dispatch({ type: "REMOVE_TASK", id });
    try {
      await apiDelete(`/api/v1/kanban/tasks/${id}`);
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
      void fetchTasks();
    }
  }, [fetchTasks]);

  // ── Derived ────────────────────────────────────────────────────────────────

  const visibleTasks =
    state.selectedProjectId === "unassigned"
      ? state.tasks.filter(t => !t.project_id)
      : state.selectedProjectId
        ? state.tasks.filter(t => t.project_id === state.selectedProjectId)
        : state.tasks;

  return {
    ...state,
    visibleTasks,
    createProject, setupAgents, updateProject, deleteProject, selectProject,
    createTask, updateTask, moveTask, reorderTasks, deleteTask,
    reload: fetchTasks,
  };
}
