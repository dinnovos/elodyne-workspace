// MCP over Streamable HTTP — the endpoint Claude Code connects to.
//
//   POST /mcp      one JSON-RPC message per request, answered with one JSON object
//   GET, DELETE    405: the server never opens a stream and keeps no session
//
// Two protocol generations share the endpoint, chosen per request:
//   - 2026-07-28 (stateless): every request carries `params._meta` with the protocol version
//     and the client's capabilities, and the `MCP-Protocol-Version`, `Mcp-Method` and
//     `Mcp-Name` headers must agree with the body. `server/discover` describes the server.
//   - 2025-03-26 to 2025-11-25: `initialize` first, then plain requests. No session id is
//     issued, so nothing is kept between requests here either.
// A request is modern when its `_meta` (or its version header) names 2026-07-28.
//
// Claude Code configuration: { "type": "http", "url": "http://localhost:3335/mcp" }

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use crate::local_only::ALLOWED_ORIGINS;
use crate::routes::mcp::{execute_tool_call, is_known_tool, tools_list_value};
use crate::state::AppState;

/// The stateless protocol revision.
pub const MODERN_VERSION: &str = "2026-07-28";
/// Revisions served through the `initialize` handshake, newest first.
pub const LEGACY_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

const TOOL_CALL_TIMEOUT_SECS: u64 = 30;
/// How long a client may cache the tool list and the discovery result. They only change
/// when Elodyne itself is updated.
const LIST_TTL_MS: u64 = 300_000;

const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_CLIENT_INFO: &str = "io.modelcontextprotocol/clientInfo";
const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;

/// Methods whose target (tool name or URI) must also travel in the `Mcp-Name` header.
const NAMED_METHODS: [&str; 3] = ["tools/call", "resources/read", "prompts/get"];

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------

/// An HTTP status plus the JSON-RPC message to send, if any (an accepted notification has none).
#[derive(Debug)]
struct Reply {
    status: StatusCode,
    body:   Option<Value>,
}

impl Reply {
    fn accepted() -> Self {
        Self { status: StatusCode::ACCEPTED, body: None }
    }

    fn ok(id: Value, result: Value) -> Self {
        Self { status: StatusCode::OK, body: Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })) }
    }

    fn error(status: StatusCode, id: Value, code: i64, message: impl Into<String>, data: Option<Value>) -> Self {
        let mut error = json!({ "code": code, "message": message.into() });
        if let Some(data) = data {
            error["data"] = data;
        }
        Self { status, body: Some(json!({ "jsonrpc": "2.0", "id": id, "error": error })) }
    }
}

impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        match self.body {
            Some(body) => (self.status, [(header::CONTENT_TYPE, "application/json")], body.to_string()).into_response(),
            None => self.status.into_response(),
        }
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/// POST /mcp
pub async fn post(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    if let Some(reply) = reject_origin(&headers) {
        return reply.into_response();
    }
    let message: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            return Reply::error(StatusCode::BAD_REQUEST, Value::Null, PARSE_ERROR, format!("invalid JSON: {e}"), None)
                .into_response();
        }
    };
    match classify(&headers, &message) {
        Ok(Incoming::Accepted) => Reply::accepted().into_response(),
        Ok(Incoming::Call(request)) => dispatch(&state, request).await.into_response(),
        Err(reply) => reply.into_response(),
    }
}

