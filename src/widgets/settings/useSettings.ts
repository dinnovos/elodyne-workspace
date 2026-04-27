import { useCallback, useEffect, useReducer } from "react";
import { SERVER_URL } from "../../config";
import type { CustomSkillInput, McpServer, PreferencesMap, SettingsTab, SkillEntry, WorkspacePath } from "./types";

const API = `${SERVER_URL}/api/v1/settings`;

// ── State ─────────────────────────────────────────────────────────────────────

interface SettingsState {
  tab: SettingsTab;
  preferences: PreferencesMap;
  skills: SkillEntry[];
  mcpServers: McpServer[];
  workspacePaths: WorkspacePath[];
  loading: boolean;
  saving: boolean;
  error: string | null;
}

type Action =
  | { type: "SET_TAB"; tab: SettingsTab }
  | { type: "LOAD_START" }
  | { type: "LOAD_PREFS"; preferences: PreferencesMap }
  | { type: "LOAD_SKILLS"; skills: SkillEntry[] }
  | { type: "LOAD_MCP"; servers: McpServer[] }
  | { type: "LOAD_WORKSPACE"; paths: WorkspacePath[] }
  | { type: "LOAD_DONE" }
  | { type: "LOAD_ERROR"; error: string }
  | { type: "SAVING" }
  | { type: "SAVED" }
  | { type: "SAVE_ERROR"; error: string }
  | { type: "TOGGLE_SKILL"; name: string; enabled: boolean }
  | { type: "ADD_SKILL"; skill: SkillEntry }
  | { type: "UPDATE_SKILL"; skill: SkillEntry }
  | { type: "REMOVE_SKILL"; name: string }
  | { type: "TOGGLE_MCP"; id: string; enabled: boolean }
  | { type: "ADD_MCP"; server: McpServer }
  | { type: "UPDATE_MCP"; server: McpServer }
  | { type: "REMOVE_MCP"; id: string }
  | { type: "SET_PREF"; key: string; value: string | number }
  | { type: "ADD_WORKSPACE"; path: WorkspacePath }
  | { type: "UPDATE_WORKSPACE"; path: WorkspacePath }
  | { type: "TOGGLE_WORKSPACE"; id: string; enabled: boolean }
  | { type: "REMOVE_WORKSPACE"; id: string };

function reducer(state: SettingsState, action: Action): SettingsState {
  switch (action.type) {
    case "SET_TAB":
      return { ...state, tab: action.tab };
    case "LOAD_START":
      return { ...state, loading: true, error: null };
    case "LOAD_PREFS":
      return { ...state, preferences: action.preferences };
    case "LOAD_SKILLS":
      return { ...state, skills: action.skills };
    case "LOAD_MCP":
      return { ...state, mcpServers: action.servers };
    case "LOAD_WORKSPACE":
      return { ...state, workspacePaths: action.paths };
    case "LOAD_DONE":
      return { ...state, loading: false };
    case "LOAD_ERROR":
      return { ...state, loading: false, error: action.error };
    case "SAVING":
      return { ...state, saving: true, error: null };
    case "SAVED":
      return { ...state, saving: false };
    case "SAVE_ERROR":
      return { ...state, saving: false, error: action.error };
    case "SET_PREF":
      return { ...state, preferences: { ...state.preferences, [action.key]: action.value } };
    case "TOGGLE_SKILL":
      return {
        ...state,
        skills: state.skills.map(s =>
          s.name === action.name ? { ...s, enabled: action.enabled } : s,
        ),
      };
    case "ADD_SKILL":
      return { ...state, skills: [...state.skills, action.skill] };
    case "UPDATE_SKILL":
      return {
        ...state,
        skills: state.skills.map(s => s.name === action.skill.name ? action.skill : s),
      };
    case "REMOVE_SKILL":
      return { ...state, skills: state.skills.filter(s => s.name !== action.name) };
    case "TOGGLE_MCP":
      return {
        ...state,
        mcpServers: state.mcpServers.map(s =>
          s.id === action.id ? { ...s, enabled: action.enabled } : s,
        ),
      };
    case "ADD_MCP":
      return { ...state, mcpServers: [...state.mcpServers, action.server] };
    case "UPDATE_MCP":
      return {
        ...state,
        mcpServers: state.mcpServers.map(s =>
          s.id === action.server.id ? action.server : s,
        ),
      };
    case "REMOVE_MCP":
      return { ...state, mcpServers: state.mcpServers.filter(s => s.id !== action.id) };
    case "ADD_WORKSPACE":
      return { ...state, workspacePaths: [...state.workspacePaths, action.path] };
    case "UPDATE_WORKSPACE":
      return {
        ...state,
        workspacePaths: state.workspacePaths.map(p =>
          p.id === action.path.id ? action.path : p,
        ),
      };
    case "TOGGLE_WORKSPACE":
      return {
        ...state,
        workspacePaths: state.workspacePaths.map(p =>
          p.id === action.id ? { ...p, enabled: action.enabled } : p,
        ),
      };
    case "REMOVE_WORKSPACE":
      return { ...state, workspacePaths: state.workspacePaths.filter(p => p.id !== action.id) };
    default:
      return state;
  }
}

