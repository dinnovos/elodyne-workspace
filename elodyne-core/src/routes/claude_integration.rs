use axum::{extract::State, response::Json};
use serde_json::{json, Value};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Helpers: home dir + path resolution
// ---------------------------------------------------------------------------

fn home_dir() -> Option<String> {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()
}

fn claude_json_path() -> Option<String> {
    home_dir().map(|h| format!("{h}/.claude.json"))
}

// ---------------------------------------------------------------------------
// Status checks
// ---------------------------------------------------------------------------

/// Where Claude Code reaches Elodyne's MCP endpoint.
pub fn mcp_url(port: u16) -> String {
    format!("http://localhost:{port}/mcp")
}

fn is_current(entry: &Value, port: u16) -> bool {
    entry.get("type").and_then(Value::as_str) == Some("http")
        && entry.get("url").and_then(Value::as_str) == Some(mcp_url(port).as_str())
}

/// Elodyne's entries registered for single folders (`projects.<folder>.mcpServers.elodyne`).
fn folder_entries(config: &mut Value) -> Vec<&mut Value> {
    config.get_mut("projects").and_then(Value::as_object_mut).into_iter()
        .flat_map(|projects| projects.values_mut())
        .filter_map(|p| p.get_mut("mcpServers").and_then(|m| m.get_mut("elodyne")))
        .collect()
}

/// True when `~/.claude.json` registers Elodyne at the current endpoint, globally and in every
/// folder that has its own entry. An entry from an older version (the SSE transport) counts as
/// missing, so the app offers to reconnect.
pub fn check_mcp_registered(port: u16) -> bool {
    let Some(path_str) = claude_json_path() else { return false };
    let Ok(raw) = std::fs::read_to_string(path_str) else { return false };
    let Ok(mut config) = serde_json::from_str::<Value>(&raw) else { return false };
    let global_ok = config.get("mcpServers").and_then(|s| s.get("elodyne")).is_some_and(|e| is_current(e, port));
    global_ok && folder_entries(&mut config).into_iter().all(|e| is_current(e, port))
}

/// True when the local copies of Elodyne's skills are installed with the current text.
pub fn check_skill_installed() -> bool {
    home_dir().is_some_and(|h| crate::skills::local_installed(std::path::Path::new(&h)))
}

/// Brings local skill copies the user installed earlier up to date with this version.
pub fn refresh_local_skills() {
    if let Some(home) = home_dir() {
        crate::skills::refresh_local(std::path::Path::new(&home));
    }
}

// ---------------------------------------------------------------------------
// Write operations
// ---------------------------------------------------------------------------

/// Register Elodyne MCP globally in `~/.claude.json`, and update its per-folder entries.
/// Returns true on success.
pub fn register_global_mcp(port: u16) -> bool {
    let Some(path_str) = claude_json_path() else { return false };
    let path = std::path::Path::new(&path_str);

    let raw = std::fs::read_to_string(path).unwrap_or_else(|_| "{}".to_string());
    let mut config: Value = serde_json::from_str(&raw).unwrap_or(json!({}));

    let Some(obj) = config.as_object_mut() else { return false };

    let servers = obj.entry("mcpServers").or_insert(json!({}));
    if let Some(map) = servers.as_object_mut() {
        map.insert(
            "elodyne".to_string(),
            json!({
                "type": "http",
                "url":  mcp_url(port),
            }),
        );
    }
    // Folders registered by older versions still point at the SSE transport, and a folder's
    // entry wins over the global one in Claude Code: bring them to the current endpoint.
    for entry in folder_entries(&mut config) {
        *entry = json!({ "type": "http", "url": mcp_url(port) });
    }

    match serde_json::to_string_pretty(&config) {
        Ok(content) => {
            if std::fs::write(path, content).is_ok() {
                tracing::info!("elodyne MCP registered globally in ~/.claude.json");
                true
            } else {
                tracing::warn!("register_global_mcp: write failed");
                false
            }
        }
        Err(e) => {
            tracing::warn!("register_global_mcp: serialize failed: {e}");
            false
        }
    }
}

/// Install Elodyne's skills as local Claude Code skills (`~/.claude/skills/elodyne-*`), which
/// work in every account and session; the same skills are also served over MCP.
pub fn write_global_skill() -> bool {
    let Some(home) = home_dir() else { return false };
    match crate::skills::install_local(std::path::Path::new(&home)) {
        Ok(()) => {
            tracing::info!("Elodyne skills installed in ~/.claude/skills");
            true
        }
        Err(e) => {
            tracing::warn!(error = %e, "could not install the Elodyne skills");
            false
        }
    }
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

pub async fn get_status(State(state): State<AppState>) -> Json<Value> {
    let mcp_registered  = check_mcp_registered(state.port);
    let skill_installed = check_skill_installed();
    Json(json!({
        "mcp_registered":  mcp_registered,
        "skill_installed": skill_installed,
        "connected":       mcp_registered && skill_installed,
        "mcp_url":         mcp_url(state.port),
    }))
}

pub async fn connect(State(state): State<AppState>) -> Json<Value> {
    let mcp_ok   = register_global_mcp(state.port);
    let skill_ok = write_global_skill();
    Json(json!({
        "mcp_registered":  mcp_ok,
        "skill_installed": skill_ok,
        "connected":       mcp_ok && skill_ok,
    }))
}

#[cfg(test)]
mod tests {
    use super::{folder_entries, is_current, mcp_url};
    use serde_json::json;

    #[test]
    fn old_folder_entries_are_found_and_judged() {
        let mut config = json!({
            "mcpServers": { "elodyne": { "type": "http", "url": mcp_url(3335) } },
            "projects": {
                "D:/a": { "mcpServers": { "elodyne": { "type": "sse", "url": "http://localhost:3335/api/v1/mcp/sse" } } },
                "D:/b": { "mcpServers": { "elodyne": { "type": "http", "url": mcp_url(3335) }, "other": { "type": "sse" } } },
                "D:/c": { "allowedTools": [] }
            }
        });
        let entries = folder_entries(&mut config);
        assert_eq!(entries.len(), 2, "only Elodyne's own entries, never another server's");
        let current: Vec<bool> = entries.iter().map(|e| is_current(e, 3335)).collect();
        assert_eq!(current, [false, true]);
        for e in folder_entries(&mut config) {
            *e = json!({ "type": "http", "url": mcp_url(3335) });
        }
        assert_eq!(config["projects"]["D:/b"]["mcpServers"]["other"], json!({ "type": "sse" }), "other servers untouched");
        assert!(folder_entries(&mut config).iter().all(|e| is_current(e, 3335)));
    }
}
