import { useCallback, useEffect, useReducer, useRef } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api/client";
import { useActiveProject } from "../../lib/hooks/useActiveProject";
import type { AgentLearning, LearningCategory, LearningScope } from "./types";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface State {
  items:        AgentLearning[];
  filterScope:  LearningScope | "all";
  filterCat:    LearningCategory | "all";
  loading:      boolean;
  error:        string | null;
}

type Action =
  | { type: "SET_ITEMS";    items: AgentLearning[] }
  | { type: "ADD_ITEM";     item: AgentLearning }
  | { type: "UPDATE_ITEM";  item: AgentLearning }
  | { type: "REMOVE_ITEM";  id: string }
  | { type: "SET_SCOPE";    scope: LearningScope | "all" }
  | { type: "SET_CAT";      cat: LearningCategory | "all" }
  | { type: "SET_LOADING";  loading: boolean }
  | { type: "SET_ERROR";    error: string | null };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "SET_ITEMS":   return { ...state, items: action.items };
    case "ADD_ITEM":    return { ...state, items: [action.item, ...state.items] };
    case "UPDATE_ITEM":
      return { ...state, items: state.items.map(i => i.id === action.item.id ? action.item : i) };
    case "REMOVE_ITEM": return { ...state, items: state.items.filter(i => i.id !== action.id) };
    case "SET_SCOPE":   return { ...state, filterScope: action.scope };
    case "SET_CAT":     return { ...state, filterCat:   action.cat };
    case "SET_LOADING": return { ...state, loading: action.loading };
    case "SET_ERROR":   return { ...state, error: action.error };
    default: return state;
  }
}

const INITIAL: State = {
  items:       [],
  filterScope: "all",
  filterCat:   "all",
  loading:     false,
  error:       null,
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface CreateLearningInput {
  content:    string;
  category:   LearningCategory;
  scope:      LearningScope;
  project_id?: string;
}

export interface UpdateLearningInput {
  content?:    string;
  category?:   LearningCategory;
  scope?:      LearningScope;
  project_id?: string | null;
}

export function useLearnings() {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const [activeProjectId] = useActiveProject();

  const fetchAll = useCallback(async () => {
    try {
      const params: Record<string, string | number> = { limit: 100 };
      if (activeProjectId) {
        params.scope      = "project";
        params.project_id = activeProjectId;
      }
      const items = await apiGet<AgentLearning[]>("/api/v1/learnings", params);
      dispatch({ type: "SET_ITEMS", items });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, [activeProjectId]);

  useEffect(() => {
    void (async () => {
      dispatch({ type: "SET_LOADING", loading: true });
      try {
        const params: Record<string, string | number> = { limit: 100 };
        if (activeProjectId) {
          params.scope      = "project";
          params.project_id = activeProjectId;
        }
        const items = await apiGet<AgentLearning[]>("/api/v1/learnings", params);
        dispatch({ type: "SET_ITEMS", items });
      } catch (e) {
        dispatch({ type: "SET_ERROR", error: String(e) });
      } finally {
        dispatch({ type: "SET_LOADING", loading: false });
      }
    })();
  }, [activeProjectId]);

  const fetchAllRef = useRef(fetchAll);
  useEffect(() => { fetchAllRef.current = fetchAll; }, [fetchAll]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource === "learnings" || resource === "*") void fetchAllRef.current();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, []);

  const create = useCallback(async (input: CreateLearningInput) => {
    try {
      const item = await apiPost<AgentLearning>("/api/v1/learnings", {
        ...input,
        agent_name: "user",
      });
      dispatch({ type: "ADD_ITEM", item });
      return item;
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const update = useCallback(async (id: string, patch: UpdateLearningInput) => {
    try {
      const item = await apiPatch<AgentLearning>(`/api/v1/learnings/${id}`, patch);
      dispatch({ type: "UPDATE_ITEM", item });
      return item;
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    try {
      await apiDelete(`/api/v1/learnings/${id}`);
      dispatch({ type: "REMOVE_ITEM", id });
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, []);

  const setScope = useCallback((s: LearningScope | "all") => {
    dispatch({ type: "SET_SCOPE", scope: s });
  }, []);

  const setCat = useCallback((c: LearningCategory | "all") => {
    dispatch({ type: "SET_CAT", cat: c });
  }, []);

  const visible = state.items.filter(i => {
    if (state.filterScope !== "all" && i.scope    !== state.filterScope) return false;
    if (state.filterCat   !== "all" && i.category !== state.filterCat)   return false;
    return true;
  });

  return {
    ...state,
    visible,
    activeProjectId,
    setScope, setCat,
    create, update, remove,
    reload: fetchAll,
  };
}
