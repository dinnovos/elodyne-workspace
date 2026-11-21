// Kanban task routes — backed by knowledge_node WHERE node_type='task'.
//
//   GET    /api/v1/tasks              list tasks (with filters)
//   POST   /api/v1/tasks              create task
//   GET    /api/v1/tasks/tags         list all tags used by this user's tasks
//   POST   /api/v1/tasks/reorder      bulk reorder
//   GET    /api/v1/tasks/{id}         get single task
//   PATCH  /api/v1/tasks/{id}         update task
//   DELETE /api/v1/tasks/{id}         delete task
//   POST   /api/v1/tasks/{id}/move    move to a different status column

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use elodyne_memory::{NewKanbanTask, PatchKanbanTask, TaskFilter};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
pub struct ListTasksQuery {
    pub project_id:  Option<String>,
    pub task_status: Option<String>,
    pub priority:    Option<String>,
    /// Comma-separated tag list: "backend,urgent"
    pub tags:        Option<String>,
    /// Only tasks belonging to this module (`knowledge_node:<uuid>`).
    pub module_id:   Option<String>,
    /// Only tasks authored by this person (`knowledge_node:<uuid>`).
    pub author_id:   Option<String>,
    pub limit:       Option<usize>,
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct CreateTaskBody {
    pub project_id:  Option<String>,
    pub title:       String,
    pub description: Option<String>,
    #[serde(default)]
    pub tags:        Vec<String>,
    pub priority:    Option<String>,
    pub task_status: Option<String>,
    pub due_date:    Option<String>,
    pub created_by:      Option<String>,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
    /// Modules of the task's project, by id or name.
    #[serde(default)]
    pub module_ids:      Vec<String>,
    /// Who does / owns it: person id, email, name or "self". Defaults to the user.
    pub author:          Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTaskBody {
    pub title:       Option<String>,
    pub description: Option<Option<String>>,
    pub tags:        Option<Vec<String>>,
    pub priority:    Option<Option<String>>,
    pub task_status: Option<String>,
    pub due_date:    Option<Option<String>>,
    pub project_id:  Option<Option<String>>,
    /// Replaces the task's modules (ids or names of modules in the task's project).
    pub module_ids:  Option<Vec<String>>,
    /// Person reference; `null` clears the author.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub author:      Option<Option<String>>,
}

/// Distinguishes an absent field (`None`) from an explicit `null` (`Some(None)`).
fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}


#[derive(Debug, Deserialize)]
pub struct MoveTaskBody {
    pub task_status: String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderItem {
    pub id:          String,
    pub position:    i64,
    pub task_status: String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderBody {
    pub items: Vec<ReorderItem>,
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

fn bad_request(msg: impl ToString) -> impl IntoResponse {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

fn unprocessable(msg: impl ToString) -> impl IntoResponse {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

fn store_err(e: elodyne_memory::MemoryError) -> impl IntoResponse {
    let msg = e.to_string();
    // Validation errors (from store) bubble up as 422.
    if msg.contains("invalid") || msg.contains("too ") || msg.contains("must not") {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": msg })),
        ).into_response();
    }
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": msg })),
    ).into_response()
}

fn not_found() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "task not found" })))
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

pub async fn list_tasks(
    State(state): State<AppState>,
    Query(q): Query<ListTasksQuery>,
) -> impl IntoResponse {
    let tags: Vec<String> = q.tags
        .as_deref()
        .map(|s| s.split(',').map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect())
        .unwrap_or_default();

    let filter = TaskFilter {
        project_id:  q.project_id.as_deref(),
        task_status: q.task_status.as_deref(),
        priority:    q.priority.as_deref(),
        tags:        if tags.is_empty() { None } else { Some(&tags) },
        module_id:   q.module_id.as_deref(),
        author_id:   q.author_id.as_deref(),
        limit:       q.limit,
    };
    match state.tasks.list_tasks_filtered(&state.user_id, filter).await {
        Ok(tasks) => (StatusCode::OK, Json(serde_json::json!(tasks))).into_response(),
        Err(e)    => store_err(e).into_response(),
    }
}

pub async fn get_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.tasks.get_task(&id, &state.user_id).await {
        Err(e)            => store_err(e).into_response(),
        Ok(None)          => not_found().into_response(),
        Ok(Some(task))    => (StatusCode::OK, Json(serde_json::json!(task))).into_response(),
    }
}

