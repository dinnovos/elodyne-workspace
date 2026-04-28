// MCP tool registry and REST endpoints (debug/testing).
//
//   GET  /api/v1/mcp/tools   — list all tools in MCP format
//   POST /api/v1/mcp/call    — execute a tool by name
//
// Primary transport is SSE — see mcp_sse.rs.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Tool registry
// ---------------------------------------------------------------------------

struct ToolDef {
    name: &'static str,
    description: &'static str,
    schema_fn: fn() -> Value,
}

fn schema<T: schemars::JsonSchema>() -> Value {
    serde_json::to_value(schemars::schema_for!(T)).unwrap_or_default()
}

// Argument types — exist solely for JsonSchema generation, fields are not read directly.
#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SearchArgs {
    query: String,
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ReadArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SaveArgs {
    title: String,
    content: String,
    #[schemars(default)]
    node_type: Option<String>,
    #[schemars(default)]
    tags: Option<Vec<String>>,
    /// IDs of existing nodes to link this new node to.
    /// REQUIRED when node_type is "daily" — daily notes must be associated
    /// with at least one existing node (project, person, concept, etc.).
    /// Use knowledge_search first to find the right node IDs.
    #[schemars(default)]
    links: Option<Vec<String>>,
    /// REQUIRED: your AI model name. Use exactly: "Claude", "GPT-4o", "Gemini", or your actual model name.
    created_by_name: String,
    /// Brief sentence explaining why you created this node (shown as agent attribution).
    #[schemars(default)]
    agent_context: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct UpdateArgs {
    id: String,
    #[schemars(default)]
    title: Option<String>,
    #[schemars(default)]
    content: Option<String>,
    #[schemars(default)]
    tags: Option<Vec<String>>,
    #[schemars(default)]
    status: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LinkArgs {
    from_id: String,
    to_id: String,
    #[schemars(default)]
    relation: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct DeleteArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ListArgs {
    #[schemars(default)]
    node_type: Option<String>,
    #[schemars(default)]
    tag: Option<String>,
    #[schemars(default)]
    status: Option<String>,
    #[schemars(default)]
    title_contains: Option<String>,
    #[schemars(default)]
    limit: Option<u32>,
    #[schemars(default)]
    offset: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct EdgesArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct UnlinkArgs {
    id: String,
}

// ── Kanban arg structs ──────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanListProjectsArgs {}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanCreateProjectArgs {
    name: String,
    /// Hex color, e.g. "#6366f1". Defaults to indigo.
    #[schemars(default)]
    color: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// Absolute filesystem path to bind this project to a local directory.
    /// Used by kanban_next_task to auto-resolve the project from a working directory.
    #[schemars(default)]
    path: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanUpdateProjectArgs {
    id: String,
    #[schemars(default)]
    name: Option<String>,
    #[schemars(default)]
    color: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// Set or clear the filesystem path binding.
    /// Pass null to remove the binding.
    #[schemars(default)]
    path: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanDeleteProjectArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanListTasksArgs {
    /// Filter by project id. Omit for all projects.
    #[schemars(default)]
    project_id: Option<String>,
    /// Filter by status: "todo", "doing", or "done".
    #[schemars(default)]
    status: Option<String>,
    /// Filter by priority: "low", "medium", or "high".
    #[schemars(default)]
    priority: Option<String>,
    /// Maximum number of tasks to return. Defaults to 50.
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanCreateTaskArgs {
    title: String,
    /// "todo" (default), "doing", or "done".
    #[schemars(default)]
    status: Option<String>,
    /// "low", "medium", or "high".
    #[schemars(default)]
    priority: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// ISO 8601 date string, e.g. "2025-12-31".
    #[schemars(default)]
    due_date: Option<String>,
    #[schemars(default)]
    project_id: Option<String>,
    /// REQUIRED: your AI model name. Use exactly: "Claude", "GPT-4o", "Gemini", or your actual model name.
    created_by_name: String,
    /// Brief sentence explaining why you created this task (shown as agent attribution).
    #[schemars(default)]
    agent_context: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanUpdateTaskArgs {
    id: String,
    #[schemars(default)]
    title: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// "todo", "doing", or "done".
    #[schemars(default)]
    status: Option<String>,
    /// "low", "medium", or "high". Pass null to clear.
    #[schemars(default)]
    priority: Option<String>,
    /// ISO 8601 date. Pass null to clear.
    #[schemars(default)]
    due_date: Option<String>,
    /// Move to a different project. Pass null to unassign.
    #[schemars(default)]
    project_id: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanMoveTaskArgs {
    id: String,
    /// "todo", "doing", or "done".
    status: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanDeleteTaskArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanGetTaskArgs {
    /// Task id returned by kanban_list_tasks or kanban_next_task.
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanNextTaskArgs {
    /// Absolute filesystem path of the current working directory.
    /// The server finds the project whose path is the longest prefix of this value.
    #[schemars(default)]
    path: Option<String>,
    /// Explicit project id — takes precedence over path if both are provided.
    /// Omit both path and project_id to get the next pending task across all projects.
    #[schemars(default)]
    project_id: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasGetStateArgs {}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasSetLayoutArgs {
    /// Active theme: "dark", "light", or "jarvis". Omit to leave unchanged.
    #[schemars(default)]
    theme: Option<String>,
    /// Background: "none", "aurora", "jarvis", "nebula", "orb", "fire-orb". Omit to leave unchanged.
    #[schemars(default)]
    background: Option<String>,
    /// Complete desired widget list. If provided, widgets not in this list will be closed.
    /// Each widget: { type, pos?: [x,y], size?: [w,h], minimized?: bool, maximized?: bool, config?: {} }
    /// Widget types: chat, knowledge, sessions, kanban, settings.
    #[schemars(default)]
    widgets: Option<Vec<serde_json::Value>>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasSendEventArgs {
    /// Event type: "chat.inject" or "data.changed"
    event_type: String,
    /// Payload — for chat.inject: { message, session_id? }; for data.changed: { resource }
    payload: serde_json::Value,
}

const TOOL_DEFS: &[ToolDef] = &[
    ToolDef {
        name: "knowledge_search",
        description: "Full-text search over the user's personal knowledge graph. \
                      Returns nodes ranked by relevance with id, title, type, tags and a content snippet. \
                      Always call this BEFORE knowledge_save (to avoid duplicates) and BEFORE \
                      knowledge_update (to find the node id). Limit defaults to 10, max 50.",
        schema_fn: || schema::<SearchArgs>(),
    },
    ToolDef {
        name: "knowledge_read",
        description: "Read the complete content of a single node by id or exact title. \
                      Use this after knowledge_search when you need the full text before updating \
                      or summarising. Returns title, content, type, status, tags, and timestamps.",
        schema_fn: || schema::<ReadArgs>(),
    },
    ToolDef {
        name: "knowledge_save",
        description: "Create a new node in the user's personal knowledge graph. \
                      Workflow: (1) call knowledge_search first — if a matching node exists, \
                      call knowledge_update instead. (2) Choose node_type carefully: \
                      'atomic' = single idea (default), 'concept' = abstract principle, \
                      'research' = findings/sources, 'project' = active project, \
                      'person' = real person, 'moc' = index/map of content, \
                      'daily' = journal entry for today. \
                      (3) For node_type 'daily' you MUST pass at least one existing node id in \
                      'links' — the request will be rejected otherwise. \
                      (4) After saving, call knowledge_link to connect the new node to related ones. \
                      (5) Always set created_by_name to your model name (e.g. 'Claude', 'GPT-4o', \
                      'Gemini') and agent_context to a brief sentence explaining why you created \
                      this node. Both are shown to the user as agent attribution.",
        schema_fn: || schema::<SaveArgs>(),
    },
    ToolDef {
        name: "knowledge_update",
        description: "Update title, content, tags, status, or type of an existing node. \
                      Workflow: (1) call knowledge_search to get the node id, \
                      (2) call knowledge_read to fetch current content so you can merge rather than \
                      overwrite, (3) call this with only the fields that need to change. \
                      Status values: 'active' (default), 'archived', 'draft'.",
        schema_fn: || schema::<UpdateArgs>(),
    },
    ToolDef {
        name: "knowledge_link",
        description: "Create a directed typed link between two nodes (from_id → to_id). \
                      Relation types: 'related' (default), 'supports', 'contradicts', \
                      'part_of', 'references', 'created_by'. \
                      Call this after knowledge_save to integrate the new node into the graph. \
                      Use knowledge_edges first if you are unsure whether a link already exists.",
        schema_fn: || schema::<LinkArgs>(),
    },
    ToolDef {
        name: "knowledge_delete",
        description: "Soft-archive a node — it is hidden from search but not permanently deleted. \
                      Use only when the user explicitly asks to forget, remove, or delete something \
                      from their memory. If the user just wants to update content, use knowledge_update.",
        schema_fn: || schema::<DeleteArgs>(),
    },
    ToolDef {
        name: "knowledge_list",
        description: "List nodes with optional filters: node_type, tag, status, title_contains. \
                      Use to browse, discover, or audit the graph when you do not have a specific \
                      search query. Defaults to status='active', limit=20.",
        schema_fn: || schema::<ListArgs>(),
    },
    ToolDef {
        name: "knowledge_edges",
        description: "Get all outgoing (→) and incoming (←) links of a node, including link ids. \
                      Use this before knowledge_link (to avoid duplicate links) and before \
                      knowledge_unlink (to find the link id to delete).",
        schema_fn: || schema::<EdgesArgs>(),
    },
    ToolDef {
        name: "knowledge_unlink",
        description: "Permanently delete a specific link by its link id. \
                      Call knowledge_edges first to list links and find the correct id. \
                      This cannot be undone — prefer knowledge_delete on a node only when \
                      the user explicitly asks to sever a connection.",
        schema_fn: || schema::<UnlinkArgs>(),
    },
    // ── Kanban ────────────────────────────────────────────────────────────────
    ToolDef {
        name: "kanban_list_projects",
        description: "List all Kanban projects with their id, name, color, description, path binding, \
                      and creation date. Use this to discover available projects and their ids \
                      before calling other kanban tools.",
        schema_fn: || schema::<KanbanListProjectsArgs>(),
    },
    ToolDef {
        name: "kanban_create_project",
        description: "Create a new Kanban project. Optionally bind it to a local filesystem path \
                      so that kanban_next_task can auto-resolve it when working in that directory.",
        schema_fn: || schema::<KanbanCreateProjectArgs>(),
    },
    ToolDef {
        name: "kanban_update_project",
        description: "Update name, color, description, or filesystem path of an existing project. \
                      Pass path=null to remove the directory binding.",
        schema_fn: || schema::<KanbanUpdateProjectArgs>(),
    },
    ToolDef {
        name: "kanban_delete_project",
        description: "Permanently delete a project. Tasks belonging to it become unassigned (not deleted).",
        schema_fn: || schema::<KanbanDeleteProjectArgs>(),
    },
    ToolDef {
        name: "kanban_list_tasks",
        description: "List Kanban tasks with optional filters: project_id, status (todo/doing/done), \
                      priority (low/medium/high). Returns id, title, status, priority, due_date, \
                      and project_id for each task. Defaults to limit 50. \
                      Use kanban_get_task to read the full description of a specific task.",
        schema_fn: || schema::<KanbanListTasksArgs>(),
    },
    ToolDef {
        name: "kanban_get_task",
        description: "Get the full details of a single Kanban task by id: title, description, \
                      status, priority, due_date, project_id, and timestamps. \
                      Use this after kanban_next_task or kanban_list_tasks when you need the \
                      complete task content (especially the description, which list views may truncate). \
                      Prefer kanban_list_tasks when you need multiple tasks at once.",
        schema_fn: || schema::<KanbanGetTaskArgs>(),
    },
    ToolDef {
        name: "kanban_create_task",
        description: "Create a new task in the Kanban board. Status defaults to 'todo'. \
                      Provide project_id to assign it to a project. \
                      Always set created_by_name to your model name (e.g. 'Claude', 'GPT-4o', \
                      'Gemini') and agent_context to a brief sentence explaining why you created \
                      this task. Both are shown to the user as agent attribution.",
        schema_fn: || schema::<KanbanCreateTaskArgs>(),
    },
    ToolDef {
        name: "kanban_update_task",
        description: "Update any field of an existing task: title, description, status, priority, \
                      due_date, or project assignment. Pass null to clear optional fields.",
        schema_fn: || schema::<KanbanUpdateTaskArgs>(),
    },
    ToolDef {
        name: "kanban_move_task",
        description: "Move a task to a different status column: 'todo', 'doing', or 'done'. \
                      The task is appended at the bottom of the target column.",
        schema_fn: || schema::<KanbanMoveTaskArgs>(),
    },
    ToolDef {
        name: "kanban_delete_task",
        description: "Permanently delete a task from the Kanban board.",
        schema_fn: || schema::<KanbanDeleteTaskArgs>(),
    },
    ToolDef {
        name: "kanban_next_task",
        description: "Find the next pending task to work on (status='todo', lowest position). \
                      Three modes: \
                      (1) pass project_id to target a specific project; \
                      (2) pass path (absolute working directory) to auto-resolve the project \
                      via longest-prefix match — ideal when the agent is working in a local repo; \
                      (3) omit both to get the first todo task across all projects. \
                      Returns id, title, priority, due date, and a short description excerpt. \
                      Call kanban_get_task with the returned id to read the full description. \
                      Returns a plain message if no pending tasks exist.",
        schema_fn: || schema::<KanbanNextTaskArgs>(),
    },
    // ── Canvas ────────────────────────────────────────────────────────────────
    ToolDef {
        name: "canvas_get_state",
        description: "Read the current state of the user's desktop canvas: open widgets with \
                      their ids, types, positions (x, y), sizes (w, h), and window states, \
                      plus the active theme and background. \
                      Call this before canvas_set_layout to understand what is already open \
                      and avoid closing widgets the user is working with. \
                      Returns 'no_client_connected' if the desktop app is not running.",
        schema_fn: || schema::<CanvasGetStateArgs>(),
    },
    ToolDef {
        name: "canvas_set_layout",
        description: "Declaratively set the canvas layout. The desktop applies only the diff. \
                      Fields: 'theme' ('dark'|'light'|'jarvis'), \
                      'background' ('none'|'aurora'|'jarvis'|'nebula'|'orb'|'fire-orb'), \
                      'widgets' (complete desired widget list — widgets absent from the list are closed). \
                      Widget types: chat, knowledge, kanban, sessions, settings. \
                      Each widget needs: type, x, y, w, h, window_state ('normal'|'minimized'|'maximized'). \
                      Omit 'widgets' to change only theme or background without touching open windows. \
                      Call canvas_get_state first to preserve widgets the user already has open.",
        schema_fn: || schema::<CanvasSetLayoutArgs>(),
    },
    ToolDef {
        name: "canvas_send_event",
        description: "Push a real-time event to the canvas without changing layout. \
                      event_type 'chat.inject' + payload { message, session_id? } injects a message \
                      into the chat widget (use to proactively surface information). \
                      event_type 'data.changed' + payload { resource } tells widgets to refresh \
                      (resource = 'knowledge' | 'tasks' | '*').",
        schema_fn: || schema::<CanvasSendEventArgs>(),
    },
];

// ---------------------------------------------------------------------------
// Shared helpers (used by REST and SSE transports)
// ---------------------------------------------------------------------------

pub fn tools_list_value() -> Value {
    let tools: Vec<Value> = TOOL_DEFS
        .iter()
        .map(|t| json!({
            "name": t.name,
            "description": t.description,
            "inputSchema": (t.schema_fn)(),
        }))
        .collect();
    json!({ "tools": tools })
}

const KNOWLEDGE_WRITE_TOOLS: &[&str] = &[
    "knowledge_save", "knowledge_update", "knowledge_link",
    "knowledge_delete", "knowledge_unlink",
];

const KANBAN_WRITE_TOOLS: &[&str] = &[
    "kanban_create_project", "kanban_update_project", "kanban_delete_project",
    "kanban_create_task", "kanban_update_task", "kanban_move_task", "kanban_delete_task",
];

fn broadcast_kanban_changed(channel: &crate::routes::canvas::CanvasChannel) {
    let msg = serde_json::json!({
        "type": "event",
        "event_type": "data.changed",
        "payload": { "resource": "kanban" }
    }).to_string();
    let _ = channel.send(msg);
}

pub async fn execute_tool_call(
    state: &AppState,
    name: &str,
    args: Value,
) -> Result<String, String> {
    let result = dispatch(name, args, state).await;
    if result.is_ok() {
        if KNOWLEDGE_WRITE_TOOLS.contains(&name) {
            crate::routes::knowledge::broadcast_knowledge_changed(&state.canvas_channel);
        }
        if KANBAN_WRITE_TOOLS.contains(&name) {
            broadcast_kanban_changed(&state.canvas_channel);
        }
    }
    result
}

// ---------------------------------------------------------------------------
// GET /api/v1/mcp/tools
// ---------------------------------------------------------------------------

pub async fn list_tools() -> Json<Value> {
    Json(tools_list_value())
}

// ---------------------------------------------------------------------------
// POST /api/v1/mcp/call
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct McpCallRequest {
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Serialize)]
pub struct McpCallResponse {
    pub content: Vec<McpContent>,
    #[serde(rename = "isError")]
    pub is_error: bool,
}

#[derive(Debug, Serialize)]
pub struct McpContent {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub text: String,
}

impl McpCallResponse {
    fn ok(text: String) -> Self {
        Self { content: vec![McpContent { kind: "text", text }], is_error: false }
    }
    fn err(text: String) -> Self {
        Self { content: vec![McpContent { kind: "text", text }], is_error: true }
    }
}

pub async fn call_tool(
    State(state): State<AppState>,
    Json(req): Json<McpCallRequest>,
) -> Result<Json<McpCallResponse>, (StatusCode, Json<Value>)> {
    match execute_tool_call(&state, &req.name, req.arguments).await {
        Ok(text) => Ok(Json(McpCallResponse::ok(text))),
        Err(e) => Ok(Json(McpCallResponse::err(e))),
    }
}

// ---------------------------------------------------------------------------
// Tool dispatch
// ---------------------------------------------------------------------------

async fn dispatch(
    name: &str,
    args: Value,
    state: &AppState,
) -> Result<String, String> {
    let store = &state.store;
    let user_id = &state.user_id;

    fn get<T: serde::de::DeserializeOwned>(v: &Value, key: &str) -> Option<T> {
        serde_json::from_value(v.get(key)?.clone()).ok()
    }

    match name {
        "knowledge_search" => {
            let query: String = get(&args, "query").ok_or("missing 'query'")?;
            let limit: usize = get::<u32>(&args, "limit").unwrap_or(10) as usize;
            let hits = store.search_text(&query, user_id, limit).await.map_err(|e| e.to_string())?;
            if hits.is_empty() {
                return Ok("No results found.".to_string());
            }
            let lines: Vec<String> = hits.iter().map(|h| {
                format!("- [{}] {} (score: {:.2})", h.node.id, h.node.title, h.score)
            }).collect();
            Ok(format!("Found {} result(s):\n{}", hits.len(), lines.join("\n")))
        }

        "knowledge_read" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.get_node(&id).await.map_err(|e| e.to_string())? {
                None => Err(format!("node '{id}' not found")),
                Some(node) => {
                    let tags = if node.tags.is_empty() { "none".to_string() } else { node.tags.join(", ") };
                    Ok(format!(
                        "# {}\n\nType: {:?} | Status: {} | Tags: {}\n\n{}",
                        node.title, node.node_type, node.status, tags, node.content
                    ))
                }
            }
        }

        "knowledge_save" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let content: String = get(&args, "content").ok_or("missing 'content'")?;
            let node_type_str: String = get(&args, "node_type").unwrap_or_else(|| "atomic".to_string());
            let tags: Vec<String> = get(&args, "tags").unwrap_or_default();
            let links: Vec<String> = get(&args, "links").unwrap_or_default();
            let created_by_name: Option<String> = get(&args, "created_by_name");
            let agent_context: Option<String> = get(&args, "agent_context");

            let node_type = elodyne_memory::NodeType::try_from(node_type_str.as_str())
                .map_err(|e| e.to_string())?;

            if node_type == elodyne_memory::NodeType::Daily && links.is_empty() {
                return Err(
                    "daily notes must be linked to at least one existing node. \
                     Use knowledge_search to find a relevant node (project, person, concept, etc.) \
                     and include its id in the 'links' field.".to_string()
                );
            }

            let new_node = elodyne_memory::NewKnowledgeNode {
                title: title.clone(),
                content,
                node_type,
                tags,
                aliases: vec![],
                properties: serde_json::Value::Object(Default::default()),
                embedding: None,
                user_id: user_id.to_string(),
                created_by: Some("agent".to_string()),
                created_by_name,
                agent_context,
            };
            let node = store.create_node(new_node).await.map_err(|e| e.to_string())?;

            let mut linked = 0usize;
            for to_id in &links {
                if store.create_link(&node.id, to_id, elodyne_memory::RelationType::Related, None)
                    .await.is_ok()
                {
                    linked += 1;
                }
            }

            if linked > 0 {
                Ok(format!("Saved: '{}' (id: {}) — linked to {} node(s)", node.title, node.id, linked))
            } else {
                Ok(format!("Saved: '{}' (id: {})", node.title, node.id))
            }
        }

        "knowledge_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let patch = elodyne_memory::NodePatch {
                title: get(&args, "title"),
                content: get(&args, "content"),
                node_type: get(&args, "node_type"),
                status: get(&args, "status"),
                tags: get(&args, "tags"),
                aliases: None,
                properties: None,
                embedding: None,
            };
            let node = store.update_node(&id, patch).await.map_err(|e| e.to_string())?;
            Ok(format!("Updated: '{}' (id: {})", node.title, node.id))
        }

        "knowledge_link" => {
            let from_id: String = get(&args, "from_id").ok_or("missing 'from_id'")?;
            let to_id: String = get(&args, "to_id").ok_or("missing 'to_id'")?;
            let rel_str: String = get(&args, "relation").unwrap_or_else(|| "related".to_string());
            let relation = elodyne_memory::RelationType::try_from(rel_str.as_str())
                .map_err(|e| e.to_string())?;
            let link = store.create_link(&from_id, &to_id, relation, None)
                .await.map_err(|e| e.to_string())?;
            Ok(format!("Linked {} → {} (id: {})", from_id, to_id, link.id))
        }

        "knowledge_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.archive_node(&id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Archived node '{id}'")),
                false => Err(format!("node '{id}' not found")),
            }
        }

        "knowledge_list" => {
            let filter = elodyne_memory::NodeFilter {
                user_id: Some(user_id.to_string()),
                node_type: get(&args, "node_type"),
                tag: get(&args, "tag"),
                status: get(&args, "status").or(Some("active".to_string())),
                title_contains: get(&args, "title_contains"),
                limit: get::<u32>(&args, "limit").map(|v| v as usize).or(Some(20)),
                offset: get::<u32>(&args, "offset").map(|v| v as usize),
            };
            let nodes = store.list_nodes(filter).await.map_err(|e| e.to_string())?;
            if nodes.is_empty() {
                return Ok("No nodes found.".to_string());
            }
            let lines: Vec<String> = nodes.iter().map(|n| {
                let tags = if n.tags.is_empty() { String::new() } else { format!(" [{}]", n.tags.join(", ")) };
                format!("- [{}] {}{}", n.id, n.title, tags)
            }).collect();
            Ok(format!("{} node(s):\n{}", nodes.len(), lines.join("\n")))
        }

        "knowledge_edges" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let (edges, backlinks) = tokio::try_join!(
                store.get_edges(&id),
                store.get_backlinks(&id),
            ).map_err(|e| e.to_string())?;
            let mut lines = Vec::new();
            for e in &edges {
                lines.push(format!("→ {} ({}) [{}]", e.to_id, e.relation_type, e.id));
            }
            for b in &backlinks {
                lines.push(format!("← {} ({}) [{}]", b.from_id, b.relation_type, b.id));
            }
            if lines.is_empty() {
                Ok(format!("Node '{id}' has no links."))
            } else {
                Ok(format!("Links for '{id}':\n{}", lines.join("\n")))
            }
        }

        "knowledge_unlink" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.delete_link(&id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Deleted link '{id}'")),
                false => Err(format!("link '{id}' not found")),
            }
        }

        "canvas_get_state" => {
            let guard = state.canvas_state.lock().await;
            match guard.as_ref() {
                Some(canvas) => Ok(serde_json::to_string_pretty(canvas).unwrap_or_default()),
                None => Ok("No desktop client connected.".to_string()),
            }
        }

        "canvas_set_layout" => {
            *state.pending_layout.lock().await = Some(args.clone());
            let msg = json!({ "type": "set_layout", "layout": args }).to_string();
            let clients = state.canvas_channel.send(msg).unwrap_or(0);
            if clients == 0 {
                Ok("Layout saved. No desktop client connected — will apply when it connects.".to_string())
            } else {
                Ok(format!("Layout sent to {clients} client(s)."))
            }
        }

        "canvas_send_event" => {
            let event_type: String = get(&args, "event_type").ok_or("missing 'event_type'")?;
            let payload = args.get("payload").cloned().unwrap_or(Value::Null);
            let msg = json!({ "type": "event", "event_type": event_type, "payload": payload }).to_string();
            let clients = state.canvas_channel.send(msg).unwrap_or(0);
            if clients == 0 {
                Err("No desktop client connected.".to_string())
            } else {
                Ok(format!("Event '{event_type}' sent to {clients} client(s)."))
            }
        }

        // ── Kanban ────────────────────────────────────────────────────────────

        "kanban_list_projects" => {
            let projects = state.kanban.list_projects(user_id).await.map_err(|e| e.to_string())?;
            if projects.is_empty() {
                return Ok("No projects found.".to_string());
            }
            let lines: Vec<String> = projects.iter().map(|p| {
                let path_str = p.path.as_deref().map(|p| format!(" [path: {p}]")).unwrap_or_default();
                let desc_str = p.description.as_deref().map(|d| format!(" — {d}")).unwrap_or_default();
                format!("- [{}] {}{}{}", p.id, p.name, desc_str, path_str)
            }).collect();
            Ok(format!("{} project(s):\n{}", projects.len(), lines.join("\n")))
        }

        "kanban_create_project" => {
            let name: String = get(&args, "name").ok_or("missing 'name'")?;
            let input = elodyne_memory::NewKanbanProject {
                user_id:     user_id.to_string(),
                name:        name.clone(),
                color:       get(&args, "color"),
                description: get(&args, "description"),
                path:        get(&args, "path"),
            };
            let project = state.kanban.create_project(input).await.map_err(|e| e.to_string())?;
            Ok(format!("Created project '{}' (id: {})", project.name, project.id))
        }

        "kanban_update_project" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let path_val: Option<Option<String>> = if args.get("path").is_some() {
                Some(get(&args, "path"))
            } else {
                None
            };
            let patch = elodyne_memory::PatchKanbanProject {
                name:        get(&args, "name"),
                color:       get(&args, "color"),
                description: get(&args, "description"),
                path:        path_val,
            };
            state.kanban.update_project(&id, patch).await.map_err(|e| e.to_string())?;
            Ok(format!("Updated project '{id}'"))
        }

        "kanban_delete_project" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            state.kanban.delete_project(&id).await.map_err(|e| e.to_string())?;
            Ok(format!("Deleted project '{id}'"))
        }

        "kanban_list_tasks" => {
            let limit = get::<u32>(&args, "limit").unwrap_or(50) as usize;
            let tasks = state.kanban.list_tasks_filtered(
                user_id,
                get::<String>(&args, "project_id").as_deref(),
                get::<String>(&args, "status").as_deref(),
                get::<String>(&args, "priority").as_deref(),
                Some(limit),
            ).await.map_err(|e| e.to_string())?;

            if tasks.is_empty() {
                return Ok("No tasks found.".to_string());
            }
            let lines: Vec<String> = tasks.iter().map(|t| {
                let prio  = t.priority.as_deref().map(|p| format!(" [{p}]")).unwrap_or_default();
                let due   = t.due_date.as_deref().map(|d| format!(" due:{d}")).unwrap_or_default();
                let proj  = t.project_id.as_deref().map(|p| format!(" proj:{p}")).unwrap_or_default();
                format!("- [{}] ({}) {}{}{}{}", t.id, t.status, t.title, prio, due, proj)
            }).collect();
            Ok(format!("{} task(s):\n{}", tasks.len(), lines.join("\n")))
        }

        "kanban_get_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let task = state.kanban.get_task(&id, user_id).await.map_err(|e| e.to_string())?;
            let prio    = task.priority.as_deref().unwrap_or("none");
            let desc    = task.description.as_deref()
                .map(|d| format!("\n  Description: {d}"))
                .unwrap_or_default();
            let due     = task.due_date.as_deref()
                .map(|d| format!("\n  Due: {d}"))
                .unwrap_or_default();
            let proj    = task.project_id.as_deref()
                .map(|p| format!("\n  Project: {p}"))
                .unwrap_or_default();
            let creator = if task.created_by == "agent" {
                let name = task.created_by_name.as_deref().unwrap_or("agent");
                let ctx  = task.agent_context.as_deref()
                    .map(|c| format!(" — {c}"))
                    .unwrap_or_default();
                format!("\n  Created by: {name}{ctx}")
            } else {
                "\n  Created by: user".to_string()
            };
            Ok(format!(
                "Task: '{}'\n  id: {}\n  status: {}\n  priority: {}{}{}{}{}",
                task.title, task.id, task.status, prio, desc, due, proj, creator
            ))
        }

        "kanban_create_task" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let input = elodyne_memory::NewKanbanTask {
                user_id:         user_id.to_string(),
                project_id:      get(&args, "project_id"),
                title:           title.clone(),
                description:     get(&args, "description"),
                priority:        get(&args, "priority"),
                status:          get(&args, "status"),
                due_date:        get(&args, "due_date"),
                created_by:      Some("agent".to_string()),
                created_by_name: get(&args, "created_by_name"),
                agent_context:   get(&args, "agent_context"),
            };
            let task = state.kanban.create_task(input).await.map_err(|e| e.to_string())?;
            Ok(format!("Created task '{}' (id: {}, status: {})", task.title, task.id, task.status))
        }

        "kanban_update_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let patch = elodyne_memory::PatchKanbanTask {
                title:       get(&args, "title"),
                description: if args.get("description").is_some() { Some(get(&args, "description")) } else { None },
                priority:    if args.get("priority").is_some()    { Some(get(&args, "priority"))    } else { None },
                status:      get(&args, "status"),
                due_date:    if args.get("due_date").is_some()    { Some(get(&args, "due_date"))    } else { None },
                project_id:  if args.get("project_id").is_some()  { Some(get(&args, "project_id")) } else { None },
            };
            let task = state.kanban.update_task(&id, patch).await.map_err(|e| e.to_string())?;
            Ok(format!("Updated task '{}' (id: {})", task.title, task.id))
        }

        "kanban_move_task" => {
            let id: String     = get(&args, "id").ok_or("missing 'id'")?;
            let status: String = get(&args, "status").ok_or("missing 'status'")?;
            let valid = ["todo", "doing", "done"];
            if !valid.contains(&status.as_str()) {
                return Err("status must be 'todo', 'doing', or 'done'".to_string());
            }
            let task = state.kanban.move_task(&id, &status).await.map_err(|e| e.to_string())?;
            Ok(format!("Moved task '{}' to '{}'", task.title, task.status))
        }

        "kanban_delete_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            state.kanban.delete_task(&id).await.map_err(|e| e.to_string())?;
            Ok(format!("Deleted task '{id}'"))
        }

        "kanban_next_task" => {
            let project_id: Option<String> = get(&args, "project_id");
            let path:        Option<String> = get(&args, "path");

            let resolved_project_id = if let Some(pid) = project_id {
                pid
            } else if let Some(ref cwd) = path {
                let projects = state.kanban.list_projects(user_id).await.map_err(|e| e.to_string())?;
                // Longest-prefix match against project.path
                let normalized_cwd = cwd.replace('\\', "/");
                let best = projects.iter()
                    .filter_map(|p| {
                        let proj_path = p.path.as_deref()?.replace('\\', "/");
                        let norm_cwd  = normalized_cwd.as_str();
                        if norm_cwd.starts_with(proj_path.as_str()) {
                            Some((proj_path.len(), p.id.clone(), p.name.clone()))
                        } else {
                            None
                        }
                    })
                    .max_by_key(|(len, _, _)| *len);

                match best {
                    Some((_, id, _)) => id,
                    None => {
                        let with_paths: Vec<String> = projects.iter()
                            .filter_map(|p| p.path.as_ref().map(|pp| format!("  - {} → {}", p.name, pp)))
                            .collect();
                        if with_paths.is_empty() {
                            return Err(format!(
                                "No project has a path binding. \
                                 Use kanban_update_project to set the 'path' field for a project, \
                                 then call kanban_next_task again with the working directory."
                            ));
                        }
                        return Err(format!(
                            "No project matches path '{cwd}'.\nProjects with path bindings:\n{}",
                            with_paths.join("\n")
                        ));
                    }
                }
            } else {
                // No filter — first todo task across all projects
                let tasks = state.kanban.list_tasks_filtered(
                    user_id, None, Some("todo"), None, Some(1),
                ).await.map_err(|e| e.to_string())?;

                return match tasks.into_iter().next() {
                    None => Ok("No pending tasks found across all projects.".to_string()),
                    Some(t) => {
                        let prio = t.priority.as_deref().unwrap_or("none");
                        let desc = t.description.as_deref()
                            .map(|d| format!("\n  Description: {d}"))
                            .unwrap_or_default();
                        let due  = t.due_date.as_deref()
                            .map(|d| format!("\n  Due: {d}"))
                            .unwrap_or_default();
                        let proj = t.project_id.as_deref()
                            .map(|p| format!("\n  Project: {p}"))
                            .unwrap_or_default();
                        Ok(format!(
                            "Next task: '{}'\n  id: {}\n  priority: {}{}{}{}\n\nMark as 'doing' when you start: kanban_move_task(id, 'doing')",
                            t.title, t.id, prio, desc, due, proj
                        ))
                    }
                };
            };

            let tasks = state.kanban.list_tasks_filtered(
                user_id,
                Some(&resolved_project_id),
                Some("todo"),
                None,
                Some(1),
            ).await.map_err(|e| e.to_string())?;

            match tasks.into_iter().next() {
                None => Ok(format!("No pending tasks in project '{resolved_project_id}'.")),
                Some(t) => {
                    let prio = t.priority.as_deref().unwrap_or("none");
                    let desc = t.description.as_deref()
                        .map(|d| format!("\n  Description: {d}"))
                        .unwrap_or_default();
                    let due  = t.due_date.as_deref()
                        .map(|d| format!("\n  Due: {d}"))
                        .unwrap_or_default();
                    Ok(format!(
                        "Next task: '{}'\n  id: {}\n  priority: {}{}{}\n\nMark as 'doing' when you start: kanban_move_task(id, 'doing')",
                        t.title, t.id, prio, desc, due
                    ))
                }
            }
        }

        _ => Err(format!("unknown tool: {name}")),
    }
}
