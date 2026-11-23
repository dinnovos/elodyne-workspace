// The "to review" inbox: what Elodyne or Claude is unsure about, waiting for one click.
//
//   GET  /api/v1/projects/{id}/reviews?state=open|accepted|dismissed   (default: open)
//   POST /api/v1/reviews/{id}/resolve   {"action": "accept" | "dismiss", ...}
//
// Accepting applies the decision with the real stores:
//   placement    → puts the node in modules ({"module_ids"}; defaults to what was suggested);
//   question     → just closes it.
// Dismissing only closes the item.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{MemoryError, NodePatch, ReviewItem, ReviewKind, ReviewState};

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
    /// `placement`: modules to put the node in (defaults to the suggestion).
    pub module_ids: Option<Vec<String>>,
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
            let node_id = payload_str(item, "node_id").ok_or_else(|| invalid("item has no node_id"))?;
            let node = state.store.get_node(node_id).await?
                .ok_or_else(|| MemoryError::NotFound(format!("node '{node_id}' no longer exists")))?;

            let module_refs: Vec<String> = body.module_ids.clone().unwrap_or_else(|| {
                item.payload.get("suggested_module_ids")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect())
                    .unwrap_or_default()
            });
            if module_refs.is_empty() {
                return Err(invalid("choose a module to place it in, or dismiss the item"));
            }

            // Resolve everything first so a bad reference changes nothing.
            let module_ids = state.modules
                .resolve_module_refs(&state.user_id, Some(&item.project_id), &module_refs).await?;

            let mut all = node.module_ids.clone();
            for m in module_ids {
                if !all.contains(&m) {
                    all.push(m);
                }
            }
            state.store.update_node(&node.id, NodePatch { module_ids: Some(all), ..Default::default() }).await?;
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
            // Placing a node changes the graph, not just the inbox.
            for resource in [REVIEWS_RESOURCE, "knowledge"] {
                broadcast_data_changed(&state.canvas_channel, resource);
            }
            Json(serde_json::json!(done)).into_response()
        }
        Ok(None) => error_response(&MemoryError::Invalid("this item is already resolved".into())),
        Err(e) => error_response(&e),
    }
}
