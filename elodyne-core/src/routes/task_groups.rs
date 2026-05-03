// Task group REST endpoints.
//
//   GET    /api/v1/task-groups                                    list groups (?project_id=&limit=&offset=)
//   POST   /api/v1/task-groups                                    create group
//   GET    /api/v1/task-groups/:id                                get group (includes tasks)
//   PATCH  /api/v1/task-groups/:id                                update group title/position
//   DELETE /api/v1/task-groups/:id                                delete group + all tasks
//   POST   /api/v1/task-groups/:id/reorder                        reorder tasks within group
//   POST   /api/v1/task-groups/:id/tasks                          create task in group
//   PATCH  /api/v1/task-groups/:id/tasks/:task_id                 update task
//   DELETE /api/v1/task-groups/:id/tasks/:task_id                 delete task
//   POST   /api/v1/task-groups/:id/tasks/:task_id/move            move task (change status)
//   POST   /api/v1/task-groups/:id/tasks/:task_id/transfer        move task to different group

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::Deserialize;

use elodyne_memory::{NewTask, NewTaskGroup, PatchTask, PatchTaskGroup, TaskGroup};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

fn internal_error(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": msg.to_string() })))
}

fn bad_request(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg.to_string() })))
}

fn not_found(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": msg.to_string() })))
}

/// Serialize a group for API responses, omitting the internal user_id field.
fn group_to_json(g: TaskGroup) -> serde_json::Value {
    serde_json::json!({
        "id":         g.id,
        "project_id": g.project_id,
        "title":      g.title,
        "position":   g.position,
        "tasks":      g.tasks,
        "created_at": g.created_at,
        "updated_at": g.updated_at,
    })
}

