// Work sessions REST endpoints.
//
//   GET    /api/v1/work-sessions              list sessions (optional ?project_id=&status=)
//   POST   /api/v1/work-sessions              create session (manual, from UI)
//   GET    /api/v1/work-sessions/:id          get session by id
//   DELETE /api/v1/work-sessions/:id          delete session
//   GET    /api/v1/work-sessions/:id/logs     get tool call log for a session

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::Deserialize;

use elodyne_memory::{NewWorkSession, SessionFilter};
use crate::state::AppState;

fn internal_error(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": msg.to_string() })))
}

fn not_found(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": msg.to_string() })))
}

// ---------------------------------------------------------------------------
// Request types
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub project_id: Option<String>,
    pub status:     Option<String>,
    pub limit:      Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct CreateBody {
    pub project_id: Option<String>,
    pub agent_name: String,
    pub summary:    Option<String>,
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const VALID_STATUSES: &[&str] = &["in_progress", "completed", "timed_out"];

/// GET /api/v1/work-sessions
pub async fn list(
    State(state): State<AppState>,
    Query(q): Query<ListQuery>,
) -> impl IntoResponse {
    if let Some(ref s) = q.status {
        if !VALID_STATUSES.contains(&s.as_str()) {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({
                "error": format!("status must be one of: {}", VALID_STATUSES.join(", "))
            }))).into_response();
        }
    }
    let filter = SessionFilter {
        project_id: q.project_id,
        status:     q.status,
        limit:      Some(q.limit.unwrap_or(50).min(200)),
    };
    match state.work_sessions.list(&state.user_id, filter).await {
        Ok(sessions) => {
            let count = sessions.len();
            (StatusCode::OK, Json(serde_json::json!({ "sessions": sessions, "count": count }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

const MAX_SUMMARY_LEN:    usize = 50_000;
const MAX_AGENT_NAME_LEN: usize = 128;

/// POST /api/v1/work-sessions
pub async fn create(
    State(state): State<AppState>,
    Json(body): Json<CreateBody>,
) -> impl IntoResponse {
    if body.agent_name.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "agent_name is required" }))).into_response();
    }
    if body.agent_name.len() > MAX_AGENT_NAME_LEN {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": format!("agent_name exceeds {MAX_AGENT_NAME_LEN} characters") }))).into_response();
    }
    if let Some(ref s) = body.summary {
        if s.len() > MAX_SUMMARY_LEN {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": format!("summary exceeds {MAX_SUMMARY_LEN} characters") }))).into_response();
        }
    }
    let input = NewWorkSession {
        user_id:          state.user_id.clone(),
        project_id:       body.project_id,
        agent_name:       body.agent_name,
        agent_session_id: None,
        agent_model:      None,
        summary:          body.summary,
    };
    match state.work_sessions.create(input).await {
        Ok(session) => match serde_json::to_value(&session) {
            Ok(v)  => (StatusCode::CREATED, Json(v)).into_response(),
            Err(e) => { tracing::error!("serialize WorkSession failed: {e}"); internal_error(e).into_response() }
        },
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/work-sessions/:id
pub async fn get_one(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.work_sessions.get(&id, &state.user_id).await {
        Ok(Some(session)) => match serde_json::to_value(&session) {
            Ok(v)  => (StatusCode::OK, Json(v)).into_response(),
            Err(e) => { tracing::error!("serialize WorkSession failed: {e}"); internal_error(e).into_response() }
        },
        Ok(None)          => not_found(format!("session '{id}' not found")).into_response(),
        Err(e)            => internal_error(e).into_response(),
    }
}

/// GET /api/v1/work-sessions/:id/logs
pub async fn get_logs(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    // Verify the session belongs to this user.
    match state.work_sessions.get(&id, &state.user_id).await {
        Ok(None)  => return not_found(format!("session '{id}' not found")).into_response(),
        Err(e)    => return internal_error(e).into_response(),
        Ok(Some(_)) => {}
    }

    match state.work_sessions.list_logs(&id, &state.user_id).await {
        Ok(logs) => {
            let count = logs.len();
            (StatusCode::OK, Json(serde_json::json!({ "logs": logs, "count": count }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// DELETE /api/v1/work-sessions/:id
pub async fn delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.work_sessions.delete(&id, &state.user_id).await {
        Ok(true)  => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => not_found(format!("session '{id}' not found")).into_response(),
        Err(e)    => internal_error(e).into_response(),
    }
}
