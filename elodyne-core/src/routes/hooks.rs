// Claude Code hook endpoint.
//
//   POST /api/v1/hooks/session-start   — Claude Code SessionStart
//
// Answers with the project briefing Claude Code injects as context: the project, its
// lessons and active decisions, the latest conversation summaries and what waits in the
// review inbox. Nothing is recorded: what an agent did lives in its conversation summary,
// saved as a Source of subtype conversation.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::{Deserialize, Serialize};

use elodyne_memory::{Entity, EntityFilter, Project, ProjectRef};

use crate::agent_config::{active_entities, memory_line, LESSON_GROUPS};
use crate::state::AppState;

/// How many conversation summaries the briefing shows.
const RECENT_CONVERSATIONS: usize = 3;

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
    /// External session_id provided by the agent hook runtime (logged only).
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SessionStartResponse {
    #[serde(rename = "additionalContext", skip_serializing_if = "Option::is_none")]
    pub additional_context: Option<String>,
}

pub async fn session_start(
    State(state): State<AppState>,
    Json(req): Json<SessionStartRequest>,
) -> Result<Json<SessionStartResponse>, (StatusCode, Json<serde_json::Value>)> {
    tracing::info!(
        agent        = ?req.agent,
        session_id   = ?req.session_id,
        project_id   = ?req.project_id,
        project_path = ?req.project_path,
        "session-start hook received"
    );

    let project_id = resolve_project(&state, &req).await;
    let Some(pid) = project_id.as_deref() else {
        return Ok(Json(SessionStartResponse { additional_context: None }));
    };

    let (project, lessons, decisions, conversations, open_reviews) = tokio::join!(
        async { state.projects.get(pid).await.ok().flatten() },
        active_entities(&state, pid, "lesson"),
        active_entities(&state, pid, "decision"),
        recent_conversations(&state, pid),
        state.reviews.count_open(&state.user_id, pid),
    );
    let Some(project) = project else {
        return Ok(Json(SessionStartResponse { additional_context: None }));
    };
    let lessons = lessons.map_err(|e| {
        tracing::error!(error = %e, "failed to list lessons for session-start");
        (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e.to_string() })))
    })?;

    let context = build_briefing(
        &project,
        &lessons,
        &decisions.unwrap_or_default(),
        &conversations,
        open_reviews.unwrap_or(0),
    );
    Ok(Json(SessionStartResponse { additional_context: Some(context) }))
}

/// The project the session runs in, using the best hint available: the id embedded in the
/// hook command, then the folder (longest prefix), then the folder's name as a project name.
async fn resolve_project(state: &AppState, req: &SessionStartRequest) -> Option<String> {
    if let Some(pid) = req.project_id.as_deref().filter(|s| !s.is_empty()) {
        return Some(pid.to_string());
    }
    let raw_path = req.project_path.as_deref()?;
    if let Ok(id) = state.projects.resolve(ProjectRef::Path(raw_path), &state.user_id).await {
        return Some(id);
    }
    let name_hint = raw_path.replace('\\', "/").trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string();
    if name_hint.is_empty() {
        return None;
    }
    state.projects.resolve(ProjectRef::Name(&name_hint), &state.user_id).await.ok()
}

/// The newest conversation summaries saved for the project.
async fn recent_conversations(state: &AppState, project_id: &str) -> Vec<Entity> {
    state.entities.list(EntityFilter {
        user_id:    state.user_id.clone(),
        project_id: Some(project_id.to_string()),
        kind:       Some("source".to_string()),
        subtype:    Some("conversation".to_string()),
        limit:      Some(RECENT_CONVERSATIONS),
        ..Default::default()
    }).await.unwrap_or_default()
}

fn build_briefing(
    project:       &Project,
    lessons:       &[Entity],
    decisions:     &[Entity],
    conversations: &[Entity],
    open_reviews:  usize,
) -> String {
    let mut sections: Vec<String> = Vec::new();

    let mut header = format!("[PROJECT] {}", project.name);
    if let Some(stack) = project.stack.as_deref() {
        header.push_str(&format!(" | {stack}"));
    }
    sections.push(header);
    if let Some(description) = project.description.as_deref() {
        sections.push(format!("[DESCRIPTION] {description}"));
    }
    if let Some(conventions) = project.conventions.as_deref() {
        sections.push(format!("[CONVENTIONS]\n{conventions}"));
    }

    for (subtype, heading) in LESSON_GROUPS {
        let items: Vec<String> = lessons.iter()
            .filter(|l| l.subtype.as_deref() == Some(subtype))
            .map(memory_line)
            .collect();
        if !items.is_empty() {
            sections.push(format!("[{}]\n{}", heading.to_uppercase(), items.join("\n")));
        }
    }

    if !decisions.is_empty() {
        let items: Vec<String> = decisions.iter().map(memory_line).collect();
        sections.push(format!("[DECISIONS]\n{}", items.join("\n")));
    }

    // The latest conversations give the agent continuity across sessions.
    if !conversations.is_empty() {
        let lines: Vec<String> = conversations.iter().map(|c| {
            let date = c.occurred_at.as_deref().unwrap_or(&c.created_at);
            let date = date.get(..10).unwrap_or(date);
            format!("- {date} — {}", excerpt(c))
        }).collect();
        sections.push(format!("[RECENT CONVERSATIONS]\n{}", lines.join("\n")));
    }

    if open_reviews > 0 {
        sections.push(format!("[REVIEW INBOX] {open_reviews} item(s) waiting for the user"));
    }

    let mut out = sections.join("\n\n");
    out.push_str("\n\n");
    out.push_str(&format!("[PROJECT MAP]\n{}", crate::agent_config::PROJECT_MAP_RULES));
    out
}

/// The first line of the summary, or the title when there is none; capped at 160 chars.
fn excerpt(entity: &Entity) -> String {
    let line = entity.summary.lines().find(|l| !l.trim().is_empty()).unwrap_or(&entity.title);
    if line.chars().count() > 160 {
        format!("{}…", line.chars().take(160).collect::<String>())
    } else {
        line.to_string()
    }
}
