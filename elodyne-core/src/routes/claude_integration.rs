// Connecting Claude Code to Elodyne on this machine, once for every folder:
//   - the MCP server, registered globally in `~/.claude.json`;
//   - the SessionStart hook, in the user's `~/.claude/settings.json` (see agent_config);
//   - the skills, installed locally in `~/.claude/skills/elodyne-*` (see skills).
// Older versions registered Elodyne per folder and installed hooks in each project; Connect
// removes those, since a folder's own entry would win over the global one.
//
//   GET  /api/v1/claude/status    what is in place
//   POST /api/v1/claude/connect   put everything in place

use std::path::{Path, PathBuf};

use axum::{extract::State, response::Json};
use serde_json::{json, Value};

use crate::state::AppState;

const MCP_SERVER_NAME: &str = "elodyne";

pub(crate) fn home_dir() -> Option<PathBuf> {
    std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).ok().map(PathBuf::from)
}

fn claude_json_path(home: &Path) -> PathBuf {
    home.join(".claude.json")
}

/// Where Claude Code reaches Elodyne's MCP endpoint.
pub fn mcp_url(port: u16) -> String {
    format!("http://localhost:{port}/mcp")
}

fn is_current(entry: &Value, port: u16) -> bool {
    entry.get("type").and_then(Value::as_str) == Some("http")
        && entry.get("url").and_then(Value::as_str) == Some(mcp_url(port).as_str())
}

/// Folders with their own Elodyne entry (`projects.<folder>.mcpServers.elodyne`).
fn folders_with_entry(config: &Value) -> Vec<String> {
    config.get("projects").and_then(Value::as_object).into_iter().flatten()
        .filter(|(_, p)| p.get("mcpServers").and_then(|m| m.get(MCP_SERVER_NAME)).is_some())
        .map(|(folder, _)| folder.clone())
        .collect()
}

/// Reads `~/.claude.json`. `Ok(None)` when it doesn't exist; an error when it exists but isn't
/// a JSON object — it holds the user's whole Claude Code config, so it is then left alone.
fn read_claude_json(path: &Path) -> Result<Option<Value>, String> {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("cannot read {}: {e}", path.display())),
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(v) if v.is_object() => Ok(Some(v)),
        _ => Err(format!("{} is not a valid JSON object — left untouched", path.display())),
    }
}

/// Writes through a sibling temp file + rename, so an interrupted write never leaves the
/// user's config half-written.
fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    let tmp = path.with_extension("json.elodyne-tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("replace {}: {e}", path.display())
    })
}

/// True when Elodyne is registered globally at the current endpoint and no folder keeps an
/// entry of its own (older versions' entries point at the retired SSE transport).
fn check_mcp_registered(home: &Path, port: u16) -> bool {
    let Ok(Some(config)) = read_claude_json(&claude_json_path(home)) else { return false };
    let global_ok = config.get("mcpServers").and_then(|s| s.get(MCP_SERVER_NAME)).is_some_and(|e| is_current(e, port));
    global_ok && folders_with_entry(&config).is_empty()
}

/// Registers Elodyne globally in `~/.claude.json` and removes its per-folder entries, keeping
/// everything else. Returns the folders that had an entry, so their old hooks can be cleaned.
fn register_global_mcp(home: &Path, port: u16) -> Result<Vec<String>, String> {
    let path = claude_json_path(home);
    let mut config = read_claude_json(&path)?.unwrap_or_else(|| json!({}));
    let folders = folders_with_entry(&config);
    let obj = config.as_object_mut().ok_or("not a JSON object")?;
    obj.entry("mcpServers").or_insert_with(|| json!({}))
        .as_object_mut().ok_or("\"mcpServers\" is not an object")?
        .insert(MCP_SERVER_NAME.to_string(), json!({ "type": "http", "url": mcp_url(port) }));
    if let Some(projects) = obj.get_mut("projects").and_then(Value::as_object_mut) {
        for project in projects.values_mut() {
            if let Some(servers) = project.get_mut("mcpServers").and_then(Value::as_object_mut) {
                servers.remove(MCP_SERVER_NAME);
            }
        }
    }
    let content = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    write_atomic(&path, &content)?;
    Ok(folders)
}