const INITIAL: SettingsState = {
  tab: "general",
  preferences: {},
  skills: [],
  mcpServers: [],
  workspacePaths: [],
  loading: false,
  saving: false,
  error: null,
};

// ── Fetch helpers ─────────────────────────────────────────────────────────────

async function mustOk(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(await res.text());
  return res;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useSettings() {
  const [state, dispatch] = useReducer(reducer, INITIAL);

  // ── Load ──────────────────────────────────────────────────────────────────

  const loadAll = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const [prefsRes, skillsRes, mcpRes, wsRes] = await Promise.all([
        fetch(`${API}/preferences`),
        fetch(`${API}/skills`),
        fetch(`${API}/mcp`),
        fetch(`${API}/workspace-paths`),
      ]);
      const prefs = await prefsRes.json();
      const skills = await skillsRes.json();
      const mcp = await mcpRes.json();
      const ws = await wsRes.json();
      dispatch({ type: "LOAD_PREFS", preferences: prefs.values ?? {} });
      dispatch({ type: "LOAD_SKILLS", skills: Array.isArray(skills) ? skills : [] });
      dispatch({ type: "LOAD_MCP", servers: Array.isArray(mcp) ? mcp : [] });
      dispatch({ type: "LOAD_WORKSPACE", paths: Array.isArray(ws) ? ws : [] });
      dispatch({ type: "LOAD_DONE" });
    } catch (e) {
      dispatch({ type: "LOAD_ERROR", error: String(e) });
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // ── Preferences ───────────────────────────────────────────────────────────

  const setPref = useCallback((key: string, value: string | number) => {
    dispatch({ type: "SET_PREF", key, value });
  }, []);

  const savePreferences = useCallback(async (updates: Record<string, string | number>) => {
    dispatch({ type: "SAVING" });
    try {
      await mustOk(await fetch(`${API}/preferences`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      }));
      dispatch({ type: "SAVED" });
    } catch (e) {
      dispatch({ type: "SAVE_ERROR", error: String(e) });
    }
  }, []);

  // ── Skills ────────────────────────────────────────────────────────────────

  const toggleSkill = useCallback(async (name: string, enabled: boolean) => {
    dispatch({ type: "TOGGLE_SKILL", name, enabled });
    try {
      await fetch(`${API}/skills/${name}/toggle`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
    } catch {
      dispatch({ type: "TOGGLE_SKILL", name, enabled: !enabled });
    }
  }, []);

  const createSkill = useCallback(async (data: CustomSkillInput) => {
    const res = await mustOk(await fetch(`${API}/skills`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }));
    const skill: SkillEntry = { ...await res.json(), kind: "custom" as const, enabled: true };
    dispatch({ type: "ADD_SKILL", skill });
  }, []);

  const updateSkill = useCallback(async (name: string, data: CustomSkillInput) => {
    await mustOk(await fetch(`${API}/skills/${name}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }));
    const current = state.skills.find(s => s.name === name);
    const skill: SkillEntry = { ...data, kind: "custom", enabled: current?.enabled ?? true, source: "persona" };
    dispatch({ type: "UPDATE_SKILL", skill });
  }, [state.skills]);

  const deleteSkill = useCallback(async (name: string) => {
    await mustOk(await fetch(`${API}/skills/${name}`, { method: "DELETE" }));
    dispatch({ type: "REMOVE_SKILL", name });
  }, []);

  // ── MCP ───────────────────────────────────────────────────────────────────

  const createMcp = useCallback(
    async (data: { name: string; url: string; auth_env?: string; risk_level?: number }) => {
      const res = await mustOk(await fetch(`${API}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }));
      const server: McpServer = await res.json();
      dispatch({ type: "ADD_MCP", server });
    },
    [],
  );

  const updateMcp = useCallback(
    async (id: string, data: { name: string; url: string; auth_env?: string; risk_level?: number }) => {
      await mustOk(await fetch(`${API}/mcp/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }));
      const current = state.mcpServers.find(s => s.id === id);
      if (current) {
        dispatch({
          type: "UPDATE_MCP",
          server: {
            ...current,
            name: data.name,
            url: data.url,
            auth_env: data.auth_env ?? null,
            risk_level: data.risk_level ?? 1,
          },
        });
      }
    },
    [state.mcpServers],
  );

  const toggleMcp = useCallback(async (id: string, enabled: boolean) => {
    dispatch({ type: "TOGGLE_MCP", id, enabled });
    try {
      await fetch(`${API}/mcp/${id}/toggle`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
    } catch {
      dispatch({ type: "TOGGLE_MCP", id, enabled: !enabled });
    }
  }, []);

  const deleteMcp = useCallback(async (id: string) => {
    await mustOk(await fetch(`${API}/mcp/${id}`, { method: "DELETE" }));
    dispatch({ type: "REMOVE_MCP", id });
  }, []);

  // ── Workspace Paths ───────────────────────────────────────────────────────

  const createWorkspacePath = useCallback(
    async (data: { path: string; description?: string }) => {
      const res = await mustOk(await fetch(`${API}/workspace-paths`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }));
      const path: WorkspacePath = await res.json();
      dispatch({ type: "ADD_WORKSPACE", path });
    },
    [],
  );

  const updateWorkspacePath = useCallback(
    async (id: string, data: { path: string; description?: string }) => {
      await mustOk(await fetch(`${API}/workspace-paths/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }));
      const current = state.workspacePaths.find(p => p.id === id);
      if (current) {
        dispatch({
          type: "UPDATE_WORKSPACE",
          path: { ...current, path: data.path, description: data.description ?? null },
        });
      }
    },
    [state.workspacePaths],
  );

  const toggleWorkspacePath = useCallback(async (id: string, enabled: boolean) => {
    dispatch({ type: "TOGGLE_WORKSPACE", id, enabled });
    try {
      await fetch(`${API}/workspace-paths/${id}/toggle`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
    } catch {
      dispatch({ type: "TOGGLE_WORKSPACE", id, enabled: !enabled });
    }
  }, []);

  const deleteWorkspacePath = useCallback(async (id: string) => {
    await mustOk(await fetch(`${API}/workspace-paths/${id}`, { method: "DELETE" }));
    dispatch({ type: "REMOVE_WORKSPACE", id });
  }, []);

  return {
    ...state,
    setTab: (tab: SettingsTab) => dispatch({ type: "SET_TAB", tab }),
    setPref,
    savePreferences,
    toggleSkill,
    createSkill,
    updateSkill,
    deleteSkill,
    createMcp,
    updateMcp,
    toggleMcp,
    deleteMcp,
    createWorkspacePath,
    updateWorkspacePath,
    toggleWorkspacePath,
    deleteWorkspacePath,
    reload: loadAll,
  };
}
