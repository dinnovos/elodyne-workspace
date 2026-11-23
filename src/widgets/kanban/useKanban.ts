import { useCallback, useEffect, useReducer, useRef } from "react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPostVoid } from "../../lib/api/client";
import { showToast } from "../../hooks/toastStore";
import type { KanbanProject } from "../../lib/types/project";
import type { KanbanTask, TaskPriority, TaskStatus } from "./types";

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
  const initialApplied    = useRef(false);
  const tasksRef          = useRef<KanbanTask[]>([]);
  tasksRef.current        = state.tasks;

  // Auto-clear errors after 5 seconds.
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!state.error) return;
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => {
      dispatch({ type: "SET_ERROR", error: null });
    }, 5000);
    return () => {
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    };
  }, [state.error]);

  // ── Fetch ──────────────────────────────────────────────────────────────────

  const fetchTasks = useCallback(async (projectId?: string | null) => {
    try {
      const url = projectId && projectId !== "unassigned"
        ? `/api/v1/tasks?project_id=${encodeURIComponent(projectId)}`
        : "/api/v1/tasks";
      const tasks = await apiGet<KanbanTask[]>(url);
      dispatch({ type: "SET_TASKS", tasks: tasks ?? [] });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const [projects, tasks] = await Promise.all([
        apiGet<KanbanProject[]>("/api/v1/projects"),
        apiGet<KanbanTask[]>("/api/v1/tasks"),
      ]);
      dispatch({ type: "SET_PROJECTS", projects: projects ?? [] });
      dispatch({ type: "SET_TASKS",    tasks:    tasks    ?? [] });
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
          apiGet<KanbanTask[]>("/api/v1/tasks"),
        ]);
        dispatch({ type: "SET_PROJECTS", projects: projects ?? [] });
        dispatch({ type: "SET_TASKS",    tasks:    tasks    ?? [] });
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
      if (
        resource === "kanban" ||
        resource === "kanban:tasks" ||
        resource === "projects" ||
        resource === "*"
      ) {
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
    path?:        string,
    stack?:       string,
    conventions?: string,
  ) => {
    try {
      const project = await apiPost<KanbanProject>("/api/v1/projects", {
        name, color,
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
    const text = res.content[0]?.text ?? "";
    // The server explains in English what it deliberately skipped; tell the user in Spanish.
    if (text.includes("git tracks it")) {
      showToast(
        "Este proyecto versiona .claude/settings.local.json en git, así que no lo modifiqué: " +
        "los hooks de Claude Code no se instalaron. Todo lo demás de Elodyne funciona igual.",
      );
    }
    return text;
  }, []);

  const updateProject = useCallback(async (id: string, patch: {
    name?:  string;
    color?: string;
    path?:  string | null;
  }) => {
    try {
      await apiPatch(`/api/v1/projects/${id}`, patch);
      dispatch({ type: "UPDATE_PROJECT", id, patch: { ...patch, path: patch.path ?? undefined } });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const deleteProject = useCallback(async (id: string) => {
    try {
      await apiDelete(`/api/v1/projects/${id}`);
      dispatch({ type: "REMOVE_PROJECT", id });
      // After deleting a project, show all tasks (no project filter active)
      void fetchTasks(null);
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
    taskStatus: TaskStatus,
    projectId?: string,
    tags?:      string[],
    extras?:    { module_ids?: string[]; author?: string },
  ) => {
    if (!title.trim()) return;
    const pid = projectId && projectId !== "unassigned" ? projectId : undefined;
    try {
      const task = await apiPost<KanbanTask>("/api/v1/tasks", {
        title:       title.trim(),
        task_status: taskStatus,
        project_id:  pid,
        tags:        tags ?? [],
        ...(pid && extras?.module_ids?.length ? { module_ids: extras.module_ids } : {}),
        ...(extras?.author ? { author: extras.author } : {}),
      });
      dispatch({ type: "ADD_TASK", task });
      return task;
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const updateTask = useCallback(async (
    id:    string,
    patch: {
      title?:       string;
      description?: string | null;
      priority?:    TaskPriority | null;
      task_status?: TaskStatus;
      due_date?:    string | null;
      tags?:        string[];
      project_id?:  string | null;
      module_ids?:  string[];
      /** Person id; `null` clears the author. Sent to the API as `author`. */
      author?:      string | null;
    },
  ) => {
    const task = tasksRef.current.find(t => t.id === id);
    if (!task) return;

    const snapshot = { ...task };
    // Strip null values for local state dispatch (null → undefined); API call keeps nulls to clear fields.
    const { author, ...rest } = patch;
    const localPatch = Object.fromEntries(
      Object.entries(rest).map(([k, v]) => [k, v ?? undefined])
    ) as Partial<KanbanTask>;
    if (author !== undefined) localPatch.author_id = author ?? undefined;
    dispatch({ type: "UPDATE_TASK", id, patch: localPatch });

    try {
      const updated = await apiPatch<KanbanTask>(`/api/v1/tasks/${id}`, patch);
      dispatch({ type: "UPDATE_TASK", id, patch: updated });
    } catch (e) {
      dispatch({ type: "UPDATE_TASK", id, patch: snapshot });
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const movingTasksRef = useRef(new Set<string>());

  const moveTask = useCallback(async (id: string, taskStatus: TaskStatus) => {
    if (movingTasksRef.current.has(id)) return;
    const task = tasksRef.current.find(t => t.id === id);
    if (!task) return;
    movingTasksRef.current.add(id);

    const previousStatus = task.task_status;
    dispatch({ type: "UPDATE_TASK", id, patch: { task_status: taskStatus } });

    try {
      const updated = await apiPost<KanbanTask>(`/api/v1/tasks/${id}/move`, { task_status: taskStatus });
      dispatch({ type: "UPDATE_TASK", id, patch: updated });
    } catch (e) {
      dispatch({ type: "UPDATE_TASK", id, patch: { task_status: previousStatus } });
      dispatch({ type: "SET_ERROR", error: String(e) });
    } finally {
      movingTasksRef.current.delete(id);
    }
  }, []);

  const reorderTasks = useCallback(async (
    items: { id: string; position: number; task_status: TaskStatus }[],
  ) => {
    // Snapshot current positions for rollback
    const snapshots = items.map(({ id }) => {
      const t = tasksRef.current.find(task => task.id === id);
      return t ? { id, position: t.position, task_status: t.task_status } : null;
    }).filter((s): s is { id: string; position: number; task_status: TaskStatus } => s !== null);

    items.forEach(({ id, position, task_status }) =>
      dispatch({ type: "UPDATE_TASK", id, patch: { position, task_status } }),
    );
    try {
      await apiPostVoid("/api/v1/tasks/reorder", { items });
    } catch (e) {
      // Restore original positions on failure
      snapshots.forEach(({ id, position, task_status }) =>
        dispatch({ type: "UPDATE_TASK", id, patch: { position, task_status } }),
      );
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const deleteTask = useCallback(async (id: string) => {
    const task = tasksRef.current.find(t => t.id === id);
    if (!task) return;

    dispatch({ type: "REMOVE_TASK", id });
    try {
      await apiDelete(`/api/v1/tasks/${id}`);
    } catch (e) {
      dispatch({ type: "ADD_TASK", task });
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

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
