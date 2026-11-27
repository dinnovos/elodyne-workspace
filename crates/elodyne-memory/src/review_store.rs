// ReviewStore — the "to review" inbox of a project.
//
// Whatever Elodyne or Claude is not sure about waits here for one click from the user, instead
// of being guessed into the map:
//   - placement:    something Claude recorded without knowing which component it belongs to;
//   - question:     anything else that needs the user's answer.
//
// The store only holds the items and their state. Applying a decision (connecting an entity
// to a component) is orchestrated by the caller, which owns the other stores.
//
// Direction: docs/requirements-draft.md.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::error::MemoryError;

pub const MAX_REVIEW_TITLE_LEN: usize = 200;
pub const MAX_REVIEW_DETAIL_LEN: usize = 5_000;
/// Open items per project. A full inbox means nobody is reading it: refuse more instead of
/// burying the user.
pub const MAX_OPEN_REVIEWS_PER_PROJECT: usize = 200;
const MAX_REVIEW_LIST: usize = 500;

const TABLE: &str = "review_item";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewKind {
    Placement,
    Question,
}

impl ReviewKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Placement   => "placement",
            Self::Question    => "question",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "placement"    => Some(Self::Placement),
            "question"     => Some(Self::Question),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewState {
    Open,
    Accepted,
    Dismissed,
}

