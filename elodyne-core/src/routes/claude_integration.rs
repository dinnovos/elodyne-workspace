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

fn skill_path() -> Option<String> {
    home_dir().map(|h| format!("{h}/.claude/commands/elodyne.md"))
}

// ---------------------------------------------------------------------------
// Status checks
// ---------------------------------------------------------------------------

pub fn check_mcp_registered() -> bool {
    let Some(path_str) = claude_json_path() else { return false };
    let Ok(raw) = std::fs::read_to_string(path_str) else { return false };
    let Ok(config) = serde_json::from_str::<Value>(&raw) else { return false };
    config
        .get("mcpServers")
        .and_then(|s| s.get("elodyne"))
        .is_some()
}

pub fn check_skill_installed() -> bool {
    skill_path()
        .map(|p| std::path::Path::new(&p).exists())
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Write operations
// ---------------------------------------------------------------------------

/// Register Elodyne MCP globally in `~/.claude.json`. Returns true on success.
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
                "type": "sse",
                "url":  format!("http://localhost:{port}/api/v1/mcp/sse"),
            }),
        );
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

/// Write `~/.claude/commands/elodyne.md`. Returns true on success.
pub fn write_global_skill(port: u16) -> bool {
    let Some(home) = home_dir() else { return false };
    let dir      = format!("{home}/.claude/commands");
    let path_str = format!("{dir}/elodyne.md");

    if std::fs::create_dir_all(&dir).is_err() {
        tracing::warn!("write_global_skill: create_dir_all failed");
        return false;
    }

    let content = build_elodyne_skill(port);
    if std::fs::write(&path_str, content).is_ok() {
        tracing::info!("elodyne skill written (~/.claude/commands/elodyne.md)");
        true
    } else {
        tracing::warn!("write_global_skill: write failed");
        false
    }
}

fn build_elodyne_skill(port: u16) -> String {
    let url = format!("http://localhost:{port}");
    format!(r##"# Elodyne Workspace

You are connected to **Elodyne** — an AI workspace with persistent memory, kanban tasks, and a knowledge graph.

MCP server: `{url}/api/v1/mcp/sse` (already registered — tools are available).

---

## Session startup

1. Call `project_list` to see available projects.
2. If working on a specific project, call `kanban_next_task` with `project_id` to pick up pending work.
3. Call `learning_list` (optionally with `project_path`) to load prior session learnings.

## Task workflow

| Step | Tool |
|------|------|
| See pending work | `kanban_next_task project_id="..."` |
| Claim task | `kanban_move_task id="..." task_status="doing"` |
| Finish task | `kanban_move_task id="..." task_status="done"` |
| Create task | `kanban_create_task title="..." project_id="..."` |

## Knowledge graph

| Goal | Tool |
|------|------|
| Find existing info | `knowledge_search query="..."` — always call before saving |
| Save a finding | `knowledge_save title="..." content="..." node_type="atomic"` |
| Link nodes | `knowledge_link from_id="..." to_id="..."` |
| Save workflow | `knowledge_save ... node_type="workflow"` |

## Learnings (cross-session memory)

| Goal | Tool |
|------|------|
| Save a convention | `learning_save content="..." category="convention" project_path="..."` |
| Save an error fix | `learning_save content="..." category="error"` |
| Load prior context | `learning_list project_path="..."` |

## Visual feedback (operations > 2s)

```
canvas_send_event
  event_type: "agent.thinking"
  payload: {{ "agent_name": "Claude", "thinking": true, "project_id": "..." }}
```

Send `thinking: false` when done.

## End of session

Always call `session_save` before finishing or before `/compact`:

```
session_save
  summary: "Tasks completed + decisions made + what's pending"
  agent_name: "Claude"
  project_id: "..."
```

---

## Tool quick reference

**Projects**: `project_list` · `project_create` · `project_resolve` · `project_get_claude_md`

**Tasks**: `kanban_list_tasks` · `kanban_get_task` · `kanban_create_task` · `kanban_update_task` · `kanban_move_task` · `kanban_delete_task` · `kanban_next_task`

**Knowledge**: `knowledge_search` · `knowledge_read` · `knowledge_save` · `knowledge_update` · `knowledge_link` · `knowledge_unlink` · `knowledge_list` · `knowledge_edges`

**Learnings**: `learning_save` · `learning_list` · `learning_search` · `learning_update` · `learning_delete`

**Sessions**: `session_save` · `session_list` · `session_get`

**Canvas**: `canvas_get_state` · `canvas_set_layout` · `canvas_send_event`
"##)
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

pub async fn get_status(State(state): State<AppState>) -> Json<Value> {
    let mcp_registered  = check_mcp_registered();
    let skill_installed = check_skill_installed();
    Json(json!({
        "mcp_registered":  mcp_registered,
        "skill_installed": skill_installed,
        "connected":       mcp_registered && skill_installed,
        "mcp_url":         format!("http://localhost:{}/api/v1/mcp/sse", state.port),
    }))
}

pub async fn connect(State(state): State<AppState>) -> Json<Value> {
    let mcp_ok   = register_global_mcp(state.port);
    let skill_ok = write_global_skill(state.port);
    Json(json!({
        "mcp_registered":  mcp_ok,
        "skill_installed": skill_ok,
        "connected":       mcp_ok && skill_ok,
    }))
}
