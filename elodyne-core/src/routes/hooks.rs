// Claude Code hooks endpoints.
//
//   POST /api/v1/hooks/session-start   — Claude Code SessionStart
//   POST /api/v1/hooks/post-tool-use   — Claude Code PostToolUse
//   POST /api/v1/hooks/session-end     — Claude Code SessionEnd
//
// All responses must be fast:
//   - session-start  : non-blocking, no timeout concern
//   - post-tool-use  : non-blocking (fire-and-forget from agent side), 200 OK only
//   - session-end    : non-blocking, 200 OK only
//
// Tools logged by post-tool-use: Edit, Write, Bash, mcp__* (anything else is ignored).

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    KnowledgeNode, LearningFilter, NewWorkSession, NewWorkSessionLog,
    NodeFilter, NodeType, Project, ProjectRef, SessionFilter, WorkSession,
};

#[derive(Default)]
struct TaskCounts {
    todo:  usize,
    doing: usize,
    done:  usize,
}

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

fn internal_err(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

// ---------------------------------------------------------------------------
// POST /api/v1/hooks/session-start
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct SessionStartRequest {
    /// Absolute path of the project being worked on.
    #[serde(default)]
    pub project_path: Option<String>,
    /// Direct project UUID — takes priority over path resolution when provided.
    /// The hook command embeds this so resolution doesn't require $PWD expansion.
    #[serde(default)]
    pub project_id: Option<String>,
    /// Agent identifier, e.g. "claude".
    #[serde(default)]
    pub agent: Option<String>,
    /// Exact model string, e.g. "claude-sonnet-4-6". Sent by hook runtimes that expose it.
    #[serde(default)]
    pub agent_model: Option<String>,
    /// External session_id provided by the agent hook runtime.
    /// Used to correlate post-tool-use and session-end events.
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SessionStartResponse {
    #[serde(rename = "additionalContext", skip_serializing_if = "Option::is_none")]
    pub additional_context: Option<String>,
    /// UUID of the WorkSession created on the server. Agents can pass this as
    /// `server_session_id` in subsequent hooks to guarantee correct correlation
    /// even if their own session_id is not unique across restarts.
    #[serde(rename = "serverSessionId", skip_serializing_if = "Option::is_none")]
    pub server_session_id: Option<String>,
}

pub async fn session_start(
    State(state): State<AppState>,
    Json(req): Json<SessionStartRequest>,
) -> Result<Json<SessionStartResponse>, (StatusCode, Json<serde_json::Value>)> {
    let agent = req.agent.as_deref().unwrap_or("unknown");

    tracing::info!(
        agent        = %agent,
        agent_model  = ?req.agent_model,
        session_id   = ?req.session_id,
        project_id   = ?req.project_id,
        project_path = ?req.project_path,
        "session-start hook received"
    );

    // Resolve project_id using the best available hint, in priority order:
    // 1. Direct project_id embedded in the hook command (most reliable — no shell expansion needed).
    // 2. Longest-prefix path match against registered project paths.
    // 3. Last path component matched as a project name (handles projects created before path was set).
    let project_id: Option<String> = if let Some(pid) = req.project_id.as_deref().filter(|s| !s.is_empty()) {
        Some(pid.to_string())
    } else {
        match req.project_path.as_deref() {
            None => None,
            Some(raw_path) => {
                match state.projects.resolve(ProjectRef::Path(raw_path), &state.user_id).await {
                    Ok(id) => Some(id),
                    Err(_) => {
                        let name_hint = raw_path
                            .replace('\\', "/")
                            .trim_end_matches('/')
                            .rsplit('/')
                            .next()
                            .unwrap_or("")
                            .to_string();
                        if name_hint.is_empty() {
                            None
                        } else {
                            state.projects.resolve(ProjectRef::Name(&name_hint), &state.user_id).await.ok()
                        }
                    }
                }
            }
        }
    };

    let scope = project_id.as_ref().map(|_| "project".to_string());

    // Fetch project details, task counts, learnings, knowledge node, decisions and recent sessions in parallel.
    let (project_result, learnings_result, knowledge_node_result, decisions, sessions_result) = tokio::join!(
        fetch_project(&state, project_id.as_deref()),
        state.learnings.list(LearningFilter {
            user_id:    state.user_id.clone(),
            scope,
            project_id: project_id.clone(),
            category:   None,
            limit:      Some(50),
        }),
        fetch_project_node(&state, project_id.as_deref()),
        fetch_active_decisions(&state, project_id.as_deref()),
        state.work_sessions.list(&state.user_id, SessionFilter {
            project_id: project_id.clone(),
            status:     Some("completed".into()),
            limit:      Some(3),
        }),
    );

    let learnings = learnings_result.map_err(|e| {
        tracing::error!(error = %e, "failed to list learnings for session-start");
        internal_err(e)
    })?;

    let project         = project_result;
    let counts          = count_tasks(&state, project_id.as_deref()).await;
    let knowledge_node  = knowledge_node_result;
    let recent_sessions = sessions_result.unwrap_or_default();

    // Create a WorkSession so we can correlate future hook events.
    // We always attempt this (even without a session_id) to capture agent_model and project.
    let server_session_id: Option<String> = {
        let new_session = NewWorkSession {
            user_id:          state.user_id.clone(),
            project_id:       project_id.clone(),
            agent_name:       agent.to_string(),
            agent_session_id: req.session_id.clone(),
            agent_model:      req.agent_model.clone(),
            summary:          None,
        };
        match state.work_sessions.create(new_session).await {
            Ok(ws) => {
                tracing::debug!(ws_id = %ws.id, "WorkSession created on session-start");
                Some(ws.id)
            }
            Err(e) => {
                // Non-fatal: briefing still goes out, but post-tool-use audit will be lost.
                tracing::warn!(error = %e, "failed to create WorkSession on session-start — audit trail will be incomplete");
                None
            }
        }
    };

    let map = project_map_summary(&state, project_id.as_deref()).await;
    let context = build_briefing(agent, &project, &counts, &learnings, &decisions, knowledge_node.as_ref(), &recent_sessions, map.as_deref());

    if context.is_empty() {
        return Ok(Json(SessionStartResponse { additional_context: None, server_session_id }));
    }

    Ok(Json(SessionStartResponse { additional_context: Some(context), server_session_id }))
}

// ---------------------------------------------------------------------------
// POST /api/v1/hooks/post-tool-use
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct PostToolUseRequest {
    /// External session_id from the hook runtime.
    #[serde(default)]
    pub session_id: Option<String>,
    /// Tool that was executed: "Edit", "Write", "Bash", "mcp__*", etc.
    #[serde(default)]
    pub tool_name: Option<String>,
    /// Raw tool input — used to extract file_path or command.
    #[serde(default)]
    pub tool_input: Option<serde_json::Value>,
    /// Raw tool response — used to extract exit_code and error messages.
    #[serde(default)]
    pub tool_response: Option<serde_json::Value>,
    /// Execution time in milliseconds. Some hook runtimes send this at the top level.
    #[serde(default)]
    pub duration_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PostToolUseResponse {
    pub ok: bool,
}

pub async fn post_tool_use(
    State(state): State<AppState>,
    Json(req): Json<PostToolUseRequest>,
) -> Json<PostToolUseResponse> {
    let tool_name = match req.tool_name.as_deref() {
        Some(t) => t.to_string(),
        None    => return Json(PostToolUseResponse { ok: true }),
    };

    // Filter: only log file-editing, shell and MCP tools.
    let should_log = matches!(tool_name.as_str(), "Edit" | "Write" | "Bash")
        || tool_name.starts_with("mcp__");

    if !should_log {
        return Json(PostToolUseResponse { ok: true });
    }

    let agent_session_id = match req.session_id.as_deref() {
        Some(s) => s.to_string(),
        None    => return Json(PostToolUseResponse { ok: true }),
    };

    // Find the active WorkSession for this agent session.
    let ws = match state.work_sessions
        .get_by_agent_session_id(&agent_session_id, &state.user_id)
        .await
    {
        Ok(Some(s)) => s,
        Ok(None) => {
            // Session was never created (session-start failed) or already expired.
            // Log at WARN — audit trail is silently broken for this session.
            tracing::warn!(
                session_id = %agent_session_id,
                "post-tool-use: no active WorkSession found — tool call will NOT be audited. \
                 Check that session-start succeeded and session_id matches."
            );
            return Json(PostToolUseResponse { ok: true });
        }
        Err(e) => {
            tracing::warn!(error = %e, "post-tool-use: failed to lookup WorkSession");
            return Json(PostToolUseResponse { ok: true });
        }
    };

    // Extract file_path / command from tool_input, and audit fields from tool_response.
    let (file_path, command)       = extract_tool_details(&tool_name, req.tool_input.as_ref());
    let (exit_code, error_message) = extract_audit_details(&tool_name, req.tool_response.as_ref());

    let log = NewWorkSessionLog {
        session_id:    ws.id.clone(),
        user_id:       state.user_id.clone(),
        tool_name,
        file_path,
        command,
        exit_code,
        duration_ms:   req.duration_ms,
        error_message,
    };

    // Touch the session (extend TTL) and add the log entry in parallel.
    let (touch_res, log_res) = tokio::join!(
        state.work_sessions.touch(&ws.id, &state.user_id),
        state.work_sessions.add_log(log),
    );

    if let Err(e) = touch_res {
        tracing::warn!(error = %e, "post-tool-use: failed to touch WorkSession");
    }
    if let Err(e) = log_res {
        tracing::warn!(error = %e, "post-tool-use: failed to add log entry");
    }

    Json(PostToolUseResponse { ok: true })
}

fn truncate_command(s: &str) -> String {
    if s.len() > 120 { format!("{}…", &s[..120]) } else { s.to_string() }
}

/// Parse exit_code and error_message from the tool response payload.
///
/// Claude Code sends `tool_response` as a JSON object or a plain string.
///
/// Bash response shape (Claude Code):  `{ "output": "...", "exit_code": 1 }`
/// Error response shape:               `{ "error": "..." }` or a string starting with "Error"
fn extract_audit_details(
    tool_name: &str,
    tool_response: Option<&serde_json::Value>,
) -> (Option<i32>, Option<String>) {
    let response = match tool_response {
        Some(v) => v,
        None    => return (None, None),
    };

    // If the response is a plain string, look for error indicators.
    if let Some(s) = response.as_str() {
        let trimmed = s.trim();
        if trimmed.starts_with("Error") || trimmed.starts_with("error") {
            return (None, Some(trimmed.chars().take(500).collect()));
        }
        return (None, None);
    }

    // JSON object path.
    let obj = match response.as_object() {
        Some(o) => o,
        None    => return (None, None),
    };

    // exit_code: present for Bash-like tools.
    let exit_code: Option<i32> = if tool_name == "Bash" {
        obj.get("exit_code")
            .or_else(|| obj.get("exitCode"))
            .and_then(|v| v.as_i64())
            .map(|v| v as i32)
    } else {
        None
    };

    // error_message: extract from "error" field or non-zero exit code output.
    let error_message: Option<String> = obj
        .get("error")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(500).collect())
        .or_else(|| {
            // Non-zero exit code — grab first 200 chars of output as error context.
            if exit_code.map(|c| c != 0).unwrap_or(false) {
                obj.get("output")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(200).collect())
            } else {
                None
            }
        });

    (exit_code, error_message)
}

/// Extract file_path (Edit/Write) or command (Bash) from tool_input JSON.
fn extract_tool_details(
    tool_name: &str,
    tool_input: Option<&serde_json::Value>,
) -> (Option<String>, Option<String>) {
    let input = match tool_input {
        Some(v) => v,
        None    => return (None, None),
    };

    match tool_name {
        "Edit" | "Write" => {
            let fp = input.get("file_path")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            (fp, None)
        }
        "Bash" => {
            let cmd = input.get("command")
                .and_then(|v| v.as_str())
                .map(|s| truncate_command(s));
            (None, cmd)
        }
        _ => (None, None),
    }
}

// ---------------------------------------------------------------------------
// POST /api/v1/hooks/session-end
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct SessionEndRequest {
    #[serde(default)]
    pub session_id: Option<String>,
    /// Optional summary provided by the agent (e.g. via session_save MCP tool).
    #[serde(default)]
    pub summary: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SessionEndResponse {
    pub ok: bool,
}

pub async fn session_end(
    State(state): State<AppState>,
    Json(req): Json<SessionEndRequest>,
) -> Json<SessionEndResponse> {
    let agent_session_id = match req.session_id.as_deref() {
        Some(s) => s,
        None    => return Json(SessionEndResponse { ok: true }),
    };

    let ws = match state.work_sessions
        .get_by_agent_session_id(agent_session_id, &state.user_id)
        .await
    {
        Ok(Some(s)) => s,
        Ok(None) => {
            tracing::debug!(session_id = %agent_session_id, "no active WorkSession for session-end");
            return Json(SessionEndResponse { ok: true });
        }
        Err(e) => {
            tracing::warn!(error = %e, "session-end: failed to lookup WorkSession");
            return Json(SessionEndResponse { ok: true });
        }
    };

    const MAX_SUMMARY_CHARS: usize = 50_000;
    let summary_str: Option<String> = req.summary.map(|s| s.chars().take(MAX_SUMMARY_CHARS).collect());
    if let Err(e) = state.work_sessions
        .complete(&ws.id, &state.user_id, "completed", summary_str.as_deref())
        .await
    {
        tracing::warn!(error = %e, "session-end: failed to complete WorkSession");
    } else {
        tracing::info!(session_id = %agent_session_id, ws_id = %ws.id, "WorkSession completed");
    }

    Json(SessionEndResponse { ok: true })
}

// ---------------------------------------------------------------------------
// Helpers (shared with session_start)
// ---------------------------------------------------------------------------

async fn count_tasks(state: &AppState, project_id: Option<&str>) -> TaskCounts {
    match state.tasks.count_by_status(&state.user_id, project_id).await {
        Ok(c)  => TaskCounts { todo: c.todo, doing: c.doing, done: c.done },
        Err(_) => TaskCounts::default(),
    }
}

async fn fetch_project(state: &AppState, project_id: Option<&str>) -> Option<Project> {
    let id = project_id?;
    state.projects.get(id).await.ok().flatten()
}

async fn fetch_project_node(state: &AppState, project_id: Option<&str>) -> Option<KnowledgeNode> {
    let pid = project_id?;
    let nodes = state.store.list_nodes(NodeFilter {
        user_id:    Some(state.user_id.clone()),
        project_id: Some(pid.to_string()),
        node_type:  Some(NodeType::Project.as_str().to_string()),
        limit:      Some(1),
        ..Default::default()
    }).await.ok()?;
    nodes.into_iter().next()
}

/// Active (non-superseded) decisions for the resolved project, newest first.
async fn fetch_active_decisions(state: &AppState, project_id: Option<&str>) -> Vec<KnowledgeNode> {
    let Some(pid) = project_id else { return Vec::new() };
    state.store.list_nodes(NodeFilter {
        user_id:    Some(state.user_id.clone()),
        project_id: Some(pid.to_string()),
        node_type:  Some(NodeType::Decision.as_str().to_string()),
        status:     Some("active".to_string()),
        limit:      Some(50),
        ..Default::default()
    }).await.unwrap_or_default()
}

/// One line on the project map: goals and what waits in the review inbox. `None` outside a
/// project or when there is nothing to say yet.
async fn project_map_summary(state: &AppState, project_id: Option<&str>) -> Option<String> {
    let pid = project_id?;
    let goals = state.goals.list(&state.user_id, pid).await.unwrap_or_default();
    let open = state.reviews.count_open(&state.user_id, pid).await.unwrap_or(0);
    if goals.is_empty() && open == 0 {
        return None;
    }
    use elodyne_memory::GoalStatus;
    let in_progress = goals.iter().filter(|g| g.status == GoalStatus::InProgress).count();
    let alerts = goals.iter().filter(|g| g.overlap || g.stalled).count();
    let mut line = format!("goals: {} ({in_progress} in progress", goals.len());
    if alerts > 0 {
        line.push_str(&format!(", {alerts} with alerts"));
    }
    line.push(')');
    if open > 0 {
        line.push_str(&format!("; {open} item(s) waiting for the user in the review inbox (review_list)"));
    }
    Some(line)
}

#[allow(clippy::too_many_arguments)]
fn build_briefing(
    agent:           &str,
    project:         &Option<Project>,
    counts:          &TaskCounts,
    learnings:       &[elodyne_memory::AgentLearning],
    decisions:       &[KnowledgeNode],
    knowledge_node:  Option<&KnowledgeNode>,
    recent_sessions: &[WorkSession],
    map_summary:     Option<&str>,
) -> String {
    let mut sections: Vec<String> = Vec::new();

    // Pull rich metadata from the knowledge node properties (stack, description moved there).
    let stack       = knowledge_node.and_then(|n| n.properties.get("stack").and_then(|v| v.as_str()));
    let description = knowledge_node.and_then(|n| n.properties.get("description").and_then(|v| v.as_str()));
    let conventions = knowledge_node.and_then(|n| n.properties.get("conventions").and_then(|v| v.as_str()));

    match project {
        Some(p) => {
            let mut header = format!("[PROJECT] {}", p.name);
            if let Some(s) = stack {
                header.push_str(&format!(" | {s}"));
            }
            sections.push(header);
            if let Some(d) = description {
                sections.push(format!("[DESCRIPTION] {d}"));
            }
        }
        None => {
            sections.push(
                "[PROJECT] (path not registered — showing global learnings only)".to_string(),
            );
        }
    }

    let total = counts.todo + counts.doing + counts.done;
    if total > 0 {
        sections.push(format!(
            "[TASKS] todo:{} doing:{} done:{} — use kanban_next_task to get next pending task",
            counts.todo, counts.doing, counts.done,
        ));
    }

    if let Some(conv) = conventions {
        sections.push(format!("[CONVENTIONS]\n{conv}"));
    }

    let categories = [
        ("convention", "[LEARNED CONVENTIONS]"),
        ("pattern",    "[PATTERNS]"),
        ("error",      "[KNOWN ERRORS]"),
        ("gotcha",     "[GOTCHAS]"),
    ];

    let has_project_conventions = conventions.is_some();

    for (cat, header) in &categories {
        if *cat == "convention" && has_project_conventions {
            continue;
        }
        let group: Vec<_> = learnings.iter().filter(|l| l.category == *cat).collect();
        if group.is_empty() {
            continue;
        }
        let items: Vec<String> = group.iter().map(|l| format!("- {}", l.content)).collect();
        sections.push(format!("{header}\n{}", items.join("\n")));
    }

    if !decisions.is_empty() {
        let items: Vec<String> = decisions.iter().map(|d| {
            match d.properties.get("rationale").and_then(|v| v.as_str()) {
                Some(rationale) => format!("- {}: {}", d.title, rationale),
                None            => format!("- {}", d.title),
            }
        }).collect();
        sections.push(format!("[DECISIONS]\n{}", items.join("\n")));
    }

    // Recent completed sessions — gives the agent memory continuity across restarts.
    if !recent_sessions.is_empty() {
        let lines: Vec<String> = recent_sessions.iter().map(|s| {
            // Date: take the first 10 chars of RFC3339 (YYYY-MM-DD).
            let date = s.created_at.get(..10).unwrap_or(&s.created_at);
            // Agent label: "claude (claude-sonnet-4-6)" or just "claude".
            let agent_label = match &s.agent_model {
                Some(m) => format!("{} ({})", s.agent_name, m),
                None    => s.agent_name.clone(),
            };
            // Summary excerpt: first non-empty line, capped at 160 chars.
            let excerpt = s.summary.as_deref()
                .and_then(|t| t.lines().find(|l| !l.trim().is_empty()))
                .map(|l| if l.len() > 160 { format!("{}…", &l[..160]) } else { l.to_string() })
                .unwrap_or_else(|| "(no summary recorded — remind agent to call session_save)".into());
            format!("- {date} | {agent_label} — {excerpt}")
        }).collect();
        sections.push(format!("[RECENT SESSIONS]\n{}", lines.join("\n")));
    }

    sections.push(
        "[COMPACT] Preserve: entity/task IDs referenced, architectural decisions made, \
         unresolved blockers, key file paths, SurrealDB queries executed"
            .to_string(),
    );

    if let Some(node) = knowledge_node {
        sections.push(format!(
            "[KNOWLEDGE NODE] id:{} title:\"{}\" — \
             This is the root knowledge node for this project. \
             When saving new knowledge (decisions, patterns, research), \
             call knowledge_link(from_id=\"{}\", to_id=NEW_NODE_ID, relation=\"parent\") \
             to keep the graph connected. \
             Use knowledge_search first to avoid duplicates.",
            node.id, node.title, node.id,
        ));
    } else {
        sections.push(
            "[KNOWLEDGE NODE] None found for this project yet. \
             Use knowledge_save with node_type=\"project\" and the project_id to create one, \
             then link future nodes to it with knowledge_link."
                .to_string(),
        );
    }

    if project.is_some() {
        let status = map_summary.map(|m| format!(" Now — {m}.")).unwrap_or_default();
        sections.push(format!("[PROJECT MAP]{status}
{}", crate::agent_config::PROJECT_MAP_RULES));
    }

    sections.push(
        "[TOOLS] knowledge_search → find existing nodes before creating | \
         knowledge_save → create node (use project_id to scope it) | \
         knowledge_link → connect nodes (link new findings to the project knowledge node above) | \
         kanban_next_task → next pending task | \
         learning_save → record conventions/patterns for future sessions | \
         session_list → read full summaries of past sessions shown above | \
         session_save → CALL THIS at end of session or before /compact: summarize tasks completed, \
         decisions made, code changed, and pending items"
            .to_string(),
    );

    if sections.len() <= 3 && learnings.is_empty() && decisions.is_empty() && project.is_none() {
        return String::new();
    }

    let _ = agent;
    sections.join("\n\n")
}