pub async fn create_task(
    State(state): State<AppState>,
    Json(body): Json<CreateTaskBody>,
) -> impl IntoResponse {
    if body.title.trim().is_empty() {
        return unprocessable("title is required").into_response();
    }

    let module_ids = match state.modules
        .resolve_module_refs(&state.user_id, body.project_id.as_deref(), &body.module_ids)
        .await
    {
        Ok(ids) => ids,
        Err(e) => return unprocessable(&e.to_string()).into_response(),
    };
    let author_id = match body.author.as_deref() {
        Some(reference) => crate::routes::people::resolve_author_ref(&state, reference).await,
        None => crate::routes::people::self_person_id(&state).await,
    };
    let author_id = match author_id {
        Ok(id) => Some(id),
        Err(e) => return unprocessable(&e.to_string()).into_response(),
    };

    let input = NewKanbanTask {
        user_id:         state.user_id.clone(),
        project_id:      body.project_id,
        title:           body.title.trim().to_string(),
        description:     body.description,
        tags:            body.tags,
        task_status:     body.task_status,
        priority:        body.priority,
        due_date:        body.due_date,
        module_ids,
        author_id,
        created_by:      body.created_by,
        created_by_name: body.created_by_name,
        agent_context:   body.agent_context,
    };

    match state.tasks.create_task(input).await {
        Ok(t)  => {
            broadcast_data_changed(&state.canvas_channel, "kanban");
            (StatusCode::CREATED, Json(serde_json::json!(t))).into_response()
        }
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn update_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<UpdateTaskBody>,
) -> impl IntoResponse {
    let module_ids = match body.module_ids {
        None => None,
        Some(refs) => {
            let project_id = match &body.project_id {
                Some(new_project) => new_project.clone(),
                None => match state.tasks.get_task(&id, &state.user_id).await {
                    Ok(Some(task)) => task.project_id,
                    Ok(None)       => return not_found().into_response(),
                    Err(e)         => return store_err(e).into_response(),
                },
            };
            match state.modules.resolve_module_refs(&state.user_id, project_id.as_deref(), &refs).await {
                Ok(ids) => Some(ids),
                Err(e)  => return unprocessable(&e.to_string()).into_response(),
            }
        }
    };

    let author_id = match body.author {
        None => None,
        Some(None) => Some(None),
        Some(Some(reference)) => match crate::routes::people::resolve_author_ref(&state, &reference).await {
            Ok(id) => Some(Some(id)),
            Err(e) => return unprocessable(&e.to_string()).into_response(),
        },
    };

    let patch = PatchKanbanTask {
        title:       body.title.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        description: body.description,
        tags:        body.tags,
        task_status: body.task_status,
        priority:    body.priority,
        due_date:    body.due_date,
        project_id:  body.project_id,
        module_ids,
        author_id,
    };

    match state.tasks.update_task(&id, &state.user_id, patch).await {
        Err(e)         => store_err(e).into_response(),
        Ok(None)       => not_found().into_response(),
        Ok(Some(task)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban");
            (StatusCode::OK, Json(serde_json::json!(task))).into_response()
        }
    }
}

pub async fn move_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<MoveTaskBody>,
) -> impl IntoResponse {
    let valid = ["todo", "doing", "done"];
    if !valid.contains(&body.task_status.as_str()) {
        return bad_request("task_status must be todo, doing or done").into_response();
    }

    match state.tasks.move_task(&id, &state.user_id, &body.task_status).await {
        Err(e)         => store_err(e).into_response(),
        Ok(None)       => not_found().into_response(),
        Ok(Some(task)) => {
            broadcast_data_changed(&state.canvas_channel, "kanban");
            (StatusCode::OK, Json(serde_json::json!(task))).into_response()
        }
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
        .map(|i| (i.id, i.position, i.task_status))
        .collect();

    match state.tasks.reorder_tasks(&state.user_id, &items).await {
        Ok(())  => {
            broadcast_data_changed(&state.canvas_channel, "kanban");
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e)  => store_err(e).into_response(),
    }
}

pub async fn delete_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.tasks.delete_task(&id, &state.user_id).await {
        Err(e)    => store_err(e).into_response(),
        Ok(false) => not_found().into_response(),
        Ok(true)  => {
            broadcast_data_changed(&state.canvas_channel, "kanban");
            StatusCode::NO_CONTENT.into_response()
        }
    }
}

pub async fn list_tags(State(state): State<AppState>) -> impl IntoResponse {
    match state.tasks.list_tags(&state.user_id).await {
        Ok(tags) => (StatusCode::OK, Json(serde_json::json!({ "tags": tags }))).into_response(),
        Err(e)   => store_err(e).into_response(),
    }
}
