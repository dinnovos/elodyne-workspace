// The "to review" inbox: what Elodyne or Claude is unsure about, waiting for one click.
//
//   GET  /api/v1/projects/{id}/reviews?state=open|accepted|dismissed|all   (default: open)
//        → { items: [item + its entity + the suggested components], components: [the project's] }
//   GET  /api/v1/projects/{id}/reviews/count   → { open: n }
//   POST /api/v1/reviews/{id}/resolve   {"action": "accept" | "dismiss", "component_ids"?}
//
// Accepting applies the decision with the real stores:
//   placement    → confirms the entity when it was saved as a doubt, together with the links Claude
//                  left as suggestions, and connects it to components ({"component_ids"}; defaults
//                  to the suggestion);
//   question     → just closes it.
// Dismissing closes the item; a doubtful entity it was about is archived and its suggested links
// are removed.
//
// The item is claimed first and its decision applied after: when the app and an agent resolve the
// same item at once, only one of them gets it. If applying fails, the item is opened again.

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    Confirmation, Entity, EntityPatch, MemoryError, NewRelation, ReviewItem, ReviewKind, ReviewState, KIND_COMMIT,
};

use crate::routes::canvas::broadcast_data_changed;
use crate::routes::history::light;
use crate::state::AppState;

const REVIEWS_RESOURCE: &str = "reviews";

fn error_response(e: &MemoryError) -> Response {
    let status = match e {
        MemoryError::Invalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        MemoryError::NotFound(_) => StatusCode::NOT_FOUND,
        _ => {
            tracing::error!(error = %e, "review request failed");
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": "internal error" }))).into_response();
        }
    };
    (status, Json(serde_json::json!({ "error": e.to_string() }))).into_response()
}

fn not_found(what: &str) -> Response {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": format!("{what} not found") }))).into_response()
}

async fn ensure_project(state: &AppState, project_id: &str) -> Option<Response> {
    match state.projects.get(project_id).await {
        Ok(Some(_)) => None,
        Ok(None) => Some(not_found(&format!("project '{project_id}'"))),
        Err(e) => Some(error_response(&e)),
    }
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub state: Option<String>,
}

#[derive(Debug, Serialize)]
struct ComponentRef {
    id:      String,
    title:   String,
    subtype: String,
}

/// An item with what the card needs to explain itself, so the app asks once, not once per item.
#[derive(Debug, Serialize)]
struct ReviewView {
    #[serde(flatten)]
    item:                 ReviewItem,
    /// What the item is about, without its full text. `None` when it no longer exists.
    entity:               Option<Entity>,
    suggested_components: Vec<ComponentRef>,
    /// Why it cannot be accepted as it is: `gone` (the entity was deleted) or `confirmed` (it was
    /// confirmed elsewhere, so there is nothing left to decide).
    stale:                Option<&'static str>,
}

fn payload_str<'a>(item: &'a ReviewItem, field: &str) -> Option<&'a str> {
    item.payload.get(field).and_then(|v| v.as_str()).filter(|s| !s.is_empty())
}

