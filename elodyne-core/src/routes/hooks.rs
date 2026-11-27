// Claude Code hook endpoint.
//
//   POST /api/v1/hooks/session-start[?project_id=<id>]   — Claude Code SessionStart
//
// Claude Code runs SessionStart hooks only as commands, so the installed hook is a `curl`
// that forwards the event JSON here (see `agent_config::build_session_start_cmd`). The answer
// is already in Claude Code's hook output format: the project briefing as
// `hookSpecificOutput.additionalContext` — the project, its lessons and active decisions, the
// latest conversation summaries and what waits in the review inbox. An empty answer adds
// nothing. Nothing is recorded here.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{Entity, EntityFilter, Project, ProjectRef};

use crate::agent_config::{active_entities, memory_line, LESSON_GROUPS};
use crate::state::AppState;

/// How many conversation summaries the briefing shows.
const RECENT_CONVERSATIONS: usize = 3;
/// Claude Code caps a hook's additionalContext at 10,000 characters.
const MAX_BRIEFING_CHARS: usize = 9_500;

/// The SessionStart event Claude Code sends (only the fields used here).
#[derive(Debug, Default, Deserialize)]
pub struct SessionStartRequest {
    /// The folder the session runs in.
    #[serde(default)]
    pub cwd: Option<String>,
    /// startup, resume, clear, compact or fork.
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    /// Kept for hooks installed by older versions, which sent the project in the body.
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SessionStartQuery {
    /// Embedded in the installed hook, so the project never depends on the folder.
    pub project_id: Option<String>,
}

pub async fn session_start(
    State(state): State<AppState>,
    Query(query): Query<SessionStartQuery>,
    body: Option<Json<SessionStartRequest>>,
) -> Response {
    let req = body.map(|Json(b)| b).unwrap_or_default();
    let project_id = query.project_id.clone().filter(|s| !s.is_empty())
        .or_else(|| req.project_id.clone().filter(|s| !s.is_empty()));
    tracing::info!(session_id = ?req.session_id, source = ?req.source, ?project_id, cwd = ?req.cwd,
        "session-start hook received");

    let pid = match project_id {
        Some(id) => id,
        None => match resolve_project(&state, req.cwd.as_deref().or(req.project_path.as_deref())).await {
            Some(id) => id,
            None => return StatusCode::NO_CONTENT.into_response(),
        },
    };

    let (project, lessons, decisions, conversations, open_reviews) = tokio::join!(
        async { state.projects.get(&pid).await.ok().flatten() },
        active_entities(&state, &pid, "lesson"),
        active_entities(&state, &pid, "decision"),
        recent_conversations(&state, &pid),
        state.reviews.count_open(&state.user_id, &pid),
    );
    let Some(project) = project else {
        return StatusCode::NO_CONTENT.into_response();
    };
    if let Err(e) = &lessons {
        tracing::warn!(error = %e, "session-start: could not list lessons");
    }

    let briefing = build_briefing(
        &project,
        &lessons.unwrap_or_default(),
        &decisions.unwrap_or_default(),
        &conversations,
        open_reviews.unwrap_or(0),
    );
    Json(serde_json::json!({
        "hookSpecificOutput": {
            "hookEventName": "SessionStart",
            "additionalContext": cap(briefing),
        }
    })).into_response()
}

/// Keeps the briefing under Claude Code's limit, cutting at a line and saying where the rest is.
fn cap(text: String) -> String {
    if text.chars().count() <= MAX_BRIEFING_CHARS {
        return text;
    }
    let mut out = String::new();
    for line in text.lines() {
        if out.chars().count() + line.chars().count() + 1 > MAX_BRIEFING_CHARS - 100 {
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.push_str("… (more in Elodyne: entity_find)");
    out
}

/// The project of a folder: the project whose folder contains it (longest prefix), else a
/// project named like the folder.
async fn resolve_project(state: &AppState, folder: Option<&str>) -> Option<String> {
    let folder = folder?;
    if let Ok(id) = state.projects.resolve(ProjectRef::Path(folder), &state.user_id).await {
        return Some(id);
    }
    let name_hint = folder.replace('\\', "/").trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string();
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

    sections.join("\n\n")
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

#[cfg(test)]
mod tests {
    use super::cap;

    #[test]
    fn a_long_briefing_stays_under_claude_codes_limit() {
        let long: Vec<String> = (0..2_000).map(|i| format!("- decision {i}: a reason in a few words")).collect();
        let out = cap(long.join("\n"));
        assert!(out.chars().count() <= 10_000, "{} chars", out.chars().count());
        assert!(out.ends_with("(more in Elodyne: entity_find)"));
        assert_eq!(cap("short".to_string()), "short");
    }
}
