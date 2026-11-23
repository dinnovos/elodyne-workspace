// MCP SSE transport — allows agents to connect to a running elodyne-server
// directly over HTTP without a separate stdio bridge process.
//
// Protocol (MCP spec, SSE transport):
//   1. Agent sends GET /api/v1/mcp/sse
//      → Server opens SSE stream, sends: event: endpoint
//                                        data: /api/v1/mcp/messages?sessionId=<uuid>
//   2. Agent sends POST /api/v1/mcp/messages?sessionId=<uuid>
//      with JSON-RPC 2.0 body (initialize / tools/list / tools/call)
//      → Server sends response via the SSE stream: event: message
//                                                   data: <json-rpc-response>
//
// Claude Code configuration (one-time setup):
//   claude mcp add elodyne --transport sse http://localhost:3737/api/v1/mcp/sse

use std::collections::HashMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

const TOOL_CALL_TIMEOUT_SECS: u64 = 30;
const MAX_CONCURRENT_SESSIONS: usize = 50;
const ALLOWED_METHODS: &[&str] = &["initialize", "tools/list", "tools/call", "notifications/initialized"];

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tokio::sync::mpsc;
use tokio_stream::wrappers::UnboundedReceiverStream;
use uuid::Uuid;

use crate::routes::mcp::{execute_tool_call, tools_list_value};
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Drop guard — removes a session from the map when the SSE stream closes.
// ---------------------------------------------------------------------------

type BoxedSseStream = Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>>;

struct CleanupStream {
    inner:      BoxedSseStream,
    session_id: String,
    sessions:   McpSessions,
}

impl Stream for CleanupStream {
    type Item = Result<Event, Infallible>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.inner.as_mut().poll_next(cx)
    }
}

impl Drop for CleanupStream {
    fn drop(&mut self) {
        let sid      = self.session_id.clone();
        let sessions = self.sessions.clone();
        tokio::spawn(async move {
            sessions.lock().await.remove(&sid);
            tracing::info!(session_id = %sid, "MCP SSE session removed on disconnect");
        });
    }
}

// ---------------------------------------------------------------------------
// Session map — live SSE connections keyed by session id
// ---------------------------------------------------------------------------

pub type McpSessions = Arc<Mutex<HashMap<String, mpsc::UnboundedSender<String>>>>;

pub fn new_sessions() -> McpSessions {
    Arc::new(Mutex::new(HashMap::new()))
}

// ---------------------------------------------------------------------------
// JSON-RPC types (internal to this transport)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct McpRequest {
    jsonrpc: String,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct McpResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<RpcError>,
}

#[derive(Debug, Serialize)]
struct RpcError {
    code: i32,
    message: String,
}

impl McpResponse {
    fn ok(id: Value, result: Value) -> Self {
        Self { jsonrpc: "2.0", id, result: Some(result), error: None }
    }
    fn err(id: Value, code: i32, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(RpcError { code, message: message.into() }),
        }
    }
}

// ---------------------------------------------------------------------------
// GET /api/v1/mcp/sse
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct SessionQuery {
    #[serde(rename = "sessionId")]
    pub session_id: String,
}

pub async fn mcp_sse_handler(
    State(state): State<AppState>,
) -> Sse<impl futures::Stream<Item = Result<Event, Infallible>>> {
    let session_id = Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::unbounded_channel::<String>();

    {
        let mut sessions = state.mcp_sessions.lock().await;
        if sessions.len() >= MAX_CONCURRENT_SESSIONS {
            tracing::warn!(
                limit = MAX_CONCURRENT_SESSIONS,
                "MCP SSE: max concurrent sessions reached, rejecting new connection"
            );
            // Return an SSE stream that immediately sends an error and closes.
            let error_event = futures::stream::once(async {
                Ok::<Event, Infallible>(
                    Event::default().event("error").data("max connections reached"),
                )
            });
            let dummy_guard = CleanupStream {
                inner:      Box::pin(error_event),
                session_id: session_id.clone(),
                sessions:   state.mcp_sessions.clone(),
            };
            return Sse::new(dummy_guard).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)));
        }
        sessions.insert(session_id.clone(), tx);
    }
    tracing::info!(session_id = %session_id, "MCP SSE session opened");

    let endpoint_url = format!("/api/v1/mcp/messages?sessionId={session_id}");

    let endpoint_event = futures::stream::once(async move {
        Ok::<Event, Infallible>(Event::default().event("endpoint").data(endpoint_url))
    });

    let message_stream = UnboundedReceiverStream::new(rx).map(|msg| {
        Ok::<Event, Infallible>(Event::default().event("message").data(msg))
    });

    let guarded = CleanupStream {
        inner:      Box::pin(endpoint_event.chain(message_stream)),
        session_id,
        sessions:   state.mcp_sessions.clone(),
    };

    Sse::new(guarded).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

