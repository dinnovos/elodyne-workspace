// REST for the project memory, used by the app itself (agents use the MCP tools).
//
//   POST /api/v1/entities   create an entity: {"kind", "title", "summary"?, "content"?,
//                           "subtype"?, "project_id"?}. 201 with the entity, or 409 with the
//                           entities that already carry that title (nothing is duplicated).

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{Confirmation, CreateOutcome, MemoryError, NewEntity};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateBody {
    pub kind:       String,
    pub title:      String,
    #[serde(default)]
    pub summary:    String,
    pub content:    Option<String>,
    pub subtype:    Option<String>,
    pub project_id: Option<String>,
}

fn error_response(e: &MemoryError) -> Response {
    let status = match e {
        MemoryError::Invalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        MemoryError::NotFound(_) => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(serde_json::json!({ "error": e.to_string() }))).into_response()
}

/// POST /api/v1/entities — something the user saved by hand.
pub async fn create(State(state): State<AppState>, Json(body): Json<CreateBody>) -> impl IntoResponse {
    if let Some(pid) = &body.project_id {
        match state.projects.get(pid).await {
            Ok(Some(_)) => {}
            Ok(None) => return error_response(&MemoryError::NotFound(format!("project '{pid}'"))),
            Err(e) => return error_response(&e),
        }
    }
    let new = NewEntity {
        user_id: state.user_id.clone(),
        project_id: body.project_id,
        kind: body.kind,
        subtype: body.subtype,
        title: body.title,
        summary: body.summary,
        content: body.content,
        status: None,
        confirmation: Confirmation::Confirmed,
        occurred_at: None,
        origin: serde_json::json!({ "kind": "app" }),
        fields: serde_json::json!({}),
        created_by: "user".to_string(),
        created_by_name: None,
        agent_context: None,
    };
    match state.entities.create(new, false).await {
        Ok(CreateOutcome::Created(entity)) => {
            broadcast_data_changed(&state.canvas_channel, "memory");
            (StatusCode::CREATED, Json(serde_json::json!(entity))).into_response()
        }
        Ok(CreateOutcome::Similar(existing)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "something with that title already exists", "existing": existing })),
        ).into_response(),
        Err(e) => error_response(&e),
    }
}