fn suggested_component_ids(item: &ReviewItem) -> Vec<String> {
    item.payload.get("suggested_component_ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// GET /api/v1/projects/{id}/reviews
pub async fn list(
    State(state):     State<AppState>,
    Path(project_id): Path<String>,
    Query(q):         Query<ListQuery>,
) -> impl IntoResponse {
    if let Some(resp) = ensure_project(&state, &project_id).await {
        return resp;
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
    let uid = &state.user_id;
    let items = match state.reviews.list(uid, &project_id, wanted).await {
        Ok(items) => items,
        Err(e) => return error_response(&e),
    };

    // Everything the cards need, in two reads: the entities they are about and the components.
    let entity_ids: Vec<String> = items.iter()
        .filter_map(|i| payload_str(i, "entity_id"))
        .filter_map(|r| r.strip_prefix("entity:")).map(str::to_string).collect();
    let entities: HashMap<String, Entity> = match state.entities.entities_by_ids(uid, &entity_ids).await {
        Ok(list) => list.into_iter().map(|e| (e.id.clone(), e)).collect(),
        Err(e) => return error_response(&e),
    };
    let components = match state.components.list(uid, &project_id).await {
        Ok(list) => list,
        Err(e) => return error_response(&e),
    };

    let views: Vec<ReviewView> = items.into_iter().map(|item| {
        let entity = payload_str(&item, "entity_id").and_then(|id| entities.get(id)).cloned();
        let stale = if item.state != ReviewState::Open || item.kind != ReviewKind::Placement {
            None
        } else {
            match &entity {
                None => Some("gone"),
                Some(e) if e.confirmation != Confirmation::Suggested.as_str() => Some("confirmed"),
                Some(_) => None,
            }
        };
        let suggested_components = suggested_component_ids(&item).iter()
            .filter_map(|id| components.iter().find(|c| &c.id == id))
            .map(|c| ComponentRef { id: c.id.clone(), title: c.title.clone(), subtype: c.subtype.clone() })
            .collect();
        ReviewView { item, entity: entity.map(light), suggested_components, stale }
    }).collect();

    let components: Vec<ComponentRef> = components.into_iter()
        .map(|c| ComponentRef { id: c.id, title: c.title, subtype: c.subtype }).collect();
    Json(serde_json::json!({ "items": views, "components": components })).into_response()
}

/// GET /api/v1/projects/{id}/reviews/count
pub async fn count(State(state): State<AppState>, Path(project_id): Path<String>) -> impl IntoResponse {
    if let Some(resp) = ensure_project(&state, &project_id).await {
        return resp;
    }
    match state.reviews.count_open(&state.user_id, &project_id).await {
        Ok(open) => Json(serde_json::json!({ "open": open })).into_response(),
        Err(e) => error_response(&e),
    }
}

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolveBody {
    /// "accept" or "dismiss".
    pub action:     String,
    /// `placement`: components to connect the entity to (defaults to the suggestion).
    pub component_ids: Option<Vec<String>>,
}

/// What resolving an item does, shared by the app and the `review_resolve` tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewAction {
    Accept,
    Dismiss,
}

impl ReviewAction {
    pub fn parse(s: &str) -> Result<Self, MemoryError> {
        match s {
            "accept" => Ok(Self::Accept),
            "dismiss" => Ok(Self::Dismiss),
            other => Err(MemoryError::Invalid(format!("invalid action '{other}'; use accept or dismiss"))),
        }
    }
}

/// The relations an entity itself left as suggestions: the links Claude attached when saving it
/// with a doubt. (Other entities' suggestions pointing at it are theirs to settle.)
async fn own_suggested_relations(state: &AppState, entity_id: &str) -> Result<Vec<String>, MemoryError> {
    Ok(state.entities.relations_of(&state.user_id, entity_id).await?.into_iter()
        .filter(|r| r.from_ref == entity_id && r.confirmation == Confirmation::Suggested.as_str())
        .map(|r| r.id).collect())
}

/// Applies an accepted placement: the entity becomes confirmed (it was saved as a doubt) along
/// with the links it was saved with, and is connected to the chosen components (by default the
/// suggested ones).
async fn apply_accept(state: &AppState, item: &ReviewItem, component_refs: Option<Vec<String>>) -> Result<(), MemoryError> {
    let invalid = |msg: &str| MemoryError::Invalid(msg.to_string());
    match item.kind {
        ReviewKind::Question => Ok(()),
        ReviewKind::Placement => {
            let entity_id = payload_str(item, "entity_id").ok_or_else(|| invalid("item has no entity_id"))?;
            let entity = state.entities.get(&state.user_id, entity_id).await?
                .ok_or_else(|| MemoryError::NotFound(format!("'{entity_id}' no longer exists")))?;
            let refs: Vec<String> = component_refs.unwrap_or_else(|| suggested_component_ids(item));
            let doubtful = entity.confirmation == Confirmation::Suggested.as_str();
            if refs.is_empty() && !doubtful {
                return Err(invalid("choose a component to connect it to, or dismiss the item"));
            }
            // Resolve everything first so a bad reference changes nothing.
            let component_ids = state.components.resolve_refs(&state.user_id, &item.project_id, &refs).await?;
            if doubtful {
                state.entities.update(&state.user_id, &entity.id, EntityPatch {
                    confirmation: Some(Confirmation::Confirmed),
                    ..Default::default()
                }).await?;
                for relation in own_suggested_relations(state, &entity.id).await? {
                    state.entities.set_relation_confirmation(&state.user_id, &relation, Confirmation::Confirmed).await?;
                }
            }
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

/// A dismissed doubt was wrong: the entity it was about is archived (it stays findable) and the
/// links it was saved with are removed, so nothing keeps pointing at a thing nobody believes.
async fn apply_dismiss(state: &AppState, item: &ReviewItem) -> Result<(), MemoryError> {
    if item.kind != ReviewKind::Placement {
        return Ok(());
    }
    let Some(entity_id) = payload_str(item, "entity_id") else { return Ok(()) };
    let Some(entity) = state.entities.get(&state.user_id, entity_id).await? else { return Ok(()) };
    if entity.confirmation == Confirmation::Suggested.as_str() {
        state.entities.update(&state.user_id, &entity.id, EntityPatch {
            status: Some("archived".to_string()),
            ..Default::default()
        }).await?;
        for relation in own_suggested_relations(state, &entity.id).await? {
            state.entities.remove_relation(&state.user_id, &relation).await?;
        }
    }
    Ok(())
}

/// Resolves an open item and tells the app. `component_refs` only matters when accepting a
/// placement (ids or names; defaults to the suggestion).
pub async fn resolve_item(
    state:          &AppState,
    id:             &str,
    action:         ReviewAction,
    component_refs: Option<Vec<String>>,
) -> Result<ReviewItem, MemoryError> {
    let item = state.reviews.get(&state.user_id, id).await?
        .ok_or_else(|| MemoryError::NotFound(format!("review '{id}'")))?;
    if item.state != ReviewState::Open {
        return Err(MemoryError::Invalid("this item is already resolved".into()));
    }
    let new_state = match action {
        ReviewAction::Accept => ReviewState::Accepted,
        ReviewAction::Dismiss => ReviewState::Dismissed,
    };
    // Claim it first: of two resolutions at once (the app and an agent), only one gets the item
    // and applies anything.
    let done = state.reviews.resolve(&state.user_id, &item.id, new_state).await?
        .ok_or_else(|| MemoryError::Invalid("this item is already resolved".into()))?;
    let applied = match action {
        ReviewAction::Accept => apply_accept(state, &item, component_refs).await,
        ReviewAction::Dismiss => apply_dismiss(state, &item).await,
    };
    if let Err(e) = applied {
        // Never leave it closed with its decision half applied: open again, so it can be retried.
        if let Err(reopen) = state.reviews.reopen(&state.user_id, &item.id).await {
            tracing::error!(error = %reopen, item = %item.id, "could not reopen a review item after a failure");
        }
        return Err(e);
    }
    // Resolving changes the memory, not just the inbox.
    for resource in [REVIEWS_RESOURCE, "memory"] {
        broadcast_data_changed(&state.canvas_channel, resource);
    }
    Ok(done)
}

/// POST /api/v1/reviews/{id}/resolve
pub async fn resolve(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<ResolveBody>,
) -> impl IntoResponse {
    let action = match ReviewAction::parse(&body.action) {
        Ok(a) => a,
        Err(e) => return error_response(&e),
    };
    match resolve_item(&state, &id, action, body.component_ids).await {
        Ok(done) => Json(serde_json::json!(done)).into_response(),
        Err(e) => error_response(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use elodyne_memory::{Anchor, CreateOutcome, NewComponent, NewEntity, NewProject, NewReview};
    use tempfile::TempDir;

    const UID: &str = "u";

    struct World {
        _dir:    TempDir,
        state:   AppState,
        project: String,
    }

    async fn world() -> World {
        let dir = TempDir::new().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(NewProject {
            user_id: UID.into(), name: "Albi".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        World { _dir: dir, state, project }
    }

    async fn component(w: &World, title: &str) -> String {
        w.state.components.create(NewComponent {
            user_id: UID.into(), project_id: w.project.clone(), subtype: None, title: title.into(), summary: String::new(),
            anchors: Vec::<Anchor>::new(), created_by: "agent".into(), created_by_name: None, agent_context: None,
        }).await.unwrap().id
    }

    async fn entity(w: &World, kind: &str, title: &str, confirmation: Confirmation) -> String {
        let outcome = w.state.entities.create(NewEntity {
            user_id: UID.into(), project_id: Some(w.project.clone()), kind: kind.into(), subtype: None,
            title: title.into(), summary: "a summary".into(), content: Some("the full pasted text".into()), status: None,
            confirmation, occurred_at: None, origin: serde_json::json!({}), fields: serde_json::json!({}),
            created_by: "agent".into(), created_by_name: Some("Claude".into()), agent_context: Some("session".into()),
        }, false).await.unwrap();
        match outcome {
            CreateOutcome::Created(e) => e.id,
            CreateOutcome::Similar(_) => panic!("unexpected duplicate"),
        }
    }

    async fn link(w: &World, from: &str, relation: &str, to: &str, confirmation: Confirmation) -> String {
        w.state.entities.add_relation(NewRelation {
            user_id: UID.into(), from: from.into(), to: to.into(), relation: relation.into(),
            asserted_by: "agent".into(), asserted_by_name: Some("Claude".into()), confirmation, note: None,
        }).await.unwrap().0.id
    }

    /// What `entity_save` with a doubt leaves: a suggested entity, a suggested link and an item.
    async fn doubt(w: &World, title: &str, suggested: &[String]) -> (String, String, String) {
        let source = entity(w, "source", &format!("{title} source"), Confirmation::Confirmed).await;
        let decision = entity(w, "decision", title, Confirmation::Suggested).await;
        let relation = link(w, &decision, "came_from", &source, Confirmation::Suggested).await;
        let item = w.state.reviews.add(NewReview {
            user_id: UID.into(), project_id: w.project.clone(), kind: ReviewKind::Placement,
            title: "Which component?".into(), detail: Some(format!("decision: {title}")),
            payload: serde_json::json!({ "entity_id": decision, "suggested_component_ids": suggested }),
            created_by: "agent".into(), created_by_name: Some("Claude".into()), agent_context: None,
        }).await.unwrap().id;
        (decision, relation, item)
    }

    async fn confirmation_of_relation(w: &World, entity: &str, relation: &str) -> Option<String> {
        w.state.entities.relations_of(UID, entity).await.unwrap().into_iter()
            .find(|r| r.id == relation).map(|r| r.confirmation)
    }

    #[tokio::test]
    async fn accepting_confirms_the_entity_and_the_links_it_was_saved_with() {
        let w = world().await;
        let billing = component(&w, "Billing").await;
        let (decision, relation, item) = doubt(&w, "Cache for 10 minutes", std::slice::from_ref(&billing)).await;
        // Another doubtful entity points at this one: that suggestion is not this item's to settle.
        let other = entity(&w, "idea", "Another doubt", Confirmation::Suggested).await;
        let foreign = link(&w, &other, "related_to", &decision, Confirmation::Suggested).await;

        resolve_item(&w.state, &item, ReviewAction::Accept, None).await.unwrap();

        let e = w.state.entities.get(UID, &decision).await.unwrap().unwrap();
        assert_eq!(e.confirmation, "confirmed");
        assert_eq!(confirmation_of_relation(&w, &decision, &relation).await.as_deref(), Some("confirmed"), "its own link is confirmed");
        assert_eq!(confirmation_of_relation(&w, &decision, &foreign).await.as_deref(), Some("suggested"), "another entity's suggestion stays");
        let connected = w.state.entities.connections(UID, &decision).await.unwrap();
        assert!(connected.iter().any(|c| c.other_ref == billing && c.relation.relation == "affects"));
        assert_eq!(w.state.reviews.count_open(UID, &w.project).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn accepting_somewhere_else_uses_the_components_the_user_chose() {
        let w = world().await;
        let suggested = component(&w, "Billing").await;
        let chosen = component(&w, "Search").await;
        let (decision, _, item) = doubt(&w, "Reindex nightly", std::slice::from_ref(&suggested)).await;

        resolve_item(&w.state, &item, ReviewAction::Accept, Some(vec![chosen.clone()])).await.unwrap();

        let connected = w.state.entities.connections(UID, &decision).await.unwrap();
        assert!(connected.iter().any(|c| c.other_ref == chosen));
        assert!(!connected.iter().any(|c| c.other_ref == suggested), "not the suggestion it replaced");
    }

    #[tokio::test]
    async fn dismissing_archives_the_entity_and_removes_the_links_it_was_saved_with() {
        let w = world().await;
        let (decision, relation, item) = doubt(&w, "A wrong guess", &[]).await;

        resolve_item(&w.state, &item, ReviewAction::Dismiss, None).await.unwrap();

        let e = w.state.entities.get(UID, &decision).await.unwrap().unwrap();
        assert_eq!(e.status, "archived", "it stays findable, out of the way");
        assert_eq!(confirmation_of_relation(&w, &decision, &relation).await, None, "its suggested link is gone");
    }

    #[tokio::test]
    async fn dismissing_leaves_a_confirmed_entity_alone() {
        let w = world().await;
        let (decision, _, item) = doubt(&w, "Already settled", &[]).await;
        // Someone confirmed it meanwhile.
        w.state.entities.update(UID, &decision, EntityPatch { confirmation: Some(Confirmation::Confirmed), ..Default::default() }).await.unwrap();

        resolve_item(&w.state, &item, ReviewAction::Dismiss, None).await.unwrap();
        assert_eq!(w.state.entities.get(UID, &decision).await.unwrap().unwrap().status, "active");
    }

    #[tokio::test]
    async fn an_item_is_resolved_once() {
        let w = world().await;
        let (_, _, item) = doubt(&w, "Once", &[]).await;
        resolve_item(&w.state, &item, ReviewAction::Accept, None).await.unwrap();
        let again = resolve_item(&w.state, &item, ReviewAction::Dismiss, None).await;
        assert!(matches!(again, Err(MemoryError::Invalid(m)) if m.contains("already resolved")));
    }

    #[tokio::test]
    async fn two_resolutions_at_once_leave_the_data_coherent() {
        // The app clicks Accept while an agent calls review_resolve with dismiss.
        for _ in 0..8 {
            let w = world().await;
            let (decision, _, item) = doubt(&w, "Race", &[]).await;
            let (a, b) = tokio::join!(
                resolve_item(&w.state, &item, ReviewAction::Accept, None),
                resolve_item(&w.state, &item, ReviewAction::Dismiss, None),
            );
            assert!(a.is_ok() ^ b.is_ok(), "exactly one wins: {a:?} / {b:?}");
            let e = w.state.entities.get(UID, &decision).await.unwrap().unwrap();
            if a.is_ok() {
                assert_eq!((e.confirmation.as_str(), e.status.as_str()), ("confirmed", "active"));
            } else {
                assert_eq!((e.confirmation.as_str(), e.status.as_str()), ("suggested", "archived"));
            }
        }
    }

    #[tokio::test]
    async fn a_failed_resolution_opens_the_item_again() {
        let w = world().await;
        // Confirmed already and no component to connect it to: accepting has nothing to apply.
        let (decision, _, item) = doubt(&w, "Nothing to do", &[]).await;
        w.state.entities.update(UID, &decision, EntityPatch { confirmation: Some(Confirmation::Confirmed), ..Default::default() }).await.unwrap();

        let result = resolve_item(&w.state, &item, ReviewAction::Accept, None).await;
        assert!(matches!(result, Err(MemoryError::Invalid(_))));
        assert_eq!(w.state.reviews.count_open(UID, &w.project).await.unwrap(), 1, "still waiting for the user");
        // And it can be closed the other way afterwards.
        resolve_item(&w.state, &item, ReviewAction::Dismiss, None).await.unwrap();
    }

    #[tokio::test]
    async fn the_list_explains_each_card_without_the_full_text() {
        let w = world().await;
        let billing = component(&w, "Billing").await;
        let (decision, _, _item) = doubt(&w, "Visible", std::slice::from_ref(&billing)).await;
        // A second item about something that was deleted, a third about something confirmed elsewhere.
        let gone = entity(&w, "idea", "Deleted soon", Confirmation::Suggested).await;
        let confirmed = entity(&w, "idea", "Confirmed elsewhere", Confirmation::Confirmed).await;
        for (about, title) in [(&gone, "gone?"), (&confirmed, "confirmed?")] {
            w.state.reviews.add(NewReview {
                user_id: UID.into(), project_id: w.project.clone(), kind: ReviewKind::Placement, title: title.into(), detail: None,
                payload: serde_json::json!({ "entity_id": about }), created_by: "agent".into(), created_by_name: None, agent_context: None,
            }).await.unwrap();
        }
        w.state.entities.delete(UID, &gone).await.unwrap();

        let resp = list(State(w.state.clone()), Path(w.project.clone()), Query(ListQuery { state: None })).await.into_response();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();

        let items = json["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        let by_title = |t: &str| items.iter().find(|i| i["title"] == t).unwrap_or_else(|| panic!("no item {t}"));
        let visible = by_title("Which component?");
        assert_eq!(visible["entity"]["id"], decision);
        assert_eq!(visible["entity"]["summary"], "a summary");
        assert!(visible["entity"]["content"].is_null(), "the full text does not travel");
        assert!(visible["entity"]["agent_context"].is_null());
        assert_eq!(visible["suggested_components"][0]["title"], "Billing");
        assert!(visible["stale"].is_null());
        assert_eq!(by_title("gone?")["stale"], "gone");
        assert_eq!(by_title("confirmed?")["stale"], "confirmed");
        assert_eq!(json["components"][0]["title"], "Billing", "the project's components come along, for the picker");
    }

    #[tokio::test]
    async fn the_list_and_the_count_ignore_resolved_items_unless_asked() {
        let w = world().await;
        let (_, _, item) = doubt(&w, "Closed", &[]).await;
        doubt(&w, "Open", &[]).await;
        resolve_item(&w.state, &item, ReviewAction::Dismiss, None).await.unwrap();

        let count_resp = count(State(w.state.clone()), Path(w.project.clone())).await.into_response();
        let body = axum::body::to_bytes(count_resp.into_body(), usize::MAX).await.unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&body).unwrap()["open"], 1);

        for (wanted, expected) in [(None, 1), (Some("all"), 2), (Some("dismissed"), 1)] {
            let resp = list(State(w.state.clone()), Path(w.project.clone()), Query(ListQuery { state: wanted.map(str::to_string) })).await.into_response();
            let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            assert_eq!(serde_json::from_slice::<serde_json::Value>(&body).unwrap()["items"].as_array().unwrap().len(), expected, "{wanted:?}");
        }
        let bad = list(State(w.state.clone()), Path(w.project.clone()), Query(ListQuery { state: Some("nonsense".into()) })).await.into_response();
        assert_eq!(bad.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let missing = count(State(w.state.clone()), Path("no-such-project".into())).await.into_response();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_doubt_on_a_full_inbox_saves_nothing_instead_of_leaving_an_orphan() {
        let w = world().await;
        for i in 0..elodyne_memory::MAX_OPEN_REVIEWS_PER_PROJECT {
            w.state.reviews.add(NewReview {
                user_id: UID.into(), project_id: w.project.clone(), kind: ReviewKind::Question, title: format!("open {i}"),
                detail: None, payload: serde_json::json!({}), created_by: "agent".into(), created_by_name: None, agent_context: None,
            }).await.unwrap();
        }
        let save = |extra: serde_json::Value| {
            let mut args = serde_json::json!({ "kind": "decision", "title": "Use Postgres for audit", "project": w.project });
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            crate::routes::mcp::execute_tool_call(&w.state, "entity_save", args)
        };
        let decisions = || w.state.entities.list(elodyne_memory::EntityFilter {
            user_id: UID.into(), project_id: Some(w.project.clone()), kind: Some("decision".into()), ..Default::default()
        });

        let refused = save(serde_json::json!({ "doubt": "which component?" })).await;
        assert!(matches!(&refused, Err(m) if m.contains("inbox is full") && m.contains("nothing was saved")), "{refused:?}");
        assert!(decisions().await.unwrap().is_empty(), "no unconfirmed entity was left behind");

        // Something clear does not need the inbox, so it still saves; and then a doubt about it is refused too.
        save(serde_json::json!({})).await.unwrap();
        let id = decisions().await.unwrap()[0].id.clone();
        let update = crate::routes::mcp::execute_tool_call(
            &w.state, "entity_save", serde_json::json!({ "id": id, "summary": "changed", "doubt": "sure?" }),
        ).await;
        assert!(matches!(&update, Err(m) if m.contains("inbox is full")), "{update:?}");
        assert_eq!(decisions().await.unwrap()[0].summary, "", "the refused update changed nothing");
    }
}
