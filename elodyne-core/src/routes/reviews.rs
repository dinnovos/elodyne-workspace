// The "to review" inbox: what Elodyne or Claude is unsure about, waiting for one click.
//
//   GET  /api/v1/projects/{id}/reviews?state=open|accepted|dismissed   (default: open)
//   POST /api/v1/reviews/{id}/resolve   {"action": "accept" | "dismiss", ...}
//
// Accepting applies the decision with the real stores:
//   person_merge → merges the two people ({"swap": true} keeps the other one);
//   placement    → links the node to a goal and/or puts it in modules
//                  ({"goal_id", "module_ids"}; defaults to what was suggested);
//   question     → just closes it.
// Dismissing only closes the item; a dismissed pair of people is never suggested again.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;

use elodyne_memory::{
    find_duplicates, MemoryError, NewReview, NodePatch, RelationType, ReviewItem, ReviewKind, ReviewState,
};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

const REVIEWS_RESOURCE: &str = "reviews";
/// New person suggestions raised per import, so one messy repo can't flood the inbox.
const MAX_NEW_SUGGESTIONS_PER_RUN: usize = 20;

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

/// Closes the open "same person?" items whose people were merged or deleted since the item
/// was raised. Done whenever the inbox is read or refilled, so nobody is asked about
/// someone who no longer exists.
pub(crate) async fn close_stale_person_merges(state: &AppState, project_id: &str) -> Result<usize, MemoryError> {
    let open = state.reviews.list(&state.user_id, project_id, Some(ReviewState::Open)).await?;
    if !open.iter().any(|i| i.kind == ReviewKind::PersonMerge) {
        return Ok(0);
    }
    let people = state.people.list(&state.user_id).await?;
    let ids: Vec<&str> = people.iter().map(|p| p.id.as_str()).collect();
    let mut closed = 0;
    for item in open.iter().filter(|i| i.person_merge_is_stale(&ids)) {
        state.reviews.resolve(&state.user_id, &item.id, ReviewState::Dismissed).await?;
        closed += 1;
    }
    Ok(closed)
}

/// Raises a "same person?" item for each pair of people that look alike and was never
/// raised before (a dismissed pair stays dismissed). Returns how many were raised.
pub(crate) async fn raise_person_merge_suggestions(state: &AppState, project_id: &str) -> Result<usize, MemoryError> {
    close_stale_person_merges(state, project_id).await?;
    let people = state.people.list(&state.user_id).await?;
    let mut raised = 0;
    for c in find_duplicates(&people) {
        if raised >= MAX_NEW_SUGGESTIONS_PER_RUN {
            break;
        }
        if state.reviews.key_exists(&state.user_id, &c.key).await? {
            continue;
        }
        let name = |id: &str| people.iter().find(|p| p.id == id).map_or_else(|| id.to_string(), |p| p.name.clone());
        let (keep, merge) = (name(&c.keep_id), name(&c.merge_id));
        state.reviews.add(NewReview {
            user_id: state.user_id.clone(),
            project_id: project_id.to_string(),
            kind: ReviewKind::PersonMerge,
            title: format!("¿«{merge}» y «{keep}» son la misma persona?"),
            detail: Some(format!("Se parecen: {}. Si lo son, «{merge}» se fusiona en «{keep}» y sus commits pasan a ella.", c.reason)),
            key: Some(c.key.clone()),
            payload: serde_json::json!({
                "keep_id": c.keep_id, "merge_id": c.merge_id,
                "keep_name": keep, "merge_name": merge, "reason": c.reason,
            }),
            created_by: "agent".into(),
            created_by_name: Some("Elodyne".into()),
            agent_context: Some("Detectado al comparar los autores de git".into()),
        }).await?;
        raised += 1;
    }
    Ok(raised)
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
    if let Err(e) = close_stale_person_merges(&state, &project_id).await {
        return error_response(&e);
    }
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
    /// `person_merge`: keep the person that was going to be merged away instead.
    #[serde(default)]
    pub swap:       bool,
    /// `placement`: goal to link the node to (defaults to the suggestion).
    pub goal_id:    Option<String>,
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
        ReviewKind::PersonMerge => {
            let keep = payload_str(item, "keep_id").ok_or_else(|| invalid("item has no keep_id"))?;
            let merge = payload_str(item, "merge_id").ok_or_else(|| invalid("item has no merge_id"))?;
            let (keep, merge) = if body.swap { (merge, keep) } else { (keep, merge) };
            state.people.merge(&state.user_id, merge, keep).await.map(|_| ())
        }
        ReviewKind::Placement => {
            let node_id = payload_str(item, "node_id").ok_or_else(|| invalid("item has no node_id"))?;
            let node = state.store.get_node(node_id).await?
                .ok_or_else(|| MemoryError::NotFound(format!("node '{node_id}' no longer exists")))?;

            let goal_ref = body.goal_id.as_deref().or_else(|| payload_str(item, "suggested_goal_id"));
            let module_refs: Vec<String> = body.module_ids.clone().unwrap_or_else(|| {
                item.payload.get("suggested_module_ids")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect())
                    .unwrap_or_default()
            });
            if goal_ref.is_none() && module_refs.is_empty() {
                return Err(invalid("choose a goal or a module to place it in, or dismiss the item"));
            }

            // Resolve everything first so a bad reference changes nothing.
            let goal_id = match goal_ref {
                Some(r) => Some(state.goals.resolve_ref(&state.user_id, &item.project_id, r).await?),
                None => None,
            };
            let module_ids = state.modules
                .resolve_module_refs(&state.user_id, Some(&item.project_id), &module_refs).await?;

            if !module_ids.is_empty() {
                let mut all = node.module_ids.clone();
                for m in module_ids {
                    if !all.contains(&m) {
                        all.push(m);
                    }
                }
                state.store.update_node(&node.id, NodePatch { module_ids: Some(all), ..Default::default() }).await?;
            }
            if let Some(goal_id) = goal_id {
                state.store.create_link(&node.id, &goal_id, RelationType::ContributesTo, None).await?;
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
            // A merge or a link changes people, goals and the graph, not just the inbox.
            for resource in [REVIEWS_RESOURCE, "people", "goals", "knowledge", "activity"] {
                broadcast_data_changed(&state.canvas_channel, resource);
            }
            Json(serde_json::json!(done)).into_response()
        }
        Ok(None) => error_response(&MemoryError::Invalid("this item is already resolved".into())),
        Err(e) => error_response(&e),
    }
}
