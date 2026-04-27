import { useCallback, useEffect, useReducer } from "react";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!IS_TAURI) throw new Error("Tauri not available");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}
import type {
  Project, Task,
  CreateProjectInput, UpdateProjectInput,
  CreateTaskInput, UpdateTaskInput,
} from "./types";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface State {
  projects: Project[];
  tasks: Task[];
  selectedProjectId: string | null; // null = "all tasks"
  loading: boolean;
  error: string | null;
}

type Action =
  | { type: "SET_PROJECTS"; projects: Project[] }
  | { type: "ADD_PROJECT"; project: Project }
  | { type: "UPDATE_PROJECT"; id: string; patch: Partial<Project> }
  | { type: "REMOVE_PROJECT"; id: string }
  | { type: "SET_TASKS"; tasks: Task[] }
  | { type: "ADD_TASK"; task: Task }
  | { type: "UPDATE_TASK"; id: string; patch: Partial<Task> }
  | { type: "REMOVE_TASK"; id: string }
  | { type: "SELECT_PROJECT"; id: string | null }
  | { type: "SET_LOADING"; loading: boolean }
  | { type: "SET_ERROR"; error: string | null };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "SET_PROJECTS":  return { ...state, projects: action.projects };
    case "ADD_PROJECT":   return { ...state, projects: [...state.projects, action.project] };
    case "UPDATE_PROJECT":
      return {
        ...state,
        projects: state.projects.map(p =>
          p.id === action.id ? { ...p, ...action.patch } : p
        ),
      };
    case "REMOVE_PROJECT":
      return {
        ...state,
        projects: state.projects.filter(p => p.id !== action.id),
        selectedProjectId: state.selectedProjectId === action.id ? null : state.selectedProjectId,
      };
    case "SET_TASKS":    return { ...state, tasks: action.tasks };
    case "ADD_TASK":     return { ...state, tasks: [...state.tasks, action.task] };
    case "UPDATE_TASK":
      return {
        ...state,
        tasks: state.tasks.map(t =>
          t.id === action.id ? { ...t, ...action.patch } : t
        ),
      };
    case "REMOVE_TASK":  return { ...state, tasks: state.tasks.filter(t => t.id !== action.id) };
    case "SELECT_PROJECT": return { ...state, selectedProjectId: action.id };
    case "SET_LOADING":  return { ...state, loading: action.loading };
    case "SET_ERROR":    return { ...state, error: action.error };
    default:             return state;
  }
}

const INITIAL: State = {
  projects: [],
  tasks: [],
  selectedProjectId: null,
  loading: true,
  error: null,
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useTasks() {
  const [state, dispatch] = useReducer(reducer, INITIAL);

  const fetchTasks = useCallback(async () => {
    try {
      const result = await tauriInvoke<Task[]>("list_tasks", {});
      dispatch({ type: "SET_TASKS", tasks: result });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  // Load all data on mount
  useEffect(() => {
    void (async () => {
      dispatch({ type: "SET_LOADING", loading: true });
      try {
        const projects = await tauriInvoke<Project[]>("list_projects");
        dispatch({ type: "SET_PROJECTS", projects });
        await fetchTasks();
      } catch (e) {
        dispatch({ type: "SET_ERROR", error: String(e) });
      } finally {
        dispatch({ type: "SET_LOADING", loading: false });
      }
    })();
  }, [fetchTasks]);

  // --- Projects ---

  const createProject = useCallback(async (input: CreateProjectInput) => {
    const project = await tauriInvoke<Project>("create_project", { input });
    dispatch({ type: "ADD_PROJECT", project });
    return project;
  }, []);

  const updateProject = useCallback(async (id: string, input: UpdateProjectInput) => {
    await tauriInvoke("update_project", { id, input });
    dispatch({ type: "UPDATE_PROJECT", id, patch: input as Partial<Project> });
  }, []);

  const deleteProject = useCallback(async (id: string) => {
    await tauriInvoke("delete_project", { id });
    dispatch({ type: "REMOVE_PROJECT", id });
    // Reload tasks since ON DELETE SET NULL may have affected them
    void fetchTasks();
  }, [fetchTasks]);

  const selectProject = useCallback((id: string | null) => {
    dispatch({ type: "SELECT_PROJECT", id });
  }, []);

  // --- Tasks ---

  const createTask = useCallback(async (input: CreateTaskInput) => {
    const projectId = input.projectId ?? state.selectedProjectId ?? undefined;
    const task = await tauriInvoke<Task>("create_task", {
      input: { ...input, projectId },
    });
    dispatch({ type: "ADD_TASK", task });
    return task;
  }, [state.selectedProjectId]);

  const updateTask = useCallback(async (id: string, input: UpdateTaskInput) => {
    await tauriInvoke("update_task", { id, input });
    dispatch({ type: "UPDATE_TASK", id, patch: input as Partial<Task> });
  }, []);

  const moveTask = useCallback(async (id: string, status: string) => {
    await tauriInvoke("move_task", { id, status });
    dispatch({ type: "UPDATE_TASK", id, patch: { status: status as Task["status"] } });
  }, []);

  const deleteTask = useCallback(async (id: string) => {
    await tauriInvoke("delete_task", { id });
    dispatch({ type: "REMOVE_TASK", id });
  }, []);

  return {
    ...state,
    createProject, updateProject, deleteProject, selectProject,
    createTask, updateTask, moveTask, deleteTask,
    reload: () => void fetchTasks(),
  };
}
