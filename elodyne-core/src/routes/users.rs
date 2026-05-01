// REST API for the single-user profile.
//
//   GET   /api/v1/user        get current user (404 if not set up yet)
//   POST  /api/v1/user        create user (first-time setup)
//   PATCH /api/v1/user        update user (name, root_node_id, onboarding_completed)

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::Deserialize;

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct CreateBody {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateBody {
    pub name:                 Option<String>,
    pub root_node_id:         Option<String>,
    pub onboarding_completed: Option<bool>,
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

pub async fn get_user(State(state): State<AppState>) -> impl IntoResponse {
    match state.users.get().await {
        Ok(Some(user)) => Json(user).into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

pub async fn create_user(
    State(state): State<AppState>,
    Json(body): Json<CreateBody>,
) -> impl IntoResponse {
    if body.name.trim().is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "name is required" })),
        )
            .into_response();
    }

    match state.users.create(body.name.trim()).await {
        Ok(user) => (StatusCode::CREATED, Json(user)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

pub async fn update_user(
    State(state): State<AppState>,
    Json(body): Json<UpdateBody>,
) -> impl IntoResponse {
    let patch = elodyne_memory::PatchUser {
        name:                 body.name,
        root_node_id:         body.root_node_id,
        onboarding_completed: body.onboarding_completed,
    };

    match state.users.update(patch).await {
        Ok(Some(user)) => Json(user).into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}
