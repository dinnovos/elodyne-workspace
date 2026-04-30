import { apiGet } from "./client";

export interface SystemInfo {
  platform:        string;  // "windows" | "linux" | "macos"
  mcp_config_path: string;
}

let _cache: Promise<SystemInfo> | null = null;

export function getSystemInfo(): Promise<SystemInfo> {
  if (!_cache) {
    _cache = apiGet<SystemInfo>("/api/v1/system/info").catch(() => ({
      platform:        "unknown",
      mcp_config_path: "",
    }));
  }
  return _cache;
}
