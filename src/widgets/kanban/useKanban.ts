import { useCallback, useEffect, useReducer, useRef } from "react";
import { apiDelete, apiGet, apiPatch, apiPatchVoid, apiPost } from "../../lib/api/client";
import type {
  KanbanProject, KanbanTask, ListGroupsResponse, TaskPriority, TaskStatus,
} from "./types";
import { flattenGroups } from "./types";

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
// Helpers
// ---------------------------------------------------------------------------

async function fetchGroupsFlat(projectId?: string | null): Promise<KanbanTask[]> {
  const url = projectId && projectId !== "unassigned"
    ? `/api/v1/task-groups?project_id=${encodeURIComponent(projectId)}`
    : "/api/v1/task-groups";
  const data = await apiGet<ListGroupsResponse>(url);
  return flattenGroups(data.groups);
}

// Find the first available group_id for a project (or create a default one).
// Uses the backend ensure_default_group logic via the task-groups API.
async function resolveGroupId(
  currentTasks: KanbanTask[],
  projectId: string | undefined,
): Promise<string> {
  // Fast path: reuse a group already loaded in state.
  const existing = currentTasks.find(t =>
    projectId ? t.project_id === projectId : !t.project_id,
  );
  if (existing) return existing.group_id;

  // Fetch groups from API (may create a default group server-side).
  const url = projectId
    ? `/api/v1/task-groups?project_id=${encodeURIComponent(projectId)}`
    : "/api/v1/task-groups";
  const { groups } = await apiGet<ListGroupsResponse>(url);
  if (groups.length > 0) return groups[0].id;

  // No group exists — create one. Server-side ensure_default_group handles idempotency.
  const group = await apiPost<{ id: string }>("/api/v1/task-groups", {
    title:      "Tareas",
    project_id: projectId ?? undefined,
  });
  return group.id;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useKanban(initialProjectId?: string) {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const initialApplied = useRef(false);
  const tasksRef = useRef<KanbanTask[]>([]);
  tasksRef.current = state.tasks;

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

  const fetchTasks = useCallback(async (projectId?: string | null) => {
    try {
      const tasks = await fetchGroupsFlat(projectId);
      dispatch({ type: "SET_TASKS", tasks });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const [projects, groupsData] = await Promise.all([
        apiGet<KanbanProject[]>("/api/v1/projects"),
        apiGet<ListGroupsResponse>("/api/v1/task-groups"),
      ]);
      dispatch({ type: "SET_PROJECTS", projects });
      dispatch({ type: "SET_TASKS",    tasks: flattenGroups(groupsData.groups) });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      dispatch({ type: "SET_LOADING", loading: true });
      try {
        const [projects, groupsData] = await Promise.all([
          apiGet<KanbanProject[]>("/api/v1/projects"),
          apiGet<ListGroupsResponse>("/api/v1/task-groups"),
        ]);
        dispatch({ type: "SET_PROJECTS", projects });
        dispatch({ type: "SET_TASKS",    tasks: flattenGroups(groupsData.groups) });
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
        resource === "kanban:groups" ||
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
    return res.content[0]?.text ?? "";
  }, []);

  const updateProject = useCallback(async (id: string, patch: {
    name?:  string;
    color?: string;
    path?:  string | null;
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
    const targetProjectId = projectId ?? state.selectedProjectId ?? undefined;
    const pid = targetProjectId && targetProjectId !== "unassigned"
      ? targetProjectId
      : undefined;
    try {
      const groupId = await resolveGroupId(tasksRef.current, pid);
      const rawTask = await apiPost<Omit<KanbanTask, "group_id" | "project_id">>(
        `/api/v1/task-groups/${groupId}/tasks`,
        { title: title.trim(), status },
      );
      const task: KanbanTask = { ...rawTask, group_id: groupId, project_id: pid };
      dispatch({ type: "ADD_TASK", task });
      return task;
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
      // No ADD_TASK on error — avoids ghost tasks in the UI.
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
    },
  ) => {
    const task = tasksRef.current.find(t => t.id === id);
    if (!task) return;

    // Optimistic update with snapshot for rollback.
    const snapshot = { ...task };
    dispatch({ type: "UPDATE_TASK", id, patch });

    try {
      const updated = await apiPatch<Omit<KanbanTask, "group_id" | "project_id">>(
        `/api/v1/task-groups/${task.group_id}/tasks/${id}`, patch,
      );
      dispatch({ type: "UPDATE_TASK", id, patch: { ...updated, group_id: task.group_id, project_id: task.project_id } });
    } catch (e) {
      // Rollback to snapshot.
      dispatch({ type: "UPDATE_TASK", id, patch: snapshot });
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const movingTasksRef = useRef(new Set<string>());

  const moveTask = useCallback(async (id: string, status: TaskStatus) => {
    if (movingTasksRef.current.has(id)) return;
    const task = tasksRef.current.find(t => t.id === id);
    if (!task) return;
    movingTasksRef.current.add(id);

    const previousStatus = task.status;
    dispatch({ type: "UPDATE_TASK", id, patch: { status } });

    try {
      const updated = await apiPost<Omit<KanbanTask, "group_id" | "project_id">>(
        `/api/v1/task-groups/${task.group_id}/tasks/${id}/move`, { status },
      );
      dispatch({ type: "UPDATE_TASK", id, patch: { ...updated, group_id: task.group_id, project_id: task.project_id } });
    } catch (e) {
      // Rollback status on failure.
      dispatch({ type: "UPDATE_TASK", id, patch: { status: previousStatus } });
      dispatch({ type: "SET_ERROR", error: String(e) });
    } finally {
      movingTasksRef.current.delete(id);
    }
  }, []);

  const reorderTasks = useCallback(async (
    items: { id: string; position: number; status: TaskStatus }[],
  ) => {
    // Optimistic update.
    items.forEach(({ id, position, status }) =>
      dispatch({ type: "UPDATE_TASK", id, patch: { position, status } }),
    );

    // Persist reorder per group via the /reorder endpoint.
    const byGroup = new Map<string, string[]>();
    for (const { id } of items) {
      const task = tasksRef.current.find(t => t.id === id);
      if (!task?.group_id) continue;
      if (!byGroup.has(task.group_id)) byGroup.set(task.group_id, []);
      byGroup.get(task.group_id)!.push(id);
    }

    const reorderSaves = Array.from(byGroup.entries()).map(([groupId, taskIds]) =>
      apiPost(`/api/v1/task-groups/${groupId}/reorder`, { task_ids: taskIds }),
    );

    // Persist status changes via move endpoint.
    const statusChanges = items.filter(item => {
      const task = tasksRef.current.find(t => t.id === item.id);
      return task && task.status !== item.status;
    });
    const moveSaves = statusChanges.map(({ id, status }) => {
      const task = tasksRef.current.find(t => t.id === id);
      if (!task) return Promise.resolve();
      return apiPost<void>(`/api/v1/task-groups/${task.group_id}/tasks/${id}/move`, { status });
    });

    await Promise.allSettled([...reorderSaves, ...moveSaves]);
  }, []);

  const deleteTask = useCallback(async (id: string) => {
    const task = tasksRef.current.find(t => t.id === id);
    if (!task) return;

    // Optimistic remove with rollback on failure.
    dispatch({ type: "REMOVE_TASK", id });
    try {
      await apiDelete(`/api/v1/task-groups/${task.group_id}/tasks/${id}`);
    } catch (e) {
      // Rollback: re-add the task.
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
