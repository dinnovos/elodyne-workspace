// Claude Code hooks endpoint.
//
//   POST /api/v1/hooks/session-start
//
// Claude Code fires this at the start of every session via an HTTP hook.
// Elodyne responds with { additionalContext } which Claude injects into its
// context automatically — no manual copy-paste required.
//
// Other agents (Gemini CLI, Codex, etc.) that lack hook systems call
// learning_list via MCP directly instead; this endpoint is Claude-specific.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::{Deserialize, Serialize};

use elodyne_memory::{LearningFilter, ProjectRef};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Request / response shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct SessionStartRequest {
    /// Absolute filesystem path of the current working directory.
    #[serde(default)]
    pub project_path: Option<String>,
    /// Agent identifier, e.g. "claude", "gemini", "codex". Optional — used for logging only.
    #[serde(default)]
    pub agent: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SessionStartResponse {
    /// Text injected by Claude Code into the initial context of the session.
    /// None when there are no learnings — Claude Code silently omits it.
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

    // Resolve the path → project_id (if any). NotFound just means the user
    // hasn't registered this directory as a project yet — surface only globals.
    let project_id: Option<String> = match req.project_path.as_deref() {
        None       => None,
        Some(path) => match state.projects.resolve(ProjectRef::Path(path), &state.user_id).await {
            Ok(id)  => Some(id),
            Err(_)  => None,
        },
    };

    let scope = project_id.as_ref().map(|_| "project".to_string());

    let items = state.learnings.list(LearningFilter {
        user_id:    state.user_id.clone(),
        scope,
        project_id,
        category:   None,
        limit:      Some(50),
    }).await.map_err(|e| {
        tracing::error!(error = %e, "failed to list learnings for session-start hook");
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
    })?;

    if items.is_empty() {
        return Ok(Json(SessionStartResponse { additional_context: None }));
    }

    // Format learnings grouped by category for easy reading in Claude's context.
    let categories = ["convention", "pattern", "decision", "error", "gotcha"];
    let mut sections: Vec<String> = Vec::new();

    for cat in &categories {
        let group: Vec<&elodyne_memory::AgentLearning> =
            items.iter().filter(|l| l.category == *cat).collect();

        if group.is_empty() {
            continue;
        }

        let header = match *cat {
            "convention" => "## Conventions",
            "pattern"    => "## Patterns",
            "decision"   => "## Decisions",
            "error"      => "## Known errors",
            "gotcha"     => "## Gotchas",
            other        => other,
        };

        let lines: Vec<String> = group.iter().map(|l| {
            let scope_tag = if l.scope == "global" { "(global)" } else { "(project)" };
            format!("- {} — *by {}*", l.content, l.agent_name)
                + &format!(" {scope_tag}")
        }).collect();

        sections.push(format!("{header}\n{}", lines.join("\n")));
    }

    let context = format!(
        "# Elodyne learnings\n\n\
         The following learnings were accumulated across previous sessions. \
         Apply them throughout this session.\n\n{}",
        sections.join("\n\n")
    );

    Ok(Json(SessionStartResponse { additional_context: Some(context) }))
}