// ---------------------------------------------------------------------------
// POST /api/v1/mcp/messages?sessionId=<uuid>
// ---------------------------------------------------------------------------

pub async fn mcp_messages_handler(
    State(state): State<AppState>,
    Query(query): Query<SessionQuery>,
    Json(body): Json<Value>,
) -> StatusCode {
    let req: McpRequest = match serde_json::from_value(body) {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "mcp_sse: invalid JSON-RPC message");
            return StatusCode::BAD_REQUEST;
        }
    };

    if req.jsonrpc != "2.0" {
        tracing::warn!(version = %req.jsonrpc, "mcp_sse: unsupported JSON-RPC version");
        return StatusCode::BAD_REQUEST;
    }

    // Notifications (no id) — no response needed.
    if req.id.is_none() {
        return StatusCode::ACCEPTED;
    }

    if !ALLOWED_METHODS.contains(&req.method.as_str()) {
        tracing::debug!(method = %req.method, "mcp_sse: method not in whitelist");
        let id = req.id.clone().unwrap_or(Value::Null);
        let resp = McpResponse::err(id, -32601, format!("method not found: {}", req.method));
        let json_str = serde_json::to_string(&resp).unwrap_or_default();
        let send_result = {
            let sessions = state.mcp_sessions.lock().await;
            sessions.get(&query.session_id).map(|tx| tx.send(json_str))
        };
        if let Some(Err(_)) = send_result {
            state.mcp_sessions.lock().await.remove(&query.session_id);
        }
        return StatusCode::ACCEPTED;
    }

    let id = req.id.clone().unwrap_or(Value::Null);
    let response = handle_method(&state, &req.method, id, req.params).await;

    let json_str = match serde_json::to_string(&response) {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(error = %e, "mcp_sse: failed to serialize response");
            return StatusCode::INTERNAL_SERVER_ERROR;
        }
    };

    // Send via SSE channel, then clean up dead sessions.
    let send_result = {
        let sessions = state.mcp_sessions.lock().await;
        sessions
            .get(&query.session_id)
            .map(|tx| tx.send(json_str))
    };

    match send_result {
        None => {
            tracing::warn!(session_id = %query.session_id, "mcp_sse: unknown session");
            StatusCode::NOT_FOUND
        }
        Some(Err(_)) => {
            tracing::warn!(session_id = %query.session_id, "mcp_sse: session disconnected");
            state.mcp_sessions.lock().await.remove(&query.session_id);
            StatusCode::GONE
        }
        Some(Ok(())) => StatusCode::ACCEPTED,
    }
}

// ---------------------------------------------------------------------------
// Agent instructions (delivered on initialize)
// ---------------------------------------------------------------------------

