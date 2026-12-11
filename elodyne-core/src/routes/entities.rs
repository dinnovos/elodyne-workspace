// REST for the project memory, used by the app itself (agents use the MCP tools).
//
//   POST /api/v1/entities   create an entity: {"kind", "title", "summary"?, "content"?,
//                           "subtype"?, "project_id"?}. 201 with the entity, or 409 with the
//                           entities that already carry that title (nothing is duplicated).
//   PATCH /api/v1/entities/{id}   {"occurred_at"?: "YYYY-MM-DD" | RFC 3339 | null, "status"?,
//                           "title"?, "summary"?, "content"?: text | null}: what a person corrects
//                           by hand (date a fact, close it, reword it). The kind never changes.
//   DELETE /api/v1/entities/{id}  delete it for good, with every relation that touches it. 204, or
//                           404. Only the person does this, from the app (agents can only archive
//                           what is confirmed).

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
    /// When it happened (`YYYY-MM-DD` or RFC 3339): for a block of a conversation, when it was said.
    pub occurred_at: Option<String>,
    /// The Claude Code conversation it came from: it is tied to it (`came_from`) and its origin
    /// says so. Needs `project_id`.
    pub session:    Option<String>,
    /// Which message of that conversation (and which block of it) it was taken from.
    pub message:    Option<String>,
    /// Its place in the conversation (`seq` of Elodyne's copy): what "Ver dónde se dijo" goes to.
    /// Needs `session`.
    pub seq:        Option<u64>,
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
    pub title:       Option<String>,
    pub summary:     Option<String>,
    /// The full text; present and `null` clears it.
    #[serde(default, deserialize_with = "present")]
    pub content:     Option<Option<String>>,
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

/// Longest `message` reference accepted: a record id and a block number.
const MAX_MESSAGE_REF_CHARS: usize = 64;

/// Highest message place accepted: far beyond any real conversation, so a wrong number is refused
/// instead of kept.
const MAX_MESSAGE_SEQ: u64 = 10_000_000;

