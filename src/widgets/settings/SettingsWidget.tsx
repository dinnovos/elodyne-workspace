import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useSettings } from "./useSettings";
import { GeneralTab } from "./tabs/GeneralTab";
import { SkillsTab } from "./tabs/SkillsTab";
import { McpTab } from "./tabs/McpTab";
import { WorkspaceTab } from "./tabs/WorkspaceTab";
import "./SettingsWidget.css";

export function SettingsWidget({ id }: WidgetProps) {
  const {
    tab, setTab,
    preferences, skills, mcpServers, workspacePaths,
    loading, saving, error,
    setPref, savePreferences,
    toggleSkill, createSkill, updateSkill, deleteSkill,
    createMcp, updateMcp, toggleMcp, deleteMcp,
    createWorkspacePath, updateWorkspacePath, toggleWorkspacePath, deleteWorkspacePath,
  } = useSettings();

  useWidgetReport(id, { active_tab: tab });

  return (
    <div className="settings-root">
      <nav className="settings-tabs">
        <button
          className={`settings-tab ${tab === "general" ? "settings-tab--active" : ""}`}
          onClick={() => setTab("general")}
        >
          General
        </button>
        <button
          className={`settings-tab ${tab === "skills" ? "settings-tab--active" : ""}`}
          onClick={() => setTab("skills")}
        >
          Skills
        </button>
        <button
          className={`settings-tab ${tab === "mcp" ? "settings-tab--active" : ""}`}
          onClick={() => setTab("mcp")}
        >
          MCP
        </button>
        <button
          className={`settings-tab ${tab === "workspace" ? "settings-tab--active" : ""}`}
          onClick={() => setTab("workspace")}
        >
          Workspace
        </button>
      </nav>

      {loading && <div className="settings-loader">Cargando…</div>}
      {error && <div className="settings-error">{error}</div>}

      {!loading && (
        <div className="settings-body">
          {tab === "general" && (
            <GeneralTab
              preferences={preferences}
              saving={saving}
              onChange={setPref}
              onSave={savePreferences}
            />
          )}
          {tab === "skills" && (
            <SkillsTab
              skills={skills}
              onToggle={toggleSkill}
              onCreate={createSkill}
              onUpdate={updateSkill}
              onDelete={deleteSkill}
            />
          )}
          {tab === "mcp" && (
            <McpTab
              servers={mcpServers}
              onCreate={createMcp}
              onUpdate={updateMcp}
              onToggle={toggleMcp}
              onDelete={deleteMcp}
            />
          )}
          {tab === "workspace" && (
            <WorkspaceTab
              paths={workspacePaths}
              onCreate={createWorkspacePath}
              onUpdate={updateWorkspacePath}
              onToggle={toggleWorkspacePath}
              onDelete={deleteWorkspacePath}
            />
          )}
        </div>
      )}
    </div>
  );
}