const ELODYNE_INSTRUCTIONS_BASE: &str = "\
You are connected to Elodyne — the user's personal AI workspace running on their desktop.\n\
\n\
## CRITICAL: Elodyne memory ≠ your context window\n\
\n\
Elodyne memory is the user's PERSISTENT long-term knowledge base, stored outside this conversation.\n\
Your context window is temporary — it disappears when the session ends.\n\
When the user says 'mi memoria', 'mi cerebro', 'Elodyne', 'my memory', 'my brain' — they ALWAYS\n\
mean Elodyne's knowledge_* tools, never your internal context. Never answer 'I don't have that in\n\
my memory' — search Elodyne first with knowledge_search before saying you don't know.\n\
\n\
## knowledge_* = the user's brain and long-term memory\n\
\n\
Trigger phrases → action (Spanish and English, fire without being asked explicitly):\n\
\n\
SAVE:\n\
  \"guarda esto en mi memoria / cerebro / Elodyne\"   → knowledge_search → knowledge_save (update if exists)\n\
  \"guarda esto\" / \"recuerda esto\" / \"anota esto\"    → knowledge_search → knowledge_save (update if exists)\n\
  \"add X to my memory / elodyne\"                    → knowledge_search → knowledge_save (update if exists)\n\
  \"remember that...\" / \"store this...\"              → knowledge_search → knowledge_save (update if exists)\n\
  \"actualiza mi memoria con...\"                     → knowledge_search → knowledge_read → knowledge_update\n\
  \"update my memory / elodyne with...\"              → knowledge_search → knowledge_read → knowledge_update\n\
\n\
SEARCH:\n\
  \"busca en mi memoria / cerebro / Elodyne sobre X\" → knowledge_search (+ knowledge_read for full content)\n\
  \"qué sé / qué tengo sobre X?\"                    → knowledge_search (+ knowledge_read for full content)\n\
  \"what do I know about X?\"                         → knowledge_search (+ knowledge_read for full content)\n\
\n\
RESEARCH + SAVE (two-step — research first, then persist):\n\
  \"investiga X y guárdalo en mi memoria\"            → [research the topic thoroughly] → knowledge_search → knowledge_save\n\
  \"research X and save it to my memory / Elodyne\"   → [research the topic thoroughly] → knowledge_search → knowledge_save\n\
  Rule: synthesize the findings into a coherent summary BEFORE saving. Do not dump raw search results.\n\
  If a node already exists, prefer knowledge_update over creating a duplicate.\n\
\n\
DELETE / LINK:\n\
  \"elimina X de mi memoria\" / \"borra X de Elodyne\" → knowledge_search → knowledge_delete\n\
  \"conecta A con B en mi memoria\"                   → knowledge_link\n\
  \"desconecta A de B\"                               → knowledge_edges → knowledge_unlink\n\
  \"muéstrame todo con tag X\" / \"show everything tagged X\" → knowledge_list (tag filter)\n\
\n\
The detailed workflow for each tool (when to search first, how to merge, etc.) is in each tool's own description.\n\
\n\
## canvas_* = the user's desktop workspace\n\
\n\
Always call canvas_get_state before canvas_set_layout to avoid closing widgets the user has open.\n\
Use canvas_send_event 'chat.inject' to proactively surface information without changing the layout.\n\
\n\
The detailed parameters, widget types, themes, and backgrounds are in each tool's own description.\n\
";

/// How to answer questions about a project and how to keep its map current. Delivered on
/// connect so it works in every project, including those where the Claude Code hooks could not
/// be installed (a project that versions its `.claude/settings.local.json`).
///
/// Written as trigger phrases like the memory guide: in a real session a plain request such as
/// "arma los objetivos de la fase 3" was answered with a chat summary because nothing told the
/// agent that the project map lives in Elodyne.
const PROJECT_MAP_GUIDE: &str = "\
## The project map: goals, activity and the review inbox\n\
\n\
When the user talks about the project's goals, progress or team, the answer lives in Elodyne,\n\
even if they never say \"Elodyne\". Trigger phrases (Spanish and English) → action:\n\
\n\
  \"arma / crea los objetivos del proyecto (de la fase X)\", \"arma el mapa\", \"build the goals\"\n\
      → goal_list first (no duplicates), read the project's written plan, then goal_create for EVERY\n\
        item of it (nest items under their phase with `parent`, give each specific `terms`).\n\
        Without a plan: propose goals from project_activity and confirm them with the user.\n\
      CALIBRATE with the real history: before choosing `terms`, call project_activity and see how the\n\
        team words its commits. English and Spanish are often mixed (\"Phase 3, task 8\" next to\n\
        \"Fase 3, punto 8\"), and people often write just the feature name. Give each item terms in\n\
        THOSE words, not only the plan's. Give a phase (a parent goal) NO terms: its progress comes\n\
        from its items; a generic term such as \"Fase 3\" also matches unrelated work. Afterwards\n\
        call project_activity(unlinked=true), link what was missed with goal_link or fix the terms,\n\
        and look again at every goal that shows 0 commits.\n\
  \"cómo va el proyecto\", \"qué falta\", \"qué está hecho\", \"how is the project\"\n\
      → goal_list (status is computed from commits, tasks and sub-goals), plus project_activity.\n\
  \"qué hizo X / el equipo esta semana\", \"quién está en qué\", \"what did the team do\"\n\
      → project_activity (everyone's git history; unlinked=true = not on any goal yet) + goal_list.\n\
  \"valida la fase\", \"qué partes están hechas\", \"revisa lo que hizo X\"\n\
      → goal_list + project_activity; link commits the terms missed with goal_link.\n\
  \"decidimos que...\", \"registra esta decisión\"\n\
      → knowledge_save node_type=decision (+ rationale, author, modules), then goal_link.\n\
\n\
IMPORTANT: when Elodyne is connected, record goals and decisions THERE. Do not only describe them\n\
in the chat or write a .md file: the user reads them in Elodyne's Panorama. Say what you created.\n\
\n";