/// GET and DELETE /mcp — this server keeps no stream and no session.
pub async fn not_allowed() -> Response {
    (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST")]).into_response()
}

/// A browser page may only reach the endpoint from the app itself (DNS-rebinding defence;
/// the `Host` check runs in `local_only`). Agents send no `Origin` at all.
fn reject_origin(headers: &HeaderMap) -> Option<Reply> {
    let origin = headers.get(header::ORIGIN)?;
    let allowed = origin.to_str().is_ok_and(|o| ALLOWED_ORIGINS.contains(&o));
    (!allowed).then(|| Reply::error(StatusCode::FORBIDDEN, Value::Null, INVALID_REQUEST, "origin not allowed", None))
}

// ---------------------------------------------------------------------------
// Classifying a message
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Era {
    Modern,
    Legacy,
}

#[derive(Debug)]
struct Request {
    id:     Value,
    method: String,
    params: Value,
    era:    Era,
}

#[derive(Debug)]
enum Incoming {
    /// A notification, or a response to a request this server never sends: nothing to answer.
    Accepted,
    Call(Request),
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

fn classify(headers: &HeaderMap, message: &Value) -> Result<Incoming, Reply> {
    let bad = |id: Value, code: i64, msg: &str| Reply::error(StatusCode::BAD_REQUEST, id, code, msg, None);

    let Some(obj) = message.as_object() else {
        return Err(bad(Value::Null, INVALID_REQUEST, "send one JSON-RPC message per request (batches are not supported)"));
    };
    let id = obj.get("id").cloned();
    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err(bad(id.unwrap_or(Value::Null), INVALID_REQUEST, "jsonrpc must be \"2.0\""));
    }
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return match id {
            Some(_) => Ok(Incoming::Accepted),
            None => Err(bad(Value::Null, INVALID_REQUEST, "a request needs a method")),
        };
    };
    let Some(id) = id else { return Ok(Incoming::Accepted) };
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    let header_version = header_str(headers, "mcp-protocol-version");
    let meta_version = params.get("_meta").and_then(|m| m.get(META_VERSION));
    let era = if meta_version.is_some() || header_version == Some(MODERN_VERSION) { Era::Modern } else { Era::Legacy };

    match era {
        Era::Modern => validate_modern(headers, method, &params, &id)?,
        Era::Legacy => {
            if method != "initialize" {
                if let Some(v) = header_version.filter(|v| !LEGACY_VERSIONS.contains(v)) {
                    return Err(bad(id, INVALID_REQUEST, &format!("unsupported MCP-Protocol-Version '{v}'")));
                }
            }
        }
    }
    Ok(Incoming::Call(Request { id, method: method.to_string(), params, era }))
}

