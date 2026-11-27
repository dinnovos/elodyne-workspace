import { useCallback, useEffect, useReducer, useRef } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "../api/client";
import type { Project } from "../types/project";

interface State {
  items:   Project[];
  /** True once the list has been fetched successfully at least once. */
  loaded:  boolean;
  loading: boolean;
  error:   string | null;
}

type Action =
  | { type: "SET";     items: Project[] }
  | { type: "ADD";     item:  Project }
  | { type: "UPDATE";  item:  Project }
  | { type: "REMOVE";  id:    string }
  | { type: "LOAD";    loading: boolean }
  | { type: "ERROR";   error: string | null };

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case "SET":    return { ...s, items: a.items, loaded: true };
    case "ADD":    return { ...s, items: [...s.items, a.item] };
    case "UPDATE": return { ...s, items: s.items.map(p => p.id === a.item.id ? a.item : p) };
    case "REMOVE": return { ...s, items: s.items.filter(p => p.id !== a.id) };
    case "LOAD":   return { ...s, loading: a.loading };
    case "ERROR":  return { ...s, error: a.error };
    default:       return s;
  }
}

export interface CreateProjectInput {
  name:         string;
  color?:       string;
  path?:        string;
  stack?:       string;
  conventions?: string;
}

export interface UpdateProjectInput {
  name?:  string;
  color?: string;
  path?:  string | null;
}

export function useProjects() {
  const [state, dispatch] = useReducer(reducer, {
    items: [], loaded: false, loading: false, error: null,
  });

  const fetchAll = useCallback(async () => {
    try {
      const items = await apiGet<Project[]>("/api/v1/projects");
      dispatch({ type: "SET", items });
    } catch (e) {
      dispatch({ type: "ERROR", error: String(e) });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      dispatch({ type: "LOAD", loading: true });
      try {
        const items = await apiGet<Project[]>("/api/v1/projects");
        dispatch({ type: "SET", items });
      } catch (e) {
        dispatch({ type: "ERROR", error: String(e) });
      } finally {
        dispatch({ type: "LOAD", loading: false });
      }
    })();
  }, []);

  const fetchAllRef = useRef(fetchAll);
  useEffect(() => { fetchAllRef.current = fetchAll; }, [fetchAll]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource === "projects" || resource === "*") void fetchAllRef.current();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, []);

  const create = useCallback(async (input: CreateProjectInput) => {
    try {
      const item = await apiPost<Project>("/api/v1/projects", input);
      dispatch({ type: "ADD", item });
      return item;
    } catch (e) {
      dispatch({ type: "ERROR", error: String(e) });
      // The caller shows why (e.g. the folder already belongs to another project).
      throw e;
    }
  }, []);

  const update = useCallback(async (id: string, patch: UpdateProjectInput) => {
    try {
      const item = await apiPatch<Project>(`/api/v1/projects/${id}`, patch);
      dispatch({ type: "UPDATE", item });
      return item;
    } catch (e) {
      dispatch({ type: "ERROR", error: String(e) });
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    try {
      await apiDelete(`/api/v1/projects/${id}`);
      dispatch({ type: "REMOVE", id });
    } catch (e) {
      dispatch({ type: "ERROR", error: String(e) });
    }
  }, []);

  return { ...state, create, update, remove, reload: fetchAll };
}
