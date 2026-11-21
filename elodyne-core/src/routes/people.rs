// REST API for people (attribution: who decided or did something).
//
//   GET   /api/v1/people                 every person (?project_id= → only participants)
//   POST  /api/v1/people                 create a person
//   PATCH /api/v1/people/{id}            update name / aliases / emails
//   POST  /api/v1/people/{id}/merge      merge this person into {"into": "<person id>"}
//
// Nodes and tasks reference people through `author_id`; the REST/MCP write paths accept an
// `author` reference (id, email, name/alias, or "self"/"me") resolved by `resolve_author_ref`.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{MemoryError, PersonUpsert, DEFAULT_SELF_NAME};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

/// Canvas channel resource name for people changes.
const PEOPLE_RESOURCE: &str = "people";

/// Name of the Elodyne user, used to create their own person on first use.
pub(crate) async fn self_name(state: &AppState) -> String {
    state.users.get().await.ok().flatten()
        .map(|u| u.name)
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_SELF_NAME.to_string())
}

/// Resolves an author reference to a person id (see `PersonStore::resolve_author`).
pub(crate) async fn resolve_author_ref(state: &AppState, reference: &str) -> Result<String, MemoryError> {
    let name = self_name(state).await;
    state.people.resolve_author(&state.user_id, reference, &name).await
}

/// Looks up an existing person without creating one (for filters).
pub(crate) async fn find_author_ref(state: &AppState, reference: &str) -> Result<Option<String>, MemoryError> {
    let name = self_name(state).await;
    Ok(state.people.find(&state.user_id, reference, &name).await?.map(|p| p.id))
}

/// The Elodyne user's own person id — the default author of what they create in the UI.
pub(crate) async fn self_person_id(state: &AppState) -> Result<String, MemoryError> {
    let name = self_name(state).await;
    Ok(state.people.ensure_self(&state.user_id, &name).await?.id)
}

#[derive(Debug, Deserialize)]
pub struct ListPeopleQuery {
    pub project_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreatePersonBody {
    pub name:    String,
    pub aliases: Option<Vec<String>>,
    pub emails:  Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdatePersonBody {
    pub name:    Option<String>,
    pub aliases: Option<Vec<String>>,
    pub emails:  Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergeBody {
    pub into: String,
}

fn error_response(e: &MemoryError) -> Response {
    let status = match e {
        MemoryError::Invalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        MemoryError::NotFound(_) => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(serde_json::json!({ "error": e.to_string() }))).into_response()
}

/// GET /api/v1/people
pub async fn list(State(state): State<AppState>, Query(q): Query<ListPeopleQuery>) -> impl IntoResponse {
    // Make sure the user's own person exists so the UI can always offer it.
    if let Err(e) = self_person_id(&state).await {
        return error_response(&e);
    }
    let result = match q.project_id.as_deref() {
        Some(pid) => state.people.list_for_project(&state.user_id, pid).await,
        None => state.people.list(&state.user_id).await,
    };
    match result {
        Ok(people) => (StatusCode::OK, Json(serde_json::json!(people))).into_response(),
        Err(e) => error_response(&e),
    }
}

/// POST /api/v1/people
pub async fn create(State(state): State<AppState>, Json(body): Json<CreatePersonBody>) -> impl IntoResponse {
    let input = PersonUpsert { id: None, name: Some(body.name), aliases: body.aliases, emails: body.emails };
    match state.people.upsert(&state.user_id, input).await {
        Ok(person) => {
            broadcast_data_changed(&state.canvas_channel, PEOPLE_RESOURCE);
            (StatusCode::CREATED, Json(serde_json::json!(person))).into_response()
        }
        Err(e) => error_response(&e),
    }
}

/// PATCH /api/v1/people/{id}
pub async fn update(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<UpdatePersonBody>,
) -> impl IntoResponse {
    let input = PersonUpsert { id: Some(id), name: body.name, aliases: body.aliases, emails: body.emails };
    match state.people.upsert(&state.user_id, input).await {
        Ok(person) => {
            broadcast_data_changed(&state.canvas_channel, PEOPLE_RESOURCE);
            (StatusCode::OK, Json(serde_json::json!(person))).into_response()
        }
        Err(e) => error_response(&e),
    }
}

/// POST /api/v1/people/{id}/merge
pub async fn merge(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<MergeBody>,
) -> impl IntoResponse {
    match state.people.merge(&state.user_id, &id, &body.into).await {
        Ok(person) => {
            broadcast_data_changed(&state.canvas_channel, PEOPLE_RESOURCE);
            // Authorship moved on nodes and tasks too.
            broadcast_data_changed(&state.canvas_channel, "knowledge");
            broadcast_data_changed(&state.canvas_channel, "kanban");
            (StatusCode::OK, Json(serde_json::json!(person))).into_response()
        }
        Err(e) => error_response(&e),
    }
}