/// The 2026-07-28 rules: `_meta` names the version and the client's capabilities, and the
/// routing headers repeat what the body says.
fn validate_modern(headers: &HeaderMap, method: &str, params: &Value, id: &Value) -> Result<(), Reply> {
    let bad = |code: i64, msg: String, data: Option<Value>| Reply::error(StatusCode::BAD_REQUEST, id.clone(), code, msg, data);

    let meta = params.get("_meta").and_then(Value::as_object);
    let Some(version) = meta.and_then(|m| m.get(META_VERSION)).and_then(Value::as_str) else {
        return Err(bad(INVALID_PARAMS, format!("params._meta must name the protocol version ({META_VERSION})"), None));
    };
    if version != MODERN_VERSION {
        let mut supported = vec![MODERN_VERSION];
        supported.extend(LEGACY_VERSIONS);
        return Err(bad(UNSUPPORTED_VERSION, "Unsupported protocol version".to_string(),
            Some(json!({ "supported": supported, "requested": version }))));
    }
    if !meta.and_then(|m| m.get(META_CAPABILITIES)).is_some_and(Value::is_object) {
        return Err(bad(INVALID_PARAMS, format!("params._meta must carry the client capabilities ({META_CAPABILITIES})"), None));
    }

    let expect = |name: &str, want: &str| -> Result<(), Reply> {
        match header_str(headers, name) {
            Some(got) if got == want => Ok(()),
            Some(got) => Err(bad(HEADER_MISMATCH, format!("header {name} is '{got}' but the body says '{want}'"), None)),
            None => Err(bad(HEADER_MISMATCH, format!("header {name} is required"), None)),
        }
    };
    expect("mcp-protocol-version", version)?;
    expect("mcp-method", method)?;
    if NAMED_METHODS.contains(&method) {
        let target = params.get("name").or_else(|| params.get("uri")).and_then(Value::as_str).unwrap_or("");
        expect("mcp-name", target)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Answering a request
// ---------------------------------------------------------------------------

async fn dispatch(state: &AppState, request: Request) -> Reply {
    let Request { id, method, params, era } = request;
    match (era, method.as_str()) {
        (Era::Legacy, "initialize") => {
            log_client(era, &params);
            Reply::ok(id, initialize_result(&params))
        }
        (Era::Legacy, "ping") => Reply::ok(id, json!({})),
        (Era::Modern, "server/discover") => {
            log_client(era, &params);
            Reply::ok(id, complete(discover_result()))
        }
        (_, "tools/list") => Reply::ok(id, tools_list(era)),
        (_, "tools/call") => tools_call(state, id, &params, era).await,
        _ => {
            tracing::debug!(%method, ?era, "mcp: unknown method");
            let status = if era == Era::Modern { StatusCode::NOT_FOUND } else { StatusCode::OK };
            Reply::error(status, id, METHOD_NOT_FOUND, format!("method not found: {method}"), None)
        }
    }
}

/// Which client connected and through which protocol generation.
fn log_client(era: Era, params: &Value) {
    let info = match era {
        Era::Modern => params.get("_meta").and_then(|m| m.get(META_CLIENT_INFO)),
        Era::Legacy => params.get("clientInfo"),
    };
    let name = info.and_then(|i| i.get("name")).and_then(Value::as_str).unwrap_or("unknown");
    let version = info.and_then(|i| i.get("version")).and_then(Value::as_str).unwrap_or("?");
    let protocol = match era {
        Era::Modern => MODERN_VERSION,
        Era::Legacy => params.get("protocolVersion").and_then(Value::as_str).unwrap_or("?"),
    };
    tracing::info!(client = %name, client_version = %version, protocol = %protocol, "MCP client connected");
}

fn server_info() -> Value {
    json!({ "name": "elodyne", "version": env!("CARGO_PKG_VERSION") })
}

/// Marks a 2026-07-28 result as final and says which server produced it.
fn complete(mut result: Value) -> Value {
    if let Some(obj) = result.as_object_mut() {
        obj.insert("resultType".into(), json!("complete"));
        obj.insert("_meta".into(), json!({ META_SERVER_INFO: server_info() }));
    }
    result
}

fn initialize_result(params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
    let version = LEGACY_VERSIONS.iter().find(|v| **v == requested).copied().unwrap_or(LEGACY_VERSIONS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": server_info(),
        "instructions": elodyne_instructions(),
    })
}

fn discover_result() -> Value {
    let mut versions = vec![MODERN_VERSION];
    versions.extend(LEGACY_VERSIONS);
    json!({
        "supportedVersions": versions,
        "capabilities": { "tools": {} },
        "instructions": elodyne_instructions(),
        "ttlMs": LIST_TTL_MS,
        "cacheScope": "public",
    })
}

fn tools_list(era: Era) -> Value {
    let mut result = tools_list_value();
    if era == Era::Modern {
        result["ttlMs"] = json!(LIST_TTL_MS);
        result["cacheScope"] = json!("public");
        result = complete(result);
    }
    result
}

async fn tools_call(state: &AppState, id: Value, params: &Value, era: Era) -> Reply {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return Reply::error(StatusCode::OK, id, INVALID_PARAMS, "tools/call needs params.name", None);
    };
    if !is_known_tool(name) {
        return Reply::error(StatusCode::OK, id, INVALID_PARAMS, format!("Unknown tool: {name}"), None);
    }
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    let Ok(_permit) = Arc::clone(&state.tool_semaphore).acquire_owned().await else {
        return Reply::error(StatusCode::SERVICE_UNAVAILABLE, id, -32000, "server shutting down", None);
    };
    let timeout = Duration::from_secs(TOOL_CALL_TIMEOUT_SECS);
    let (text, is_error) = match tokio::time::timeout(timeout, execute_tool_call(state, name, args)).await {
        Ok(Ok(text)) => (text, false),
        Ok(Err(e)) => (e, true),
        Err(_) => {
            tracing::warn!(tool = %name, timeout_secs = TOOL_CALL_TIMEOUT_SECS, "MCP tool call timed out");
            (format!("{name} did not finish within {TOOL_CALL_TIMEOUT_SECS}s; try a narrower request"), true)
        }
    };
    let result = json!({ "content": [{ "type": "text", "text": text }], "isError": is_error });
    Reply::ok(id, if era == Era::Modern { complete(result) } else { result })
}

