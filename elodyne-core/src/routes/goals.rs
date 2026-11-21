// REST API for goals — what a project must achieve, with status computed from linked work.
//
//   GET    /api/v1/projects/{id}/goals    every goal, parents first, with computed status
//   POST   /api/v1/projects/{id}/goals    create a goal
//   PATCH  /api/v1/goals/{id}             edit (title, description, parent, terms, status, ...)
//   DELETE /api/v1/goals/{id}             delete (sub-goals move up, work is kept)
//   POST   /api/v1/goals/{id}/activity    link / unlink commits {"shas": [...], "unlink": false}
//
// Tasks, decisions and notes link to a goal with a `contributes_to` knowledge link; owners
// with a `maintains` link from a person (POST /api/v1/knowledge/links).

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::{Deserialize, Deserializer};

use elodyne_memory::{GoalPatch, GoalStatus, MemoryError, NewGoal};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

/// Canvas channel resource name for goal changes.
const GOALS_RESOURCE: &str = "goals";

/// Distinguishes an absent field (`None`) from an explicit `null` (`Some(None)`).
#[allow(clippy::option_option)]
fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateGoalBody {
    pub title:       String,
    pub description: Option<String>,
    pub parent_id:   Option<String>,
    #[serde(default)]
    pub terms:       Vec<String>,
    pub position:    Option<i64>,
    pub due_date:    Option<String>,
    pub source:      Option<String>,
}

#[allow(clippy::option_option)] // absent field (keep) vs explicit null (clear)
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateGoalBody {
    pub title:       Option<String>,
    pub description: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub parent_id:   Option<Option<String>>,
    pub terms:       Option<Vec<String>>,
    /// `todo` | `in_progress` | `done` | `blocked` | `dropped`; `null` returns to the computed status.
    #[serde(default, deserialize_with = "double_option")]
    pub status:      Option<Option<String>>,
    pub position:    Option<i64>,
    #[serde(default, deserialize_with = "double_option")]
    pub due_date:    Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkActivityBody {
    pub shas:   Vec<String>,
    #[serde(default)]
    pub unlink: bool,
}

fn error_response(e: &MemoryError) -> Response {
    let status = match e {
        MemoryError::Invalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        MemoryError::NotFound(_) => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(serde_json::json!({ "error": e.to_string() }))).into_response()
}

fn not_found(what: &str) -> Response {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": format!("{what} not found") }))).into_response()
}

/// Parses a status string; "auto" (or null) means "use the computed status".
pub(crate) fn parse_status(raw: Option<&str>) -> Result<Option<GoalStatus>, MemoryError> {
    match raw {
        None | Some("auto") => Ok(None),
        Some(s) => GoalStatus::parse(s).map(Some).ok_or_else(|| MemoryError::Invalid(format!(
            "invalid goal status '{s}'; valid: todo, in_progress, done, blocked, dropped, auto"
        ))),
    }
}

/// GET /api/v1/projects/{id}/goals
pub async fn list(State(state): State<AppState>, Path(project_id): Path<String>) -> impl IntoResponse {
    match state.projects.get(&project_id).await {
        Ok(Some(_)) => {}
        Ok(None) => return not_found(&format!("project '{project_id}'")),
        Err(e) => return error_response(&e),
    }
    match state.goals.list(&state.user_id, &project_id).await {
        Ok(goals) => Json(serde_json::json!(goals)).into_response(),
        Err(e) => error_response(&e),
    }
}

/// POST /api/v1/projects/{id}/goals
pub async fn create(
    State(state):     State<AppState>,
    Path(project_id): Path<String>,
    Json(body):       Json<CreateGoalBody>,
) -> impl IntoResponse {
    match state.projects.get(&project_id).await {
        Ok(Some(_)) => {}
        Ok(None) => return not_found(&format!("project '{project_id}'")),
        Err(e) => return error_response(&e),
    }
    let input = NewGoal {
        user_id: state.user_id.clone(), project_id, parent_id: body.parent_id, title: body.title,
        description: body.description, terms: body.terms, position: body.position,
        due_date: body.due_date, source: body.source, created_by: None, created_by_name: None,
    };
    match state.goals.create(input).await {
        Ok(goal) => {
            broadcast_data_changed(&state.canvas_channel, GOALS_RESOURCE);
            (StatusCode::CREATED, Json(serde_json::json!(goal))).into_response()
        }
        Err(e) => error_response(&e),
    }
}

/// PATCH /api/v1/goals/{id}
pub async fn update(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<UpdateGoalBody>,
) -> impl IntoResponse {
    let status_override = match body.status {
        None => None,
        Some(raw) => match parse_status(raw.as_deref()) {
            Ok(s) => Some(s),
            Err(e) => return error_response(&e),
        },
    };
    let patch = GoalPatch {
        title: body.title, description: body.description, parent_id: body.parent_id,
        terms: body.terms, status_override, position: body.position, due_date: body.due_date,
    };
    match state.goals.update(&state.user_id, &id, patch).await {
        Ok(Some(goal)) => {
            broadcast_data_changed(&state.canvas_channel, GOALS_RESOURCE);
            Json(serde_json::json!(goal)).into_response()
        }
        Ok(None) => not_found(&format!("goal '{id}'")),
        Err(e) => error_response(&e),
    }
}

/// DELETE /api/v1/goals/{id}
pub async fn delete(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match state.goals.delete(&state.user_id, &id).await {
        Ok(true) => {
            broadcast_data_changed(&state.canvas_channel, GOALS_RESOURCE);
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Ok(false) => not_found(&format!("goal '{id}'")),
        Err(e) => error_response(&e),
    }
}

/// POST /api/v1/goals/{id}/activity
pub async fn link_activity(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<LinkActivityBody>,
) -> impl IntoResponse {
    match state.goals.link_activity(&state.user_id, &id, &body.shas, body.unlink).await {
        Ok(linked) => {
            broadcast_data_changed(&state.canvas_channel, GOALS_RESOURCE);
            broadcast_data_changed(&state.canvas_channel, "activity");
            Json(serde_json::json!({ "commits": linked })).into_response()
        }
        Err(e) => error_response(&e),
    }
}
