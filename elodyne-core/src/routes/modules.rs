// REST API for modules — free-form, many-to-many slices of a project.
//
//   GET    /api/v1/projects/{id}/modules   modules + relations (part_of / uses / related)
//   POST   /api/v1/projects/{id}/modules   create a module
//   PATCH  /api/v1/modules/{id}            rename / describe / change path globs
//   DELETE /api/v1/modules/{id}            delete (members keep existing, memberships removed)
//
// Relations between modules are ordinary knowledge links (POST /api/v1/knowledge/links with
// relation_type part_of | uses | related). Membership is set on each node / task through its
// own `module_ids` field.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{MemoryError, ModulePatch, ModulePath, NewModule};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

/// Canvas channel resource name for module changes.
const MODULES_RESOURCE: &str = "modules";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateModuleBody {
    pub title:       String,
    pub description: Option<String>,
    #[serde(default)]
    pub paths:       Vec<ModulePath>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateModuleBody {
    pub title:       Option<String>,
    pub description: Option<String>,
    pub paths:       Option<Vec<ModulePath>>,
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

/// GET /api/v1/projects/{id}/modules
pub async fn list(State(state): State<AppState>, Path(project_id): Path<String>) -> impl IntoResponse {
    match state.projects.get(&project_id).await {
        Ok(Some(_)) => {}
        Ok(None) => return not_found(&format!("project '{project_id}'")),
        Err(e) => return error_response(&e),
    }
    match state.modules.overview(&state.user_id, &project_id).await {
        Ok(overview) => (StatusCode::OK, Json(serde_json::json!(overview))).into_response(),
        Err(e) => error_response(&e),
    }
}

/// POST /api/v1/projects/{id}/modules
pub async fn create(
    State(state):     State<AppState>,
    Path(project_id): Path<String>,
    Json(body):       Json<CreateModuleBody>,
) -> impl IntoResponse {
    let input = NewModule {
        user_id:         state.user_id.clone(),
        project_id,
        title:           body.title,
        description:     body.description,
        paths:           body.paths,
        created_by:      None,
        created_by_name: None,
    };
    match state.modules.create(input).await {
        Ok(module) => {
            broadcast_data_changed(&state.canvas_channel, MODULES_RESOURCE);
            (StatusCode::CREATED, Json(serde_json::json!(module))).into_response()
        }
        Err(e) => error_response(&e),
    }
}

/// PATCH /api/v1/modules/{id}
pub async fn update(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<UpdateModuleBody>,
) -> impl IntoResponse {
    let patch = ModulePatch { title: body.title, description: body.description, paths: body.paths };
    match state.modules.update(&state.user_id, &id, patch).await {
        Ok(Some(module)) => {
            broadcast_data_changed(&state.canvas_channel, MODULES_RESOURCE);
            (StatusCode::OK, Json(serde_json::json!(module))).into_response()
        }
        Ok(None) => not_found(&format!("module '{id}'")),
        Err(e) => error_response(&e),
    }
}

/// DELETE /api/v1/modules/{id}
pub async fn delete(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match state.modules.delete(&state.user_id, &id).await {
        Ok(true) => {
            broadcast_data_changed(&state.canvas_channel, MODULES_RESOURCE);
            // Memberships changed on nodes and tasks too.
            broadcast_data_changed(&state.canvas_channel, "kanban");
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Ok(false) => not_found(&format!("module '{id}'")),
        Err(e) => error_response(&e),
    }
}
