use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use elodyne_memory::{NewKanbanTask, PatchKanbanTask};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct CreateTaskBody {
    pub project_id:  Option<String>,
    pub title:       String,
    pub description: Option<String>,
    pub priority:    Option<String>,
    pub status:      Option<String>,
    pub due_date:    Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTaskBody {
    pub title:       Option<String>,
    pub description: Option<Option<String>>,
    pub priority:    Option<Option<String>>,
    pub status:      Option<String>,
    pub due_date:    Option<Option<String>>,
    pub project_id:  Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
pub struct MoveTaskBody {
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderItem {
    pub id:       String,
    pub position: i64,
    pub status:   String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderBody {
    pub items: Vec<ReorderItem>,
}

// ---------------------------------------------------------------------------
// Error helper
// ---------------------------------------------------------------------------

fn store_err(e: elodyne_memory::MemoryError) -> impl IntoResponse {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": e.to_string() })),
    )
}

// ---------------------------------------------------------------------------
// Task handlers
// ---------------------------------------------------------------------------

pub async fn list_tasks(State(state): State<AppState>) -> impl IntoResponse {
    match state.kanban.list_tasks(&state.user_id).await {
        Ok(tasks) => (StatusCode::OK, Json(serde_json::json!(tasks))).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn create_task(
    State(state): State<AppState>,
    Json(body): Json<CreateTaskBody>,
) -> impl IntoResponse {
    if body.title.trim().is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "title is required" })),
        )
            .into_response();
    }

    let input = NewKanbanTask {
        user_id:       state.user_id.clone(),
        project_id:    body.project_id,
        title:         body.title.trim().to_string(),
        description:   body.description,
        priority:      body.priority,
        status:        body.status,
        due_date:      body.due_date,
        created_by:      None,
        created_by_name: None,
        agent_context:   None,
    };

    match state.kanban.create_task(input).await {
        Ok(t) => (StatusCode::CREATED, Json(serde_json::json!(t))).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn update_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<UpdateTaskBody>,
) -> impl IntoResponse {
    let patch = PatchKanbanTask {
        title:       body.title.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        description: body.description,
        priority:    body.priority,
        status:      body.status,
        due_date:    body.due_date,
        project_id:  body.project_id,
    };

    match state.kanban.update_task(&id, patch).await {
        Ok(t) => (StatusCode::OK, Json(serde_json::json!(t))).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn move_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<MoveTaskBody>,
) -> impl IntoResponse {
    let valid = ["todo", "doing", "done"];
    if !valid.contains(&body.status.as_str()) {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "status must be todo, doing or done" })),
        )
            .into_response();
    }

    match state.kanban.move_task(&id, &body.status).await {
        Ok(t) => (StatusCode::OK, Json(serde_json::json!(t))).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn reorder_tasks(
    State(state): State<AppState>,
    Json(body): Json<ReorderBody>,
) -> impl IntoResponse {
    if body.items.is_empty() {
        return StatusCode::NO_CONTENT.into_response();
    }

    let items: Vec<(String, i64, String)> = body.items
        .into_iter()
        .map(|i| (i.id, i.position, i.status))
        .collect();

    match state.kanban.reorder_tasks(&items).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn delete_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.kanban.delete_task(&id).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => store_err(e).into_response(),
    }
}
