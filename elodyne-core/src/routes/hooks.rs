// Agent hooks endpoint.
//
//   POST /api/v1/hooks/session-start
//
// Claude Code, Gemini CLI, and Codex CLI all support a SessionStart hook that
// fires at the beginning of every session. Elodyne responds with
// { additionalContext } which the agent injects into its context automatically.
//
// The response is a compact structured briefing (~300-500 tokens) covering:
//   - Project identity, stack, description, conventions
//   - Kanban task summary (todo/doing/done counts)
//   - Key agent learnings grouped by category
//   - Compaction directives so /compact doesn't lose critical context

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::{Deserialize, Serialize};

use elodyne_memory::{LearningFilter, Project, ProjectRef, TaskStatusCounts};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Request / response shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct SessionStartRequest {
    /// Absolute filesystem path of the current working directory.
    #[serde(default)]
    pub project_path: Option<String>,
    /// Agent identifier: "claude", "gemini", "codex". Used for logging.
    #[serde(default)]
    pub agent: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SessionStartResponse {
    /// Text injected into the agent's initial context.
    /// None when there is no relevant context — the agent silently ignores it.
    #[serde(rename = "additionalContext", skip_serializing_if = "Option::is_none")]
    pub additional_context: Option<String>,
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

pub async fn session_start(
    State(state): State<AppState>,
    Json(req): Json<SessionStartRequest>,
) -> Result<Json<SessionStartResponse>, (StatusCode, Json<serde_json::Value>)> {
    let agent = req.agent.as_deref().unwrap_or("unknown");

    tracing::info!(agent = %agent, project_path = ?req.project_path, "session-start hook received");

    // Resolve path → project_id. NotFound means unregistered path → global-only context.
    let project_id: Option<String> = match req.project_path.as_deref() {
        None       => None,
        Some(path) => match state.projects.resolve(ProjectRef::Path(path), &state.user_id).await {
            Ok(id)  => Some(id),
            Err(_)  => None,
        },
    };

    let scope = project_id.as_ref().map(|_| "project".to_string());

    // Fetch project details, kanban counts, and learnings in parallel.
    let (project_result, counts_result, learnings_result) = tokio::join!(
        fetch_project(&state, project_id.as_deref()),
        state.kanban.count_by_status(&state.user_id, project_id.as_deref()),
        state.learnings.list(LearningFilter {
            user_id:    state.user_id.clone(),
            scope,
            project_id: project_id.clone(),
            category:   None,
            limit:      Some(50),
        }),
    );

    let learnings = learnings_result.map_err(|e| {
        tracing::error!(error = %e, "failed to list learnings for session-start");
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
    })?;

    let project = project_result;
    let counts  = counts_result.unwrap_or_default();

    let context = build_briefing(agent, &project, &counts, &learnings);

    if context.is_empty() {
        return Ok(Json(SessionStartResponse { additional_context: None }));
    }

    Ok(Json(SessionStartResponse { additional_context: Some(context) }))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async fn fetch_project(state: &AppState, project_id: Option<&str>) -> Option<Project> {
    let id = project_id?;
    state.projects.get(id).await.ok().flatten()
}

fn build_briefing(
    agent:     &str,
    project:   &Option<Project>,
    counts:    &TaskStatusCounts,
    learnings: &[elodyne_memory::AgentLearning],
) -> String {
    let mut sections: Vec<String> = Vec::new();

    // ── Project header ────────────────────────────────────────────────────────
    match project {
        Some(p) => {
            let mut header = format!("[PROJECT] {}", p.name);
            if let Some(stack) = &p.stack {
                header.push_str(&format!(" | {stack}"));
            }
            sections.push(header);

            if let Some(desc) = &p.description {
                sections.push(format!("[DESCRIPTION] {desc}"));
            }
        }
        None => {
            sections.push(
                "[PROJECT] (path not registered — showing global learnings only)".to_string(),
            );
        }
    }

    // ── Kanban summary ────────────────────────────────────────────────────────
    let total = counts.todo + counts.doing + counts.done;
    if total > 0 {
        sections.push(format!(
            "[TASKS] todo:{} doing:{} done:{} — use kanban_next_task to get next pending task",
            counts.todo, counts.doing, counts.done,
        ));
    }

    // ── Project conventions (authoritative, set by user) ─────────────────────
    if let Some(p) = project {
        if let Some(conv) = &p.conventions {
            sections.push(format!("[CONVENTIONS]\n{conv}"));
        }
    }

    // ── Agent learnings grouped by category ───────────────────────────────────
    let categories = [
        ("convention", "[LEARNED CONVENTIONS]"),
        ("pattern",    "[PATTERNS]"),
        ("decision",   "[DECISIONS]"),
        ("error",      "[KNOWN ERRORS]"),
        ("gotcha",     "[GOTCHAS]"),
    ];

    // Skip convention learnings if project already has authoritative conventions.
    let has_project_conventions = project
        .as_ref()
        .and_then(|p| p.conventions.as_ref())
        .is_some();

    for (cat, header) in &categories {
        if *cat == "convention" && has_project_conventions {
            continue;
        }

        let group: Vec<_> = learnings.iter().filter(|l| l.category == *cat).collect();
        if group.is_empty() {
            continue;
        }

        let items: Vec<String> = group
            .iter()
            .map(|l| format!("- {}", l.content))
            .collect();

        sections.push(format!("{header}\n{}", items.join("\n")));
    }

    // ── Compaction directive (always last) ────────────────────────────────────
    sections.push(
        "[COMPACT] Preserve: entity/task IDs referenced, architectural decisions made, \
         unresolved blockers, key file paths, SurrealDB queries executed"
            .to_string(),
    );

    // ── Tool hint ─────────────────────────────────────────────────────────────
    sections.push(
        "[TOOLS] knowledge_search for workflows/facts | kanban_next_task for next task | \
         learning_save to record new conventions"
            .to_string(),
    );

    // Nothing useful to inject.
    if sections.len() <= 3 && learnings.is_empty() && project.is_none() {
        return String::new();
    }

    let _ = agent; // reserved for future per-agent formatting
    sections.join("\n\n")
}
