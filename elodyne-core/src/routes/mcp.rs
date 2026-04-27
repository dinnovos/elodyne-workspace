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
        description: "Search the USER'S personal knowledge graph (elodyne) by text. \
                      Use when the user asks to recall, find, or look up something \
                      from their own stored notes. Returns nodes ranked by relevance.",
        schema_fn: || schema::<SearchArgs>(),
    },
    ToolDef {
        name: "knowledge_read",
        description: "Read the full content of a node from the USER'S personal knowledge \
                      graph (elodyne) by its id or exact title.",
        schema_fn: || schema::<ReadArgs>(),
    },
    ToolDef {
        name: "knowledge_save",
        description: "Save a note or analysis to the USER'S personal knowledge graph (elodyne). \
                      Use when the user explicitly asks to save, remember, or store something \
                      in their own persistent memory. \
                      IMPORTANT: if node_type is 'daily', you MUST provide at least one id in \
                      'links' — call knowledge_search first to find a relevant node to connect it to. \
                      Daily notes without a link will be rejected.",
        schema_fn: || schema::<SaveArgs>(),
    },
    ToolDef {
        name: "knowledge_update",
        description: "Update the title, content, tags, or status of an existing node in the \
                      USER'S personal knowledge graph (elodyne).",
        schema_fn: || schema::<UpdateArgs>(),
    },
    ToolDef {
        name: "knowledge_link",
        description: "Create a typed directed link between two nodes in the USER'S personal \
                      knowledge graph (elodyne).",
        schema_fn: || schema::<LinkArgs>(),
    },
    ToolDef {
        name: "knowledge_delete",
        description: "Soft-delete (archive) a node from the USER'S personal knowledge graph \
                      (elodyne). The node is kept but hidden from search.",
        schema_fn: || schema::<DeleteArgs>(),
    },
    ToolDef {
        name: "knowledge_list",
        description: "List nodes in the USER'S personal knowledge graph (elodyne) with optional \
                      filters. Use to browse or discover nodes.",
        schema_fn: || schema::<ListArgs>(),
    },
    ToolDef {
        name: "knowledge_edges",
        description: "Get all outgoing and incoming links of a node in the USER'S knowledge graph.",
        schema_fn: || schema::<EdgesArgs>(),
    },
    ToolDef {
        name: "knowledge_unlink",
        description: "Delete a specific link between two nodes by its link id. \
                      Use knowledge_edges to find the link id first.",
        schema_fn: || schema::<UnlinkArgs>(),
    },
    ToolDef {
        name: "canvas_get_state",
        description: "Get the current canvas state from the desktop app: all open widgets with \
                      their positions, sizes, and window states, plus the active theme and background. \
                      Returns 'no_client_connected' if the desktop is not open.",
        schema_fn: || schema::<CanvasGetStateArgs>(),
    },
    ToolDef {
        name: "canvas_set_layout",
        description: "Set the desired canvas layout declaratively. The desktop app applies the diff \
                      automatically. If 'widgets' is provided it is treated as the complete desired \
                      state — widgets not in the list will be closed. Omit 'widgets' to only change \
                      theme or background. Omit any field to leave it unchanged.",
        schema_fn: || schema::<CanvasSetLayoutArgs>(),
    },
    ToolDef {
        name: "canvas_send_event",
        description: "Send a real-time event to the canvas. Use event_type 'chat.inject' with \
                      payload { message, session_id? } to inject a message into the chat widget. \
                      Use 'data.changed' with payload { resource } to notify widgets of data changes.",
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

pub async fn execute_tool_call(
    state: &AppState,
    name: &str,
    args: Value,
) -> Result<String, String> {
    dispatch(name, args, state).await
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
                true => Ok(format!("Archived node '{id}'")),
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
                true => Ok(format!("Deleted link '{id}'")),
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