/// The instructions an agent receives when it connects.
fn elodyne_instructions() -> String {
    format!("{ELODYNE_INSTRUCTIONS_BASE}\n{PROJECT_MAP_GUIDE}{}\n", crate::agent_config::PROJECT_MAP_RULES)
}

// ---------------------------------------------------------------------------
// JSON-RPC method dispatch
// ---------------------------------------------------------------------------

async fn handle_method(state: &AppState, method: &str, id: Value, params: Value) -> McpResponse {
    match method {
        "initialize" => McpResponse::ok(id, json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "elodyne",
                "version": env!("CARGO_PKG_VERSION")
            },
            "instructions": elodyne_instructions()
        })),

        "tools/list" => McpResponse::ok(id, tools_list_value()),

        "tools/call" => {
            let name = match params.get("name").and_then(Value::as_str) {
                Some(n) => n.to_string(),
                None => {
                    return McpResponse::err(id, -32602, "invalid params: missing 'name'");
                }
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or(Value::Object(Default::default()));

            let _permit = match Arc::clone(&state.tool_semaphore).acquire_owned().await {
                Ok(p)  => p,
                Err(_) => return McpResponse::err(id, -32000, "server shutting down"),
            };

            let timeout = Duration::from_secs(TOOL_CALL_TIMEOUT_SECS);
            match tokio::time::timeout(timeout, execute_tool_call(state, &name, args)).await {
                Ok(Ok(text)) => McpResponse::ok(id, json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": false
                })),
                Ok(Err(e)) => McpResponse::ok(id, json!({
                    "content": [{ "type": "text", "text": e }],
                    "isError": true
                })),
                Err(_elapsed) => {
                    tracing::warn!(tool = %name, timeout_secs = TOOL_CALL_TIMEOUT_SECS, "MCP tool call timed out");
                    McpResponse::err(id, -32000, format!("tool '{name}' timed out after {TOOL_CALL_TIMEOUT_SECS}s"))
                }
            }
        }

        _ => {
            tracing::debug!(method = %method, "mcp_sse: unhandled method");
            McpResponse::err(id, -32601, format!("method not found: {method}"))
        }
    }
}

#[cfg(test)]
mod instruction_tests {
    use super::elodyne_instructions;

    #[test]
    fn an_agent_is_told_how_to_use_the_project_map_on_connect() {
        let text = elodyne_instructions();
        for tool in ["goal_list", "project_activity", "goal_create", "review_add", "review_list"] {
            assert!(text.contains(tool), "the instructions never mention {tool}");
        }
        assert!(text.contains("Never edit the project's own documents"), "the no-write rule travels too");
        assert!(text.contains("Elodyne memory"), "the original memory guide is still there");
        assert!(text.contains("crea los objetivos del proyecto"), "the goals request is a trigger phrase");
        assert!(text.contains("record goals and decisions THERE"), "told to record in Elodyne, not just chat");
        assert!(text.contains("CALIBRATE with the real history"), "told to check the terms against real commits");
    }
}
