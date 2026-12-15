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

use crate::local_only::allowed_origins;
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

/// The MCP extension through which the server ships its skills.
const SKILLS_EXTENSION: &str = "io.modelcontextprotocol/skills";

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
    let allowed = origin.to_str().is_ok_and(|o| allowed_origins().iter().any(|a| a == o));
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
        (Era::Modern, "skills/list") => Reply::ok(id, complete(cached(json!({
            "skills": crate::skills::SKILLS.iter().map(crate::skills::Skill::entry).collect::<Vec<_>>(),
        })))),
        (Era::Modern, "skills/get") => match skill_param(&params) {
            Some(skill) => Reply::ok(id, complete(cached(json!({ "skill": skill.entry() })))),
            None => no_skill(id, &params),
        },
        (Era::Modern, "resources/list") => Reply::ok(id, complete(cached(json!({
            "resources": crate::skills::SKILLS.iter().map(|s| {
                let fm = s.frontmatter();
                json!({ "uri": s.uri(), "name": s.name, "description": fm.get("description"), "mimeType": "text/markdown" })
            }).collect::<Vec<_>>(),
        })))),
        (Era::Modern, "resources/read") => match skill_param(&params) {
            Some(skill) => Reply::ok(id, complete(cached(json!({
                "contents": [{ "uri": skill.uri(), "mimeType": "text/markdown", "text": skill.source }],
            })))),
            None => no_skill(id, &params),
        },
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

/// The skill a `skills/get` or `resources/read` names (each skill is one file, its SKILL.md).
fn skill_param(params: &Value) -> Option<&'static crate::skills::Skill> {
    params.get("uri").and_then(Value::as_str).and_then(crate::skills::by_uri)
}

fn no_skill(id: Value, params: &Value) -> Reply {
    let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
    Reply::error(StatusCode::OK, id, INVALID_PARAMS, format!("No skill is served at {uri}"), None)
}

/// Adds the cache hints every 2026-07-28 list or read result carries.
fn cached(mut result: Value) -> Value {
    result["ttlMs"] = json!(LIST_TTL_MS);
    result["cacheScope"] = json!("public");
    result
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
        "capabilities": {
            "tools": {},
            "resources": {},
            "extensions": { SKILLS_EXTENSION: {} },
        },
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

/// What Claude reads about Elodyne at the start of every session, next to the tool names
/// only (tool descriptions load on demand). Claude Code cuts server instructions at 4,096
/// characters, so this stays well under: the map, not the manual. Workflows live in skills.
const INSTRUCTIONS: &str = "\
Elodyne is the user's memory of each project: decisions and why they were taken, tasks, \
requirements, errors, ideas, open questions, lessons, people, components (modules, screens, \
classes) and the sources they came from (meetings, emails, documents, conversations), all \
connected to each other and to the project's git commits. It does not replace the project's \
files: it remembers what the files and git do not say.

When to use it, even if the user never says \"Elodyne\":
- Questions about why, who, when or what was agreed (\"¿por qué se cambió X?\", \"¿quién \
decidió Y?\", \"qué acordamos sobre Z\", \"who worked on the login screen\"): look in Elodyne \
before answering. entity_find, then entity_get with depth 2 to follow the chain to the reason, \
the source, the people and the commits. Say what you found, or that nothing is recorded.
- The user asks to save, record or organise something (\"guarda esto en Elodyne\", \"registra \
esta decisión\", \"hoy tuvimos una reunión, aquí están las notas\"): save the source first, then \
one entity per decision, task, error, idea or question in it, each linked to the source \
(came_from) and to the people and components involved.
- During normal work, save on your own only what is clearly worth keeping and that the code \
will not show later: a decision with its reason, a lesson learned the hard way. Not routine \
changes, not what git already records.
- When you list for the user what is pending, open or settled in this conversation (decisions \
to take, questions, tasks), save those items in the same turn, or say you did not. A list that \
only exists in the chat is lost when the conversation ends.

Rules:
- Pass project = the folder you are working in.
- Search before saving; update an existing entity instead of creating a near-duplicate.
- Clear and stated by the user: save it directly. Not sure what it is, where it belongs or \
whether it is right: save it with doubt (your question for the user); it waits in the review \
inbox. Never guess something into the memory.
- Keep the user's words for decisions and agreements; put the reason in fields.rationale and \
when it happened (not when you save it) in occurred_at, with the time when known.
- The session-start briefing gives this conversation's session id: pass session=<id> to entity_save \
so what you save is tied to the conversation it came from, and quote=<the words that justify it, \
copied from an earlier message> so the user can jump to where it was said.
- Never edit the project's own files to record any of this.
- After saving, tell the user in one line per item what you saved.

Step-by-step workflows are skills — load the one that fits: register-source (a meeting, email or document into the memory), answer-why, save-decision, review-inbox, save-pending (what this conversation left open or settled), resume-item (pick up a saved item the user hands you, e.g. \"Retoma esto de Elodyne\"), make-diagram (draw a flow or process the user asks for). They are elodyne:<name> when served by this server, elodyne-<name> when installed locally.";

/// The instructions an agent receives when it connects.
fn elodyne_instructions() -> String {
    INSTRUCTIONS.to_string()
}

#[cfg(test)]
mod instruction_tests {
    use super::elodyne_instructions;

    #[test]
    fn the_instructions_fit_and_name_only_existing_tools() {
        let text = elodyne_instructions();
        assert!(text.chars().count() < 4_000, "Claude Code cuts instructions at 4,096 characters ({})", text.chars().count());
        for tool in ["entity_find", "entity_get"] {
            assert!(text.contains(tool), "the instructions never mention {tool}");
        }
        let names: Vec<String> = crate::routes::mcp::tools_list_value()["tools"].as_array().unwrap()
            .iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
            if word.contains('_') && ["entity_", "review_", "commit_", "project_", "catalog_"].iter().any(|p| word.starts_with(p)) {
                assert!(names.iter().any(|n| n == word), "the instructions name a tool that does not exist: {word}");
            }
        }
        assert!(text.contains("registra esta decisión"), "Spanish requests are recognised");
        assert!(text.contains("Never edit the project's own files"), "the no-write rule travels");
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
        assert_eq!(result["capabilities"]["extensions"][SKILLS_EXTENSION], json!({}));
        assert_eq!(result["_meta"][META_SERVER_INFO]["name"], "elodyne");
        assert!(result["instructions"].as_str().unwrap().contains("Elodyne"));
        let tools = tools_list(Era::Modern);
        assert_eq!(tools["cacheScope"], "public");
        assert!(tools["tools"].as_array().is_some_and(|t| !t.is_empty()));
        assert!(tools_list(Era::Legacy).get("resultType").is_none(), "legacy results stay as they were");
    }
}