// ---------------------------------------------------------------------------
// Request types
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListGroupsQuery {
    pub project_id: Option<String>,
    pub limit:      Option<u32>,
    pub offset:     Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct CreateGroupBody {
    pub project_id: Option<String>,
    pub title:      String,
    pub position:   Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateGroupBody {
    pub title:    Option<String>,
    pub position: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateTaskBody {
    pub title:           String,
    pub description:     Option<String>,
    pub status:          Option<String>,
    pub priority:        Option<String>,
    pub due_date:        Option<String>,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTaskBody {
    pub title:       Option<String>,
    pub description: Option<Option<String>>,
    pub status:      Option<String>,
    pub priority:    Option<Option<String>>,
    pub due_date:    Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
pub struct MoveTaskBody {
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct TransferTaskBody {
    pub to_group_id: String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderTasksBody {
    pub task_ids: Vec<String>,
}

// ---------------------------------------------------------------------------
// Group handlers
// ---------------------------------------------------------------------------

pub async fn list_groups(
    State(state): State<AppState>,
    Query(q):     Query<ListGroupsQuery>,
) -> impl IntoResponse {
    let limit  = q.limit.map(|v| v as usize);
    let offset = q.offset.map(|v| v as usize);

    match state.task_groups.list_groups_paged(&state.user_id, q.project_id.as_deref(), limit, offset).await {
        Ok(groups) => {
            let count = groups.len();
            let serialized: Vec<_> = groups.into_iter().map(group_to_json).collect();
            (StatusCode::OK, Json(serde_json::json!({ "groups": serialized, "count": count }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

pub async fn get_group(
    State(state): State<AppState>,
    Path(id):     Path<String>,
) -> impl IntoResponse {
    match state.task_groups.get_group(&id, &state.user_id).await {
        Ok(Some(g)) => (StatusCode::OK, Json(group_to_json(g))).into_response(),
        Ok(None)    => not_found(format!("group '{id}' not found")).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)      => internal_error(e).into_response(),
    }
}

pub async fn create_group(
    State(state): State<AppState>,
    Json(body):   Json<CreateGroupBody>,
) -> impl IntoResponse {
    if body.title.trim().is_empty() {
        return bad_request("title is required").into_response();
    }

    let input = NewTaskGroup {
        user_id:    state.user_id.clone(),
        project_id: body.project_id,
        title:      body.title,
        position:   body.position,
    };

    match state.task_groups.create_group(input).await {
        Ok(g) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:groups");
            (StatusCode::CREATED, Json(group_to_json(g))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

pub async fn update_group(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<UpdateGroupBody>,
) -> impl IntoResponse {
    let patch = PatchTaskGroup {
        title:    body.title,
        position: body.position,
    };

    match state.task_groups.update_group(&id, &state.user_id, patch).await {
        Ok(Some(g)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:groups");
            (StatusCode::OK, Json(group_to_json(g))).into_response()
        }
        Ok(None) => not_found(format!("group '{id}' not found")).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)   => internal_error(e).into_response(),
    }
}

pub async fn delete_group(
    State(state): State<AppState>,
    Path(id):     Path<String>,
) -> impl IntoResponse {
    match state.task_groups.delete_group(&id, &state.user_id).await {
        Ok(true)  => {
            broadcast_data_changed(&state.canvas_channel, "kanban:groups");
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => not_found(format!("group '{id}' not found")).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)    => internal_error(e).into_response(),
    }
}

pub async fn reorder_tasks(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<ReorderTasksBody>,
) -> impl IntoResponse {
    match state.task_groups.reorder_tasks(&id, &state.user_id, body.task_ids).await {
        Ok(Some(g)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:tasks");
            (StatusCode::OK, Json(group_to_json(g))).into_response()
        }
        Ok(None)  => not_found(format!("group '{id}' not found")).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)    => internal_error(e).into_response(),
    }
}

// ---------------------------------------------------------------------------
// Task handlers
// ---------------------------------------------------------------------------

pub async fn create_task(
    State(state):   State<AppState>,
    Path(group_id): Path<String>,
    Json(body):     Json<CreateTaskBody>,
) -> impl IntoResponse {
    if body.title.trim().is_empty() {
        return bad_request("title is required").into_response();
    }

    let input = NewTask {
        title:           body.title,
        description:     body.description,
        status:          body.status,
        priority:        body.priority,
        due_date:        body.due_date,
        created_by_name: body.created_by_name,
        agent_context:   body.agent_context,
    };

    match state.task_groups.create_task(&group_id, &state.user_id, input).await {
        Ok(t) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:tasks");
            (StatusCode::CREATED, Json(serde_json::json!(t))).into_response()
        }
        Err(e) if e.to_string().contains("not found") => not_found("group not found").into_response(),
        Err(e) if e.to_string().contains("invalid id") || e.to_string().contains("invalid") => bad_request(e).into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

pub async fn update_task(
    State(state):              State<AppState>,
    Path((group_id, task_id)): Path<(String, String)>,
    Json(body):                Json<UpdateTaskBody>,
) -> impl IntoResponse {
    let patch = PatchTask {
        title:       body.title,
        description: body.description,
        status:      body.status,
        priority:    body.priority,
        due_date:    body.due_date,
    };

    match state.task_groups.update_task(&group_id, &task_id, &state.user_id, patch).await {
        Ok(Some(t)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:tasks");
            (StatusCode::OK, Json(serde_json::json!(t))).into_response()
        }
        Ok(None) => not_found(format!("task '{task_id}' not found in group '{group_id}'")).into_response(),
        Err(e) if e.to_string().contains("invalid id") || e.to_string().contains("invalid") => bad_request(e).into_response(),
        Err(e)   => internal_error(e).into_response(),
    }
}

pub async fn delete_task(
    State(state):              State<AppState>,
    Path((group_id, task_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match state.task_groups.delete_task(&group_id, &task_id, &state.user_id).await {
        Ok(true)  => {
            broadcast_data_changed(&state.canvas_channel, "kanban:tasks");
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => not_found(format!("task '{task_id}' not found in group '{group_id}'")).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)    => internal_error(e).into_response(),
    }
}

pub async fn move_task(
    State(state):              State<AppState>,
    Path((group_id, task_id)): Path<(String, String)>,
    Json(body):                Json<MoveTaskBody>,
) -> impl IntoResponse {
    let valid = ["todo", "doing", "done"];
    if !valid.contains(&body.status.as_str()) {
        return bad_request("status must be todo, doing or done").into_response();
    }

    let patch = PatchTask {
        status: Some(body.status),
        ..Default::default()
    };

    match state.task_groups.update_task(&group_id, &task_id, &state.user_id, patch).await {
        Ok(Some(t)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:tasks");
            (StatusCode::OK, Json(serde_json::json!(t))).into_response()
        }
        Ok(None) => not_found(format!("task '{task_id}' not found in group '{group_id}'")).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)   => internal_error(e).into_response(),
    }
}

pub async fn transfer_task(
    State(state):              State<AppState>,
    Path((group_id, task_id)): Path<(String, String)>,
    Json(body):                Json<TransferTaskBody>,
) -> impl IntoResponse {
    match state.task_groups.transfer_task(&group_id, &task_id, &body.to_group_id, &state.user_id).await {
        Ok(Some(t)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban:tasks");
            (StatusCode::OK, Json(serde_json::json!(t))).into_response()
        }
        Ok(None) => not_found(format!("task '{task_id}' not found in group '{group_id}'")).into_response(),
        Err(e) if e.to_string().contains("not found") => not_found(e).into_response(),
        Err(e) if e.to_string().contains("invalid id") => bad_request(e).into_response(),
        Err(e)   => internal_error(e).into_response(),
    }
}
