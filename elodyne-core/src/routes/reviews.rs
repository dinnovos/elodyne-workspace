// The "to review" inbox: what Elodyne or Claude is unsure about, waiting for one click.
//
//   GET  /api/v1/projects/{id}/reviews?state=open|accepted|dismissed   (default: open)
//   POST /api/v1/reviews/{id}/resolve   {"action": "accept" | "dismiss", ...}
//
// Accepting applies the decision with the real stores:
//   placement    → connects the entity to components ({"component_ids"}; defaults to the suggestion);
//   question     → just closes it.
// Dismissing only closes the item.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{Confirmation, MemoryError, NewRelation, ReviewItem, ReviewKind, ReviewState, KIND_COMMIT};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

const REVIEWS_RESOURCE: &str = "reviews";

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

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub state: Option<String>,
}

/// GET /api/v1/projects/{id}/reviews
pub async fn list(
    State(state):     State<AppState>,
    Path(project_id): Path<String>,
    Query(q):         Query<ListQuery>,
) -> impl IntoResponse {
    match state.projects.get(&project_id).await {
        Ok(Some(_)) => {}
        Ok(None) => return not_found(&format!("project '{project_id}'")),
        Err(e) => return error_response(&e),
    }
    let wanted = match q.state.as_deref() {
        None => Some(ReviewState::Open),
        Some("all") => None,
        Some(s) => match ReviewState::parse(s) {
            Some(parsed) => Some(parsed),
            None => return error_response(&MemoryError::Invalid(
                format!("invalid state '{s}'; valid: open, accepted, dismissed, all"),
            )),
        },
    };
    match state.reviews.list(&state.user_id, &project_id, wanted).await {
        Ok(items) => Json(serde_json::json!(items)).into_response(),
        Err(e) => error_response(&e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolveBody {
    /// "accept" or "dismiss".
    pub action:     String,
    /// `placement`: components to connect the entity to (defaults to the suggestion).
    pub component_ids: Option<Vec<String>>,
}

fn payload_str<'a>(item: &'a ReviewItem, field: &str) -> Option<&'a str> {
    item.payload.get(field).and_then(|v| v.as_str()).filter(|s| !s.is_empty())
}

/// Applies an accepted item with the real stores.
async fn apply_accept(state: &AppState, item: &ReviewItem, body: &ResolveBody) -> Result<(), MemoryError> {
    let invalid = |msg: &str| MemoryError::Invalid(msg.to_string());
    match item.kind {
        ReviewKind::Question => Ok(()),
        ReviewKind::Placement => {
            let entity_id = payload_str(item, "entity_id").ok_or_else(|| invalid("item has no entity_id"))?;
            let entity = state.entities.get(&state.user_id, entity_id).await?
                .ok_or_else(|| MemoryError::NotFound(format!("'{entity_id}' no longer exists")))?;
            let refs: Vec<String> = body.component_ids.clone().unwrap_or_else(|| {
                item.payload.get("suggested_component_ids")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect())
                    .unwrap_or_default()
            });
            if refs.is_empty() {
                return Err(invalid("choose a component to connect it to, or dismiss the item"));
            }
            // Resolve everything first so a bad reference changes nothing.
            let component_ids = state.components.resolve_refs(&state.user_id, &item.project_id, &refs).await?;
            // `affects` when the catalog allows it for this kind, otherwise a loose `related_to`.
            let affects = state.entities.catalog().relation_type("affects").await?
                .is_some_and(|rt| rt.allows(&entity.kind, "component") && entity.kind != KIND_COMMIT);
            for component in component_ids {
                state.entities.add_relation(NewRelation {
                    user_id: state.user_id.clone(),
                    from: entity.id.clone(),
                    to: component,
                    relation: if affects { "affects" } else { "related_to" }.to_string(),
                    asserted_by: "user".to_string(),
                    asserted_by_name: None,
                    confirmation: Confirmation::Confirmed,
                    note: None,
                }).await?;
            }
            Ok(())
        }
    }
}

/// POST /api/v1/reviews/{id}/resolve
pub async fn resolve(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<ResolveBody>,
) -> impl IntoResponse {
    let item = match state.reviews.get(&state.user_id, &id).await {
        Ok(Some(i)) => i,
        Ok(None) => return not_found(&format!("review '{id}'")),
        Err(e) => return error_response(&e),
    };
    if item.state != ReviewState::Open {
        return error_response(&MemoryError::Invalid("this item is already resolved".into()));
    }
    let new_state = match body.action.as_str() {
        "accept" => ReviewState::Accepted,
        "dismiss" => ReviewState::Dismissed,
        other => return error_response(&MemoryError::Invalid(format!("invalid action '{other}'; use accept or dismiss"))),
    };
    if new_state == ReviewState::Accepted {
        if let Err(e) = apply_accept(&state, &item, &body).await {
            return error_response(&e);
        }
    }
    match state.reviews.resolve(&state.user_id, &item.id, new_state).await {
        Ok(Some(done)) => {
            // Placing an entity changes the memory, not just the inbox.
            for resource in [REVIEWS_RESOURCE, "memory"] {
                broadcast_data_changed(&state.canvas_channel, resource);
            }
            Json(serde_json::json!(done)).into_response()
        }
        Ok(None) => error_response(&MemoryError::Invalid("this item is already resolved".into())),
        Err(e) => error_response(&e),
    }
}
