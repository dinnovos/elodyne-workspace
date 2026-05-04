// REST API for agent learnings.
//
//   GET    /api/v1/learnings                          list (filters: scope, project_id, category)
//   POST   /api/v1/learnings                          create (accepts {id,path,name})
//   GET    /api/v1/learnings/search?q=...             full-text search
//   PATCH  /api/v1/learnings/{id}                     update
//   DELETE /api/v1/learnings/{id}                     delete
//
// Project resolution: any endpoint that takes a project reference accepts
// `project_id`, `project_path` or `project_name` (one only). Path matching
// auto-creates a `kind=code` project when no row matches; this lets agents
// save learnings in fresh repos without a setup step.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::Deserialize;

use elodyne_memory::{LearningFilter, NewAgentLearning, PatchAgentLearning};

use crate::routes::canvas::broadcast_data_changed;
use crate::routes::projects::{project_ref_from, resolve_error_response};
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Query / body shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub scope:        Option<String>,
    pub project_id:   Option<String>,
    pub project_path: Option<String>,
    pub project_name: Option<String>,
    pub category:     Option<String>,
    pub limit:        Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q:            String,
    pub project_id:   Option<String>,
    pub project_path: Option<String>,
    pub project_name: Option<String>,
    pub limit:        Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct CreateBody {
    pub content:      String,
    pub category:     String,
    pub scope:        Option<String>,
    pub project_id:   Option<String>,
    pub project_path: Option<String>,
    pub project_name: Option<String>,
    pub agent_name:   Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateBody {
    pub content:      Option<String>,
    pub category:     Option<String>,
    pub scope:        Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_optional_string")]
    pub project_id:   Option<Option<String>>,
}

fn deserialize_optional_optional_string<'de, D>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<Option<String>>::deserialize(deserializer)
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

fn store_err(e: elodyne_memory::MemoryError) -> (StatusCode, Json<serde_json::Value>) {
    match e {
        elodyne_memory::MemoryError::NotFound(msg) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": msg })),
        ),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        ),
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

pub async fn list(
    State(state): State<AppState>,
    Query(q):     Query<ListQuery>,
) -> impl IntoResponse {
    let project_id: Option<String> = match project_ref_from(
        q.project_id.as_deref(),
        q.project_path.as_deref(),
        q.project_name.as_deref(),
    ) {
        Some(r) => match state.projects.resolve(r, &state.user_id).await {
            Ok(id) => Some(id),
            Err(e) => return resolve_error_response(e).into_response(),
        },
        None => None,
    };

    let filter = LearningFilter {
        user_id:    state.user_id.clone(),
        scope:      q.scope,
        project_id,
        category:   q.category,
        limit:      q.limit,
    };

    match state.learnings.list(filter).await {
        Ok(items) => (StatusCode::OK, Json(serde_json::json!(items))).into_response(),
        Err(e)    => store_err(e).into_response(),
    }
}

pub async fn search(
    State(state): State<AppState>,
    Query(q):     Query<SearchQuery>,
) -> impl IntoResponse {
    if q.q.trim().is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "query 'q' is required" })),
        )
            .into_response();
    }

    let project_id: Option<String> = match project_ref_from(
        q.project_id.as_deref(),
        q.project_path.as_deref(),
        q.project_name.as_deref(),
    ) {
        Some(r) => match state.projects.resolve(r, &state.user_id).await {
            Ok(id) => Some(id),
            Err(e) => return resolve_error_response(e).into_response(),
        },
        None => None,
    };

    let limit = q.limit.unwrap_or(20);
    match state
        .learnings
        .search(&state.user_id, q.q.trim(), project_id.as_deref(), limit)
        .await
    {
        Ok(items) => (StatusCode::OK, Json(serde_json::json!(items))).into_response(),
        Err(e)    => store_err(e).into_response(),
    }
}

pub async fn create(
    State(state): State<AppState>,
    Json(body):   Json<CreateBody>,
) -> impl IntoResponse {
    if body.content.trim().is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "content is required" })),
        )
            .into_response();
    }

    let scope = body.scope.as_deref().unwrap_or("global").to_string();
    if scope != "global" && scope != "project" {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "scope must be 'global' or 'project'" })),
        )
            .into_response();
    }

    // Resolve project reference. Project-scoped learnings auto-create the
    // project from a path; global-scoped learnings ignore any project ref.
    let project_id: Option<String> = if scope == "project" {
        match project_ref_from(
            body.project_id.as_deref(),
            body.project_path.as_deref(),
            body.project_name.as_deref(),
        ) {
            Some(r) => match state.projects.resolve_or_auto_create(r, &state.user_id).await {
                Ok((id, created)) => {
                    if created {
                        broadcast_data_changed(&state.canvas_channel, "projects");
                    }
                    Some(id)
                }
                Err(e) => return resolve_error_response(e).into_response(),
            },
            None => return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(serde_json::json!({
                    "error": "project_id, project_path or project_name is required when scope=project",
                })),
            ).into_response(),
        }
    } else {
        None
    };

    let input = NewAgentLearning {
        user_id:    state.user_id.clone(),
        content:    body.content.trim().to_string(),
        category:   body.category,
        scope,
        project_id,
        agent_name: body.agent_name.unwrap_or_else(|| "user".to_string()),
    };

    match state.learnings.save(input).await {
        Ok(l) => {
            broadcast_data_changed(&state.canvas_channel, "learnings");
            (StatusCode::CREATED, Json(serde_json::json!(l))).into_response()
        }
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn update(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<UpdateBody>,
) -> impl IntoResponse {
    if let Some(ref s) = body.scope {
        if s != "global" && s != "project" {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(serde_json::json!({ "error": "scope must be 'global' or 'project'" })),
            )
                .into_response();
        }
    }

    let patch = PatchAgentLearning {
        content:    body.content,
        category:   body.category,
        scope:      body.scope,
        project_id: body.project_id,
    };

    match state.learnings.update(&id, &state.user_id, patch).await {
        Ok(Some(l)) => {
            broadcast_data_changed(&state.canvas_channel, "learnings");
            (StatusCode::OK, Json(serde_json::json!(l))).into_response()
        }
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("learning '{id}' not found") })),
        )
            .into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn delete(
    State(state): State<AppState>,
    Path(id):     Path<String>,
) -> impl IntoResponse {
    match state.learnings.delete(&id, &state.user_id).await {
        Ok(true) => {
            broadcast_data_changed(&state.canvas_channel, "learnings");
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("learning '{id}' not found") })),
        )
            .into_response(),
        Err(e) => store_err(e).into_response(),
    }
}