/// Brings local skill copies the user installed earlier up to date with this version.
pub fn refresh_local_skills() {
    if let Some(home) = home_dir() {
        crate::skills::refresh_local(&home);
    }
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

pub async fn get_status(State(state): State<AppState>) -> Json<Value> {
    let Some(home) = home_dir() else {
        return Json(json!({ "mcp_registered": false, "skill_installed": false, "hook_installed": false,
            "connected": false, "mcp_url": mcp_url(state.port) }));
    };
    let mcp_registered  = check_mcp_registered(&home, state.port);
    let skill_installed = crate::skills::local_installed(&home);
    let hook_installed  = crate::agent_config::global_hook_installed(&home, state.port).await;
    Json(json!({
        "mcp_registered":  mcp_registered,
        "skill_installed": skill_installed,
        "hook_installed":  hook_installed,
        "connected":       mcp_registered && skill_installed && hook_installed,
        "mcp_url":         mcp_url(state.port),
    }))
}

pub async fn connect(State(state): State<AppState>) -> Json<Value> {
    let Some(home) = home_dir() else {
        return Json(json!({ "connected": false, "errors": ["cannot determine the home folder"] }));
    };
    let mut errors = Vec::new();

    let mcp_ok = match register_global_mcp(&home, state.port) {
        Ok(folders) => {
            for folder in folders {
                let cleaned = crate::agent_config::clean_project_folder(Path::new(&folder)).await;
                errors.extend(cleaned.errors);
            }
            true
        }
        Err(e) => {
            errors.push(e);
            false
        }
    };
    let hook_ok = match crate::agent_config::install_global_hook(&home, state.port).await {
        Ok(()) => true,
        Err(e) => {
            errors.push(e);
            false
        }
    };
    let skill_ok = match crate::skills::install_local(&home) {
        Ok(()) => true,
        Err(e) => {
            errors.push(e);
            false
        }
    };
    if !errors.is_empty() {
        tracing::warn!(?errors, "connecting Claude Code left some things undone");
    }
    Json(json!({
        "mcp_registered":  mcp_ok,
        "skill_installed": skill_ok,
        "hook_installed":  hook_ok,
        "connected":       mcp_ok && skill_ok && hook_ok,
        "errors":          errors,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connect_registers_globally_and_drops_folder_entries() {
        let home = tempfile::tempdir().unwrap();
        let path = claude_json_path(home.path());
        std::fs::write(&path, json!({
            "theme": "dark",
            "mcpServers": { "other": { "type": "stdio" } },
            "projects": {
                "D:/a": { "mcpServers": { "elodyne": { "type": "sse", "url": "http://localhost:3335/api/v1/mcp/sse" } } },
                "D:/b": { "mcpServers": { "elodyne": { "type": "http", "url": mcp_url(3335) }, "other": { "type": "sse" } } },
                "D:/c": { "allowedTools": [] }
            }
        }).to_string()).unwrap();
        assert!(!check_mcp_registered(home.path(), 3335));

        let folders = register_global_mcp(home.path(), 3335).unwrap();
        assert_eq!(folders.len(), 2);
        let cfg: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(cfg["theme"], "dark", "the rest of the config is kept");
        assert_eq!(cfg["mcpServers"]["other"], json!({ "type": "stdio" }));
        assert_eq!(cfg["projects"]["D:/b"]["mcpServers"]["other"], json!({ "type": "sse" }), "other servers untouched");
        assert!(folders_with_entry(&cfg).is_empty());
        assert!(check_mcp_registered(home.path(), 3335));
    }

    #[test]
    fn a_broken_claude_json_is_never_overwritten() {
        let home = tempfile::tempdir().unwrap();
        let path = claude_json_path(home.path());
        std::fs::write(&path, "{ broken").unwrap();
        assert!(register_global_mcp(home.path(), 3335).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken");
    }
}