// ---------------------------------------------------------------------------
// Agent instructions (delivered by initialize and server/discover)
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
  node_type is required: decision (something decided), task (work to do), person, or idea for\n\
  anything else worth keeping, including research findings.\n\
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
/// Written as trigger phrases like the memory guide: a plain request such as "registra esta
/// decisión" was answered with a chat summary because nothing told the agent that the project
/// map lives in Elodyne.
const PROJECT_MAP_GUIDE: &str = "\
## The project map: decisions, activity and the review inbox\n\
\n\
When the user talks about what was decided, who did what or what changed, the answer lives in\n\
Elodyne, even if they never say \"Elodyne\". Trigger phrases (Spanish and English) → action:\n\
\n\
  \"decidimos que...\", \"registra esta decisión\", \"we decided...\"\n\
      → knowledge_search first (no duplicates), then knowledge_save node_type=decision\n\
        (+ rationale, author, modules).\n\
  \"qué hizo X / el equipo esta semana\", \"quién está en qué\", \"what did the team do\"\n\
      → project_activity (everyone's git history).\n\
  \"qué cambió desde...\", \"qué falta por revisar\"\n\
      → project_activity plus review_list.\n\
  Not sure where something belongs → review_add, never guess it into the map.\n\
\n\
IMPORTANT: when Elodyne is connected, record decisions THERE. Do not only describe them in the\n\
chat or write a .md file. Say what you saved.\n\
\n";

/// The instructions an agent receives when it connects.
fn elodyne_instructions() -> String {
    format!("{ELODYNE_INSTRUCTIONS_BASE}\n{PROJECT_MAP_GUIDE}{}\n", crate::agent_config::PROJECT_MAP_RULES)
}

#[cfg(test)]
mod instruction_tests {
    use super::elodyne_instructions;

    #[test]
    fn an_agent_is_told_how_to_use_the_project_map_on_connect() {
        let text = elodyne_instructions();
        for tool in ["knowledge_save", "project_activity", "review_add", "review_list"] {
            assert!(text.contains(tool), "the instructions never mention {tool}");
        }
        assert!(text.contains("Never edit the project's own documents"), "the no-write rule travels too");
        assert!(text.contains("Elodyne memory"), "the original memory guide is still there");
        assert!(text.contains("registra esta decisión"), "recording a decision is a trigger phrase");
        assert!(text.contains("record decisions THERE"), "told to record in Elodyne, not just chat");
        assert!(!text.contains("goal_"), "no tool that no longer exists is mentioned");
        assert!(!text.contains("kanban_"), "no tool that no longer exists is mentioned");
    }
}

