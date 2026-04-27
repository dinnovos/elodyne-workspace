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
    /// Widget types: chat, knowledge, tasks, memory, sessions, kanban, settings, voice.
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
                      (4) After saving, call knowledge_link to connect the new node to related ones.",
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
                      Widget types: chat, knowledge, tasks, kanban, memory, sessions, settings, voice. \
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

pub async fn execute_tool_call(
    state: &AppState,
    name: &str,
    args: Value,
) -> Result<String, String> {
    let result = dispatch(name, args, state).await;
    if result.is_ok() && KNOWLEDGE_WRITE_TOOLS.contains(&name) {
        crate::routes::knowledge::broadcast_knowledge_changed(&state.canvas_channel);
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

        _ => Err(format!("unknown tool: {name}")),
    }
}
