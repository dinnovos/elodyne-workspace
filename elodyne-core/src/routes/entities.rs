// REST for the project memory, used by the app itself (agents use the MCP tools).
//
//   POST /api/v1/entities   create an entity: {"kind", "title", "summary"?, "content"?,
//                           "subtype"?, "project_id"?}. 201 with the entity, or 409 with the
//                           entities that already carry that title (nothing is duplicated).
//   PATCH /api/v1/entities/{id}   {"occurred_at"?: "YYYY-MM-DD" | RFC 3339 | null, "status"?}:
//                           the corrections the History widget offers (date a fact, close it).

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{Confirmation, CreateOutcome, EntityPatch, MemoryError, NewEntity};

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

/// Only what the app lets the user correct by hand; the rest is the agent's job.
#[allow(clippy::option_option)] // left out, null (clear) or a date, as in EntityPatch
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateBody {
    /// Present and `null` clears the date.
    #[serde(default, deserialize_with = "present")]
    pub occurred_at: Option<Option<String>>,
    pub status:      Option<String>,
}

/// Tells a field sent as `null` (`Some(None)`) from a field left out (`None`).
#[allow(clippy::option_option)]
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

fn error_response(e: &MemoryError) -> Response {
    let status = match e {
        MemoryError::Invalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        MemoryError::NotFound(_) => StatusCode::NOT_FOUND,
        _ => {
            tracing::error!(error = %e, "entity request failed");
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": "internal error" }))).into_response();
        }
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

/// PATCH /api/v1/entities/{id}
pub async fn update(State(state): State<AppState>, Path(id): Path<String>, Json(body): Json<UpdateBody>) -> impl IntoResponse {
    if body.occurred_at.is_none() && body.status.is_none() {
        return error_response(&MemoryError::Invalid("nothing to change".into()));
    }
    let patch = EntityPatch { occurred_at: body.occurred_at, status: body.status, ..Default::default() };
    match state.entities.update(&state.user_id, &id, patch).await {
        Ok(Some(entity)) => {
            broadcast_data_changed(&state.canvas_channel, "memory");
            Json(serde_json::json!(entity)).into_response()
        }
        Ok(None) => error_response(&MemoryError::NotFound(format!("entity '{id}'"))),
        Err(e) => error_response(&e),
    }
}