#[cfg(test)]
mod protocol_tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (k, v) in pairs {
            map.insert(*k, HeaderValue::from_str(v).unwrap());
        }
        map
    }

    fn modern(method: &str, mut params: Value) -> Value {
        params["_meta"] = json!({
            META_VERSION: MODERN_VERSION,
            META_CAPABILITIES: {},
            META_CLIENT_INFO: { "name": "test", "version": "1" },
        });
        json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })
    }

    fn modern_headers(method: &'static str, name: Option<&'static str>) -> HeaderMap {
        let mut pairs = vec![("mcp-protocol-version", MODERN_VERSION), ("mcp-method", method)];
        if let Some(n) = name {
            pairs.push(("mcp-name", n));
        }
        headers(&pairs)
    }

    fn error_of(result: Result<Incoming, Reply>) -> (StatusCode, i64) {
        let reply = result.expect_err("should be rejected");
        let code = reply.body.as_ref().unwrap()["error"]["code"].as_i64().unwrap();
        (reply.status, code)
    }

    #[test]
    fn a_legacy_client_initializes_and_gets_a_version_it_knows() {
        let msg = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize",
            "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "c", "version": "1" } } });
        let Ok(Incoming::Call(req)) = classify(&HeaderMap::new(), &msg) else { panic!("not a call") };
        assert_eq!(req.era, Era::Legacy);
        let result = initialize_result(&req.params);
        assert_eq!(result["protocolVersion"], "2025-06-18");
        assert!(result["instructions"].as_str().unwrap().contains("Elodyne"));

        let unknown = initialize_result(&json!({ "protocolVersion": "2024-11-05" }));
        assert_eq!(unknown["protocolVersion"], LEGACY_VERSIONS[0], "an unknown version gets the newest legacy one");
    }

    #[test]
    fn a_legacy_request_with_an_unknown_version_header_is_refused() {
        let msg = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        let ok = classify(&headers(&[("mcp-protocol-version", "2025-11-25")]), &msg);
        assert!(matches!(ok, Ok(Incoming::Call(Request { era: Era::Legacy, .. }))));
        let (status, _) = error_of(classify(&headers(&[("mcp-protocol-version", "1999-01-01")]), &msg));
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[test]
    fn a_modern_request_with_matching_headers_is_accepted() {
        let msg = modern("tools/call", json!({ "name": "project_list", "arguments": {} }));
        let result = classify(&modern_headers("tools/call", Some("project_list")), &msg);
        assert!(matches!(result, Ok(Incoming::Call(Request { era: Era::Modern, .. }))));
    }

    #[test]
    fn modern_headers_must_agree_with_the_body() {
        let msg = modern("tools/call", json!({ "name": "project_list" }));
        for hdrs in [
            modern_headers("tools/list", Some("project_list")),   // wrong method
            modern_headers("tools/call", Some("review_list")),    // wrong tool
            modern_headers("tools/call", None),                   // name missing
            headers(&[("mcp-method", "tools/call"), ("mcp-name", "project_list")]), // version missing
        ] {
            assert_eq!(error_of(classify(&hdrs, &msg)), (StatusCode::BAD_REQUEST, HEADER_MISMATCH));
        }
    }

    #[test]
    fn a_modern_request_needs_a_supported_version_and_capabilities() {
        let mut msg = modern("tools/list", json!({}));
        msg["params"]["_meta"][META_VERSION] = json!("2099-01-01");
        let reply = classify(&modern_headers("tools/list", None), &msg).expect_err("unsupported");
        let body = reply.body.unwrap();
        assert_eq!(body["error"]["code"], UNSUPPORTED_VERSION);
        assert_eq!(body["error"]["data"]["supported"][0], MODERN_VERSION);

        let mut msg = modern("tools/list", json!({}));
        msg["params"]["_meta"].as_object_mut().unwrap().remove(META_CAPABILITIES);
        assert_eq!(error_of(classify(&modern_headers("tools/list", None), &msg)), (StatusCode::BAD_REQUEST, INVALID_PARAMS));

        let no_meta = json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {} });
        assert_eq!(error_of(classify(&modern_headers("tools/list", None), &no_meta)), (StatusCode::BAD_REQUEST, INVALID_PARAMS));
    }

    #[test]
    fn notifications_and_responses_are_accepted_and_batches_refused() {
        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert!(matches!(classify(&HeaderMap::new(), &note), Ok(Incoming::Accepted)));
        let response = json!({ "jsonrpc": "2.0", "id": 9, "result": {} });
        assert!(matches!(classify(&HeaderMap::new(), &response), Ok(Incoming::Accepted)));
        let batch = json!([note]);
        assert_eq!(error_of(classify(&HeaderMap::new(), &batch)), (StatusCode::BAD_REQUEST, INVALID_REQUEST));
    }

    #[test]
    fn only_the_app_may_call_from_a_browser() {
        assert!(reject_origin(&HeaderMap::new()).is_none(), "agents send no Origin");
        assert!(reject_origin(&headers(&[("origin", "http://localhost:5180")])).is_none());
        let reply = reject_origin(&headers(&[("origin", "https://evil.example")])).expect("refused");
        assert_eq!(reply.status, StatusCode::FORBIDDEN);
    }

    #[test]
    fn discovery_describes_the_server_and_its_versions() {
        let result = complete(discover_result());
        assert_eq!(result["resultType"], "complete");
        assert_eq!(result["supportedVersions"][0], MODERN_VERSION);
        assert_eq!(result["capabilities"]["tools"], json!({}));
        assert_eq!(result["_meta"][META_SERVER_INFO]["name"], "elodyne");
        assert!(result["instructions"].as_str().unwrap().contains("Elodyne"));
        let tools = tools_list(Era::Modern);
        assert_eq!(tools["cacheScope"], "public");
        assert!(tools["tools"].as_array().is_some_and(|t| !t.is_empty()));
        assert!(tools_list(Era::Legacy).get("resultType").is_none(), "legacy results stay as they were");
    }
}
