// Claude Code hook endpoint.
//
//   POST /api/v1/hooks/session-start[?project_id=<id>]   — Claude Code SessionStart
//
// Claude Code runs SessionStart hooks only as commands, so the installed hook is a `curl`
// that forwards the event JSON here (see `agent_config::build_session_start_cmd`). The answer
// is already in Claude Code's hook output format: the project briefing as
// `hookSpecificOutput.additionalContext` — the project, its lessons and active decisions, the
// latest conversation summaries and what waits in the review inbox. An empty answer adds
// nothing. The only thing recorded here is the entity of the conversation that is starting
// (idempotent by session id), so what Claude saves later can be tied to it.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{Entity, EntityFilter, Project, ProjectRef};

use crate::agent_config::{active_entities, memory_line, LESSON_GROUPS};
use crate::state::AppState;

/// What the canvas is told when a terminal learns which conversation runs in it.
const TERMINAL_RESOURCE: &str = "terminal";
/// How many conversation summaries the briefing shows.
const RECENT_CONVERSATIONS: usize = 3;
/// How many of the newest conversations are looked at to find that many with a summary.
const RECENT_CONVERSATIONS_SCANNED: usize = 30;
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
    /// The terminal widget the session runs in (`ELODYNE_TERMINAL`, which the hook passes on).
    /// Absent, empty or not expanded when Claude runs somewhere else, such as VS Code.
    pub terminal: Option<String>,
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

    // The conversation gets its entity now, so what comes out of it can be tied to it. A failure
    // here must never cost the briefing.
    let current = match req.session_id.as_deref().filter(|s| elodyne_memory::is_session_id(s)) {
        Some(session) => match crate::routes::conversations::register(&state, &pid, session, req.source.as_deref()).await {
            Ok((entity, _)) => Some((session.to_string(), entity)),
            Err(e) => {
                tracing::warn!(error = %e, "session-start: could not register the conversation");
                None
            }
        },
        None => None,
    };

    // Which terminal widget this conversation belongs to, so its side panel can show it. Only
    // what the hook handed over is believed: nothing is guessed from folders or times.
    if let (Some(terminal), Some((session, _))) = (query.terminal.as_deref(), current.as_ref()) {
        if crate::routes::terminal::note_conversation(terminal, session) {
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, TERMINAL_RESOURCE);
        }
    }

    let (project, lessons, decisions, conversations, open_reviews) = tokio::join!(
        async { state.projects.get(&pid).await.ok().flatten() },
        active_entities(&state, &pid, "lesson"),
        active_entities(&state, &pid, "decision"),
        recent_conversations(&state, &pid, current.as_ref().map(|(session, _)| session.as_str())),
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
        current.as_ref().map(|(session, entity)| (session.as_str(), entity.id.as_str())),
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

/// The project of a folder: the one whose folder contains it (longest prefix). Never guessed
/// from the folder's name — the hook runs in every folder, and a copy of a repository must not
/// get the original's briefing.
async fn resolve_project(state: &AppState, folder: Option<&str>) -> Option<String> {
    state.projects.resolve(ProjectRef::Path(folder?), &state.user_id).await.ok()
}

/// The newest conversations that have a summary (the ones nobody summarized say nothing), except
/// the one that is starting.
async fn recent_conversations(state: &AppState, project_id: &str, current_session: Option<&str>) -> Vec<Entity> {
    let newest = state.entities.list(EntityFilter {
        user_id:    state.user_id.clone(),
        project_id: Some(project_id.to_string()),
        kind:       Some("source".to_string()),
        subtype:    Some("conversation".to_string()),
        limit:      Some(RECENT_CONVERSATIONS_SCANNED),
        ..Default::default()
    }).await.unwrap_or_default();
    newest.into_iter()
        .filter(|c| !c.summary.trim().is_empty())
        .filter(|c| current_session.is_none_or(|s| c.fields["session_id"].as_str() != Some(s)))
        .take(RECENT_CONVERSATIONS)
        .collect()
}

fn build_briefing(
    project:       &Project,
    lessons:       &[Entity],
    decisions:     &[Entity],
    conversations: &[Entity],
    current:       Option<(&str, &str)>,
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

    // Which conversation this is, so what Claude saves can be tied to it.
    if let Some((session, entity)) = current {
        sections.push(format!(
            "[THIS CONVERSATION] session {session} (entity {entity}). When you save a decision, task, \
             plan, error, idea, question or lesson with entity_save, pass session=\"{session}\" so Elodyne \
             ties it to this conversation. If you list decisions, questions or tasks that are pending or \
             settled in this conversation, save them in the same turn. When it ends, or the user asks \
             for a summary, save it with entity_save kind=source subtype=conversation \
             session=\"{session}\"."
        ));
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
    use super::*;

    const SESSION: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";
    const OTHER_SESSION: &str = "11111111-2222-4333-8444-555555555555";

    async fn world() -> (tempfile::TempDir, AppState, String) {
        let dir = tempfile::TempDir::new().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(elodyne_memory::NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        (dir, state, project)
    }

    async fn briefing_of(state: &AppState, project: &str, session: &str) -> String {
        let request = SessionStartRequest { session_id: Some(session.to_string()), source: Some("startup".into()), ..Default::default() };
        let response = session_start(
            State(state.clone()),
            Query(SessionStartQuery { project_id: Some(project.to_string()), terminal: None }),
            Some(Json(request)),
        ).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        json["hookSpecificOutput"]["additionalContext"].as_str().unwrap().to_string()
    }

    async fn summarize(state: &AppState, project: &str, session: &str, summary: &str) {
        let (conversation, _) = crate::routes::conversations::register(state, project, session, None).await.unwrap();
        state.entities.update(&state.user_id, &conversation.id, elodyne_memory::EntityPatch {
            summary: Some(summary.into()), ..Default::default()
        }).await.unwrap();
    }

    #[tokio::test]
    async fn starting_a_session_registers_its_conversation_once_and_tells_claude_its_id() {
        let (_dir, state, project) = world().await;
        let first = briefing_of(&state, &project, SESSION).await;
        assert!(first.contains(&format!("session {SESSION}")), "{first}");
        briefing_of(&state, &project, SESSION).await;
        let found = state.entities.find_conversations(&state.user_id, &[SESSION.to_string()]).await.unwrap();
        assert_eq!(found.len(), 1, "a resume or compact of the same session adds nothing");
        assert!(first.contains(&found[0].id));
    }

    #[tokio::test]
    async fn the_recent_conversations_skip_the_empty_ones_and_the_current_one() {
        let (_dir, state, project) = world().await;
        summarize(&state, &project, OTHER_SESSION, "We chose the weighted score.").await;
        summarize(&state, &project, SESSION, "Summary of the one that is starting.").await;

        let briefing = briefing_of(&state, &project, SESSION).await;
        assert!(briefing.contains("We chose the weighted score."), "{briefing}");
        assert!(!briefing.contains("Summary of the one that is starting."), "{briefing}");

        // A conversation nobody summarized says nothing, so it takes no place.
        crate::routes::conversations::register(&state, &project, "22222222-3333-4444-8555-666666666666", None).await.unwrap();
        let briefing = briefing_of(&state, &project, SESSION).await;
        assert_eq!(briefing.matches("— ").count(), 1, "{briefing}");
    }

    #[tokio::test]
    async fn a_session_that_is_not_an_id_registers_nothing() {
        let (_dir, state, project) = world().await;
        let briefing = briefing_of(&state, &project, "../../x").await;
        assert!(!briefing.contains("[THIS CONVERSATION]"), "{briefing}");
    }

    #[test]
    fn a_long_briefing_stays_under_claude_codes_limit() {
        let long: Vec<String> = (0..2_000).map(|i| format!("- decision {i}: a reason in a few words")).collect();
        let out = cap(long.join("\n"));
        assert!(out.chars().count() <= 10_000, "{} chars", out.chars().count());
        assert!(out.ends_with("(more in Elodyne: entity_find)"));
        assert_eq!(cap("short".to_string()), "short");
    }

    async fn start_in_terminal(state: &AppState, project: &str, session: &str, terminal: Option<&str>) {
        let request = SessionStartRequest { session_id: Some(session.to_string()), source: Some("startup".into()), ..Default::default() };
        session_start(
            State(state.clone()),
            Query(SessionStartQuery { project_id: Some(project.to_string()), terminal: terminal.map(str::to_string) }),
            Some(Json(request)),
        ).await;
    }

    async fn terminal_conversations(state: &AppState, key: &str) -> Vec<(String, String)> {
        let response = crate::routes::terminal::session_conversations(State(state.clone()), axum::extract::Path(key.to_string())).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        json["items"].as_array().unwrap().iter()
            .map(|i| (i["session_id"].as_str().unwrap().to_string(), i["title"].as_str().unwrap().to_string()))
            .collect()
    }

    #[tokio::test]
    async fn the_terminal_a_session_started_in_learns_its_conversation() {
        let (_dir, state, project) = world().await;
        crate::routes::terminal::tests::register_idle_session("hook-term-a");
        crate::routes::terminal::tests::register_idle_session("hook-term-b");
        let mut events = state.canvas_channel.subscribe();

        start_in_terminal(&state, &project, SESSION, Some("hook-term-a")).await;
        start_in_terminal(&state, &project, OTHER_SESSION, Some("hook-term-b")).await;

        let a = terminal_conversations(&state, "hook-term-a").await;
        assert_eq!(a.iter().map(|(s, _)| s.as_str()).collect::<Vec<_>>(), [SESSION], "only its own conversation");
        assert_eq!(a[0].1, "Conversación 0b9f3c1e");
        let b = terminal_conversations(&state, "hook-term-b").await;
        assert_eq!(b.iter().map(|(s, _)| s.as_str()).collect::<Vec<_>>(), [OTHER_SESSION]);

        let mut told = Vec::new();
        while let Ok(event) = events.try_recv() {
            told.push(event);
        }
        assert!(told.iter().any(|e| e.contains("\"terminal\"")), "the canvas is told a terminal changed: {told:?}");
    }

    #[tokio::test]
    async fn a_session_with_no_terminal_or_a_made_up_one_is_tied_to_none() {
        let (_dir, state, project) = world().await;
        crate::routes::terminal::tests::register_idle_session("hook-term-c");
        start_in_terminal(&state, &project, SESSION, None).await;
        start_in_terminal(&state, &project, SESSION, Some("")).await;
        start_in_terminal(&state, &project, SESSION, Some("$ELODYNE_TERMINAL")).await;
        start_in_terminal(&state, &project, SESSION, Some("hook-term-nobody")).await;
        assert!(terminal_conversations(&state, "hook-term-c").await.is_empty());
    }
}