impl ReviewState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open      => "open",
            Self::Accepted  => "accepted",
            Self::Dismissed => "dismissed",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "open"      => Some(Self::Open),
            "accepted"  => Some(Self::Accepted),
            "dismissed" => Some(Self::Dismissed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewItem {
    pub id:              String,
    pub project_id:      String,
    pub kind:            ReviewKind,
    pub state:           ReviewState,
    pub title:           String,
    pub detail:          String,
    /// Kind-specific data:
    ///   `placement`    → `{ entity_id, suggested_component_ids? }`
    pub payload:         serde_json::Value,
    /// "user" or "agent" — who raised it (see `created_by_name`).
    pub created_by:      String,
    pub created_by_name: Option<String>,
    /// Why it was raised, in the raiser's words — the provenance shown to the user.
    pub agent_context:   Option<String>,
    pub created_at:      String,
    pub resolved_at:     Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewReview {
    pub user_id:         String,
    pub project_id:      String,
    pub kind:            ReviewKind,
    pub title:           String,
    pub detail:          Option<String>,
    pub payload:         serde_json::Value,
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReviewRow {
    rid:             String,
    project_id:      String,
    kind:            String,
    state:           String,
    title:           String,
    #[serde(default)]
    detail:          String,
    #[serde(default)]
    payload:         serde_json::Value,
    #[serde(default)]
    created_by:      String,
    #[serde(default)]
    created_by_name: Option<String>,
    #[serde(default)]
    agent_context:   Option<String>,
    created_at:      SurrealDatetime,
    #[serde(default)]
    resolved_at:     Option<SurrealDatetime>,
}

impl ReviewRow {
    fn into_item(self) -> Option<ReviewItem> {
        Some(ReviewItem {
            id: self.rid,
            project_id: self.project_id,
            kind: ReviewKind::parse(&self.kind)?,
            state: ReviewState::parse(&self.state)?,
            title: self.title,
            detail: self.detail,
            payload: self.payload,
            created_by: self.created_by,
            created_by_name: self.created_by_name,
            agent_context: self.agent_context,
            created_at: self.created_at.0.to_rfc3339(),
            resolved_at: self.resolved_at.map(|d| d.0.to_rfc3339()),
        })
    }
}

/// Result row of `SELECT count() AS n ... GROUP ALL` (absent when nothing matches).
#[derive(Deserialize)]
struct Count {
    n: usize,
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

const SELECT_ROW: &str = "SELECT *, meta::id(id) AS rid FROM review_item";

pub struct ReviewStore {
    db: SurrealDb,
    /// Held while an item changes state. The database does not make "close it only if it is
    /// open" atomic: two requests that both read `open` would both close it, one as accepted and
    /// one as dismissed. Everything reaches the database through this process, so one lock does.
    claim: tokio::sync::Mutex<()>,
}

impl ReviewStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db, claim: tokio::sync::Mutex::new(()) }
    }

    /// Adds an item to a project's inbox.
    pub async fn add(&self, input: NewReview) -> Result<ReviewItem, MemoryError> {
        let title = input.title.trim();
        if title.is_empty() || title.chars().count() > MAX_REVIEW_TITLE_LEN {
            return Err(invalid(format!("review title must be 1-{MAX_REVIEW_TITLE_LEN} characters")));
        }
        let detail = input.detail.unwrap_or_default();
        if detail.len() > MAX_REVIEW_DETAIL_LEN {
            return Err(invalid(format!("review detail exceeds {MAX_REVIEW_DETAIL_LEN} characters")));
        }
        if self.count_open(&input.user_id, &input.project_id).await? >= MAX_OPEN_REVIEWS_PER_PROJECT {
            return Err(invalid(format!(
                "the review inbox is full ({MAX_OPEN_REVIEWS_PER_PROJECT} open items); ask the user to resolve some first"
            )));
        }

        let id = Uuid::new_v4().to_string();
        let mut res = self.db
            .query(format!(
                "CREATE type::thing('{TABLE}', $id) CONTENT {{
                    user_id: $uid, project_id: $pid, kind: $kind, state: 'open',
                    title: $title, detail: $detail, payload: $payload,
                    created_by: $by, created_by_name: $by_name, agent_context: $ctx,
                    created_at: time::now()
                 }} RETURN NONE;
                 {SELECT_ROW} WHERE id = type::thing('{TABLE}', $id)"
            ))
            .bind(("id", id))
            .bind(("uid", input.user_id))
            .bind(("pid", input.project_id))
            .bind(("kind", input.kind.as_str()))
            .bind(("title", title.to_string()))
            .bind(("detail", detail))
            .bind(("payload", input.payload))
            .bind(("by", input.created_by))
            .bind(("by_name", input.created_by_name))
            .bind(("ctx", input.agent_context))
            .await
            .map_err(|e| storage("review add failed", e))?;
        let rows: Vec<ReviewRow> = res.take(1).map_err(|e| storage("review add deserialize", e))?;
        rows.into_iter().next().and_then(ReviewRow::into_item)
            .ok_or_else(|| MemoryError::Storage("review add returned no row".into()))
    }

    /// Items of a project, newest first; `state = None` lists every state.
    pub async fn list(&self, user_id: &str, project_id: &str, state: Option<ReviewState>) -> Result<Vec<ReviewItem>, MemoryError> {
        let state_clause = if state.is_some() { " AND state = $state" } else { "" };
        let mut q = self.db
            .query(format!(
                "{SELECT_ROW} WHERE user_id = $uid AND project_id = $pid{state_clause}
                   ORDER BY created_at DESC LIMIT {MAX_REVIEW_LIST}"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()));
        if let Some(s) = state {
            q = q.bind(("state", s.as_str()));
        }
        let mut res = q.await.map_err(|e| storage("review list failed", e))?;
        let rows: Vec<ReviewRow> = res.take(0).map_err(|e| storage("review list deserialize", e))?;
        Ok(rows.into_iter().filter_map(ReviewRow::into_item).collect())
    }

    pub async fn get(&self, user_id: &str, id: &str) -> Result<Option<ReviewItem>, MemoryError> {
        let Ok(uuid) = Uuid::parse_str(id.trim().trim_start_matches("review_item:")) else { return Ok(None) };
        let mut res = self.db
            .query(format!("{SELECT_ROW} WHERE id = type::thing('{TABLE}', $id) AND user_id = $uid"))
            .bind(("id", uuid.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("review get failed", e))?;
        let rows: Vec<ReviewRow> = res.take(0).map_err(|e| storage("review get deserialize", e))?;
        Ok(rows.into_iter().next().and_then(ReviewRow::into_item))
    }

    pub async fn count_open(&self, user_id: &str, project_id: &str) -> Result<usize, MemoryError> {
        let mut res = self.db
            .query("SELECT count() AS n FROM review_item WHERE user_id = $uid AND project_id = $pid AND state = 'open' GROUP ALL")
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("review count failed", e))?;
        let counts: Vec<Count> = res.take(0).map_err(|e| storage("review count deserialize", e))?;
        Ok(counts.first().map_or(0, |c| c.n))
    }

    /// Puts a resolved item back among the open ones. Used when applying its decision failed, so
    /// an item is never left closed with its decision half applied.
    pub async fn reopen(&self, user_id: &str, id: &str) -> Result<(), MemoryError> {
        let Ok(uuid) = Uuid::parse_str(id.trim().trim_start_matches("review_item:")) else { return Ok(()) };
        let _claimed = self.claim.lock().await;
        self.db
            .query(format!(
                "UPDATE type::thing('{TABLE}', $id) SET state = 'open', resolved_at = NONE
                   WHERE user_id = $uid AND state != 'open' RETURN NONE"
            ))
            .bind(("id", uuid.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("review reopen failed", e))?;
        Ok(())
    }

    /// Closes an open item. `None` when it doesn't exist or was already resolved.
    pub async fn resolve(&self, user_id: &str, id: &str, state: ReviewState) -> Result<Option<ReviewItem>, MemoryError> {
        if state == ReviewState::Open {
            return Err(invalid("an item is resolved as accepted or dismissed"));
        }
        let Ok(uuid) = Uuid::parse_str(id.trim().trim_start_matches("review_item:")) else { return Ok(None) };
        let _claimed = self.claim.lock().await;
        let mut res = self.db
            .query(format!(
                "UPDATE type::thing('{TABLE}', $id) SET state = $state, resolved_at = time::now()
                   WHERE user_id = $uid AND state = 'open' RETURN NONE;
                 {SELECT_ROW} WHERE id = type::thing('{TABLE}', $id) AND user_id = $uid AND state = $state"
            ))
            .bind(("id", uuid.to_string()))
            .bind(("uid", user_id.to_string()))
            .bind(("state", state.as_str()))
            .await
            .map_err(|e| storage("review resolve failed", e))?;
        let rows: Vec<ReviewRow> = res.take(1).map_err(|e| storage("review resolve deserialize", e))?;
        Ok(rows.into_iter().next().and_then(ReviewRow::into_item))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    fn new_review(project: &str, title: &str) -> NewReview {
        NewReview {
            user_id: "u".into(), project_id: project.into(), kind: ReviewKind::Question,
            title: title.into(), detail: None,
            payload: serde_json::json!({ "hello": "world" }),
            created_by: "agent".into(), created_by_name: Some("Claude".into()),
            agent_context: Some("saw it in the session".into()),
        }
    }

    #[tokio::test]
    async fn items_are_added_listed_resolved_once_and_scoped_to_their_project() {
        let dir = TempDir::new().unwrap();
        let store = ReviewStore::new(open_surreal_connection(dir.path()).await.unwrap());

        let a = store.add(new_review("p1", "Where does the audit go?")).await.unwrap();
        store.add(new_review("p1", "Second")).await.unwrap();
        store.add(new_review("p2", "Other project")).await.unwrap();

        assert_eq!(a.state, ReviewState::Open);
        assert_eq!(a.payload["hello"], "world");
        assert_eq!(a.created_by_name.as_deref(), Some("Claude"));
        assert_eq!(store.count_open("u", "p1").await.unwrap(), 2);
        let listed = store.list("u", "p1", Some(ReviewState::Open)).await.unwrap();
        assert_eq!(listed.iter().map(|r| r.title.as_str()).collect::<Vec<_>>(), vec!["Second", "Where does the audit go?"]);
        assert!(store.get("other-user", &a.id).await.unwrap().is_none(), "scoped to the user");

        let done = store.resolve("u", &a.id, ReviewState::Accepted).await.unwrap().unwrap();
        assert_eq!(done.state, ReviewState::Accepted);
        assert!(done.resolved_at.is_some());
        assert!(store.resolve("u", &a.id, ReviewState::Dismissed).await.unwrap().is_none(), "resolved only once");
        assert_eq!(store.count_open("u", "p1").await.unwrap(), 1);
        assert_eq!(store.list("u", "p1", None).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn only_one_of_two_simultaneous_resolutions_gets_the_item() {
        // Without the lock both read "open" and both win (found by the race test of the routes).
        for _ in 0..12 {
            let dir = TempDir::new().unwrap();
            let store = std::sync::Arc::new(ReviewStore::new(open_surreal_connection(dir.path()).await.unwrap()));
            let item = store.add(new_review("p1", "Race")).await.unwrap();
            let (a, b) = tokio::join!(
                store.resolve("u", &item.id, ReviewState::Accepted),
                store.resolve("u", &item.id, ReviewState::Dismissed),
            );
            let (a, b) = (a.unwrap(), b.unwrap());
            assert!(a.is_some() ^ b.is_some(), "exactly one wins: {a:?} / {b:?}");
            let kept = store.get("u", &item.id).await.unwrap().unwrap();
            assert_eq!(kept.state, if a.is_some() { ReviewState::Accepted } else { ReviewState::Dismissed });
        }
    }

    #[tokio::test]
    async fn a_resolved_item_can_be_opened_again_and_an_open_one_is_untouched() {
        let dir = TempDir::new().unwrap();
        let store = ReviewStore::new(open_surreal_connection(dir.path()).await.unwrap());
        let item = store.add(new_review("p1", "Again")).await.unwrap();
        store.reopen("u", &item.id).await.unwrap();
        assert_eq!(store.get("u", &item.id).await.unwrap().unwrap().state, ReviewState::Open);

        store.resolve("u", &item.id, ReviewState::Dismissed).await.unwrap().unwrap();
        store.reopen("other-user", &item.id).await.unwrap();
        assert_eq!(store.get("u", &item.id).await.unwrap().unwrap().state, ReviewState::Dismissed, "not another user's to reopen");
        store.reopen("u", &item.id).await.unwrap();
        let back = store.get("u", &item.id).await.unwrap().unwrap();
        assert_eq!(back.state, ReviewState::Open);
        assert!(back.resolved_at.is_none());
        assert_eq!(store.count_open("u", "p1").await.unwrap(), 1);
        store.reopen("u", "not-an-id").await.unwrap();
    }

    #[tokio::test]
    async fn the_inbox_has_a_limit() {
        let dir = TempDir::new().unwrap();
        let store = ReviewStore::new(open_surreal_connection(dir.path()).await.unwrap());

        assert!(store.add(new_review("p1", "   ")).await.is_err());
        for i in 0..MAX_OPEN_REVIEWS_PER_PROJECT {
            store.add(new_review("p2", &format!("item {i}"))).await.unwrap();
        }
        assert!(store.add(new_review("p2", "one too many")).await.is_err());
    }
}
