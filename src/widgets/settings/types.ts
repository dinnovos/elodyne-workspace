export type PreferenceKey =
  | "provider.name"
  | "provider.model"
  | "provider.temperature"
  | "provider.max_tokens"
  | "identity.language"
  | "conversation.max_history";

export interface PreferencesMap {
  [key: string]: string | number | boolean;
}

export interface SkillEntry {
  name: string;
  enabled: boolean;
  kind: "builtin" | "custom";
  // only present for custom skills
  description?: string;
  allowed_tools?: string[];
  risk_level?: number;
  domain?: string;
  auto_invoke?: boolean;
  user_invocable?: boolean;
  instructions?: string;
  source?: string;
}

export interface CustomSkillInput {
  name: string;
  description: string;
  allowed_tools: string[];
  risk_level: number;
  domain: string;
  auto_invoke: boolean;
  user_invocable: boolean;
  instructions: string;
}

export interface McpServer {
  id: string;
  name: string;
  url: string;
  auth_env: string | null;
  risk_level: number;
  enabled: boolean;
  source: "yaml" | "db";
  created_at: string;
}

export interface WorkspacePath {
  id: string;
  path: string;
  description: string | null;
  enabled: boolean;
  created_at: string;
}

export type SettingsTab = "general" | "skills" | "mcp" | "workspace";