/// The conversation a save names, checked: its id must be a session id and it needs a project.
fn checked_session(body: &CreateBody) -> Result<Option<&str>, MemoryError> {
    let Some(session) = body.session.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        if body.seq.is_some() {
            return Err(MemoryError::Invalid("seq is a message of a conversation: pass session".into()));
        }
        return Ok(None);
    };
    if body.seq.is_some_and(|seq| seq > MAX_MESSAGE_SEQ) {
        return Err(MemoryError::Invalid(format!("seq is a message's place in the conversation (at most {MAX_MESSAGE_SEQ})")));
    }
    if !elodyne_memory::is_session_id(session) {
        return Err(MemoryError::Invalid("session is the conversation's id (a UUID)".into()));
    }
    if body.project_id.is_none() {
        return Err(MemoryError::Invalid("a conversation belongs to a project: pass project_id".into()));
    }
    if let Some(message) = &body.message {
        let plain = message.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '#');
        if message.is_empty() || message.len() > MAX_MESSAGE_REF_CHARS || !plain {
            return Err(MemoryError::Invalid("message names a record and a block, like <id>#<n>".into()));
        }
    }
    Ok(Some(session))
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
    let session = match checked_session(&body) {
        Ok(session) => session.map(str::to_string),
        Err(e) => return error_response(&e),
    };
    let origin = match &session {
        Some(session) => {
            let mut origin = serde_json::json!({ "kind": "conversation", "session": session, "message": body.message });
            if let Some(seq) = body.seq {
                origin["seq"] = serde_json::json!(seq);
            }
            origin
        }
        None => serde_json::json!({ "kind": "app" }),
    };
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
        occurred_at: body.occurred_at,
        origin,
        fields: serde_json::json!({}),
        created_by: "user".to_string(),
        created_by_name: None,
        agent_context: None,
    };
    match state.entities.create(new, false).await {
        Ok(CreateOutcome::Created(entity)) => {
            let mut answer = serde_json::json!(entity);
            if let Some(session) = &session {
                // What the person saves from a conversation is theirs: confirmed, asserted by them.
                let note = crate::routes::conversations::tie_to_conversation(
                    &state, &entity, session, Confirmation::Confirmed, "user", None,
                ).await;
                answer["tied"] = serde_json::json!(note.as_deref().is_some_and(|n| n.starts_with("Tied")));
            }
            broadcast_data_changed(&state.canvas_channel, "memory");
            (StatusCode::CREATED, Json(answer)).into_response()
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
    if body.occurred_at.is_none() && body.status.is_none() && body.title.is_none()
        && body.summary.is_none() && body.content.is_none()
    {
        return error_response(&MemoryError::Invalid("nothing to change".into()));
    }
    let patch = EntityPatch {
        occurred_at: body.occurred_at, status: body.status, title: body.title,
        summary: body.summary, content: body.content, ..Default::default()
    };
    match state.entities.update(&state.user_id, &id, patch).await {
        Ok(Some(entity)) => {
            broadcast_data_changed(&state.canvas_channel, "memory");
            Json(serde_json::json!(entity)).into_response()
        }
        Ok(None) => error_response(&MemoryError::NotFound(format!("entity '{id}'"))),
        Err(e) => error_response(&e),
    }
}

/// DELETE /api/v1/entities/{id}
pub async fn delete(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match state.entities.delete(&state.user_id, &id).await {
        Ok(true) => {
            tracing::info!(entity = %id, "entity deleted by the user");
            broadcast_data_changed(&state.canvas_channel, "memory");
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => error_response(&MemoryError::NotFound(format!("entity '{id}'"))),
        Err(e) => error_response(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";

    async fn world() -> (tempfile::TempDir, AppState, String) {
        let dir = tempfile::TempDir::new().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(elodyne_memory::NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        (dir, state, project)
    }

    fn body(project: Option<&str>, session: Option<&str>, title: &str) -> CreateBody {
        CreateBody {
            kind: "question".into(), title: title.into(), summary: String::new(), content: Some("the whole block".into()),
            subtype: None, project_id: project.map(str::to_string), occurred_at: Some("2026-12-06T10:30:00-05:00".into()),
            session: session.map(str::to_string), message: Some("abc-123#2".into()), seq: None,
        }
    }

    async fn answer(response: impl IntoResponse) -> (StatusCode, serde_json::Value) {
        let response = response.into_response();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn a_block_saved_from_a_conversation_is_dated_traced_and_tied_to_it() {
        let (_dir, state, project) = world().await;
        let (status, saved) = answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "Which date rules?"))).await).await;
        assert_eq!(status, StatusCode::CREATED, "{saved}");
        assert_eq!(saved["tied"], true);
        assert_eq!(saved["origin"], serde_json::json!({ "kind": "conversation", "session": SESSION, "message": "abc-123#2" }));
        assert_eq!(saved["created_by"], "user");
        assert_eq!(saved["confirmation"], "confirmed");
        assert!(saved["occurred_at"].as_str().unwrap().starts_with("2026-12-06T15:30"), "the day it was said, in UTC: {saved}");

        let conversation = state.entities.find_conversation(&state.user_id, SESSION).await.unwrap().unwrap();
        let counts = state.entities.incoming_counts(&state.user_id, "came_from", std::slice::from_ref(&conversation.id)).await.unwrap();
        assert_eq!(counts.get(&conversation.id), Some(&1));
    }

    #[tokio::test]
    async fn the_message_a_block_was_taken_from_is_kept_in_its_origin() {
        let (_dir, state, project) = world().await;
        let mut b = body(Some(&project), Some(SESSION), "Where was it said?");
        b.seq = Some(42);
        let (status, saved) = answer(create(State(state), Json(b)).await).await;
        assert_eq!(status, StatusCode::CREATED, "{saved}");
        assert_eq!(saved["origin"]["seq"], 42);
    }

    #[tokio::test]
    async fn a_message_place_needs_a_conversation_and_a_believable_number() {
        let (_dir, state, project) = world().await;
        for (session, seq) in [(None, 3), (Some(SESSION), MAX_MESSAGE_SEQ + 1)] {
            let mut b = body(Some(&project), session, "Never saved");
            b.seq = Some(seq);
            let (status, _) = answer(create(State(state.clone()), Json(b)).await).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{session:?} {seq}");
        }
        let (status, saved) = answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "No place"))).await).await;
        assert_eq!(status, StatusCode::CREATED);
        assert!(saved["origin"].get("seq").is_none(), "{saved}");
    }

    #[tokio::test]
    async fn a_save_without_a_session_stays_what_it_was() {
        let (_dir, state, project) = world().await;
        let (status, saved) = answer(create(State(state.clone()), Json(body(Some(&project), None, "Loose idea"))).await).await;
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(saved["origin"], serde_json::json!({ "kind": "app" }));
        assert!(saved.get("tied").is_none());
        assert!(state.entities.find_conversation(&state.user_id, SESSION).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_bad_session_or_one_without_a_project_saves_nothing() {
        let (_dir, state, project) = world().await;
        for (project, session, message) in [
            (Some(project.as_str()), Some("../../etc/passwd"), "abc#1"),
            (None, Some(SESSION), "abc#1"),
            (Some(project.as_str()), Some(SESSION), "../escape"),
        ] {
            let mut b = body(project, session, "Never saved");
            b.message = Some(message.into());
            let (status, _) = answer(create(State(state.clone()), Json(b)).await).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{session:?} {message:?}");
        }
        assert!(state.entities.find_conversation(&state.user_id, SESSION).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn the_same_title_is_not_saved_twice() {
        let (_dir, state, project) = world().await;
        let (first, _) = answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "Same title"))).await).await;
        assert_eq!(first, StatusCode::CREATED);
        let (status, _) = answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "Same title"))).await).await;
        assert_eq!(status, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn a_person_can_reword_an_entity_and_clear_its_text() {
        let (_dir, state, project) = world().await;
        let (_, saved) = answer(create(State(state.clone()), Json(body(Some(&project), None, "Old title"))).await).await;
        let id = saved["id"].as_str().unwrap().to_string();
        let edit: UpdateBody = serde_json::from_value(serde_json::json!({ "title": "New title", "summary": "Why it matters", "content": "Longer text" })).unwrap();
        let (status, edited) = answer(update(State(state.clone()), Path(id.clone()), Json(edit)).await).await;
        assert_eq!(status, StatusCode::OK, "{edited}");
        assert_eq!((edited["title"].as_str(), edited["summary"].as_str(), edited["content"].as_str()), (Some("New title"), Some("Why it matters"), Some("Longer text")));
        assert_eq!(edited["kind"], "question", "the kind is not editable");

        let clear: UpdateBody = serde_json::from_value(serde_json::json!({ "content": null })).unwrap();
        let (_, cleared) = answer(update(State(state.clone()), Path(id.clone()), Json(clear)).await).await;
        assert!(cleared["content"].is_null());
        assert_eq!(cleared["title"], "New title");

        let blank: UpdateBody = serde_json::from_value(serde_json::json!({ "title": "   " })).unwrap();
        let (status, _) = answer(update(State(state.clone()), Path(id), Json(blank)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn a_person_marks_an_entity_attended_to_and_deletes_it_with_its_relations() {
        let (_dir, state, project) = world().await;
        let (_, saved) = answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "Is it fixed?"))).await).await;
        let id = saved["id"].as_str().unwrap().to_string();
        let done: UpdateBody = serde_json::from_value(serde_json::json!({ "status": "done" })).unwrap();
        let (status, edited) = answer(update(State(state.clone()), Path(id.clone()), Json(done)).await).await;
        assert_eq!((status, edited["status"].as_str()), (StatusCode::OK, Some("done")));

        let conversation = state.entities.find_conversation(&state.user_id, SESSION).await.unwrap().unwrap();
        let deleted = delete(State(state.clone()), Path(id.clone())).await.into_response();
        assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
        assert!(state.entities.get(&state.user_id, &id).await.unwrap().is_none());
        let counts = state.entities.incoming_counts(&state.user_id, "came_from", std::slice::from_ref(&conversation.id)).await.unwrap();
        assert_eq!(counts.get(&conversation.id).copied().unwrap_or(0), 0, "its tie to the conversation went with it");

        let again = delete(State(state.clone()), Path(id)).await.into_response();
        assert_eq!(again.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn what_was_archived_comes_with_the_conversation_only_when_asked() {
        use axum::extract::Query;
        use crate::routes::history::{connections, ConnectionsQuery};
        let (_dir, state, project) = world().await;
        let (_, saved) = answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "Old idea"))).await).await;
        let id = saved["id"].as_str().unwrap().to_string();
        let archive: UpdateBody = serde_json::from_value(serde_json::json!({ "status": "archived" })).unwrap();
        answer(update(State(state.clone()), Path(id.clone()), Json(archive)).await).await;
        let conversation = state.entities.find_conversation(&state.user_id, SESSION).await.unwrap().unwrap();

        let other_of = |answer: serde_json::Value| answer["connections"].as_array().unwrap().iter()
            .find(|c| c["ref"].as_str() == Some(id.as_str())).map(|c| c["other"].clone());
        let (_, hidden) = answer(connections(State(state.clone()), Path(conversation.id.clone()), Query(ConnectionsQuery::default())).await).await;
        assert_eq!(other_of(hidden), Some(serde_json::Value::Null), "the History widget does not show archived things");
        let asked = ConnectionsQuery { archived: Some(true), ..Default::default() };
        let (_, shown) = answer(connections(State(state.clone()), Path(conversation.id.clone()), Query(asked)).await).await;
        assert_eq!(other_of(shown).unwrap()["status"], "archived");
    }

    #[tokio::test]
    async fn the_connections_of_one_relation_can_be_asked_for_alone() {
        use axum::extract::Query;
        use crate::routes::history::{connections, ConnectionsQuery};
        let (_dir, state, project) = world().await;
        answer(create(State(state.clone()), Json(body(Some(&project), Some(SESSION), "An idea"))).await).await;
        let conversation = state.entities.find_conversation(&state.user_id, SESSION).await.unwrap().unwrap();
        let relations = |answer: serde_json::Value| answer["connections"].as_array().unwrap().iter()
            .map(|c| c["relation"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let ask = |relation: Option<&str>| connections(
            State(state.clone()), Path(conversation.id.clone()),
            Query(ConnectionsQuery { relation: relation.map(str::to_string), ..Default::default() }),
        );

        let (_, only) = answer(ask(Some("came_from")).await).await;
        assert_eq!(relations(only), ["came_from"]);
        let (_, none) = answer(ask(Some("used_in")).await).await;
        assert!(relations(none).is_empty(), "nothing was used in it");
    }
}
