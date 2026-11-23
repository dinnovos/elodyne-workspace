// ReviewStore — the "to review" inbox of a project.
//
// Whatever Elodyne or Claude is not sure about waits here for one click from the user, instead
// of being guessed into the map:
//   - person_merge: two people that may be the same human (detected from git authors);
//   - placement:    something Claude recorded without knowing which goal/module it belongs to;
//   - question:     anything else that needs the user's answer.
//
// The store only holds the items and their state. Applying a decision (merging people,
// linking a node to a goal) is orchestrated by the caller, which owns the other stores.
//
// Design: docs/design/phase-2-living-project-map.md §5-§6.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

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
    PersonMerge,
    Placement,
    Question,
}

impl ReviewKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PersonMerge => "person_merge",
            Self::Placement   => "placement",
            Self::Question    => "question",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "person_merge" => Some(Self::PersonMerge),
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
    /// What the item is about (a pair of people); an item with the same key is raised once.
    pub key:             Option<String>,
    /// Kind-specific data:
    ///   `person_merge` → `{ keep_id, merge_id, reason }`
    ///   `placement`    → `{ node_id, suggested_goal_id?, suggested_module_ids? }`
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
    pub key:             Option<String>,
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
    key:             Option<String>,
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
            key: self.key,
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

impl ReviewItem {
    /// A "same person?" item whose people are no longer all there (one was merged into
    /// someone else, or deleted, after the item was raised): accepting it could only fail.
    pub fn person_merge_is_stale(&self, existing_person_ids: &[&str]) -> bool {
        if self.kind != ReviewKind::PersonMerge || self.state != ReviewState::Open {
            return false;
        }
        let present = |field: &str| {
            self.payload.get(field).and_then(|v| v.as_str()).is_some_and(|id| existing_person_ids.contains(&id))
        };
        !(present("keep_id") && present("merge_id"))
    }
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
}

impl ReviewStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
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
                    title: $title, detail: $detail, key: $key, payload: $payload,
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
            .bind(("key", input.key))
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

    /// Whether an item with this key was ever raised, whatever its state — a dismissed pair
    /// of people must not come back.
    pub async fn key_exists(&self, user_id: &str, key: &str) -> Result<bool, MemoryError> {
        let mut res = self.db
            .query("SELECT count() AS n FROM review_item WHERE user_id = $uid AND key = $key GROUP ALL")
            .bind(("uid", user_id.to_string()))
            .bind(("key", key.to_string()))
            .await
            .map_err(|e| storage("review key lookup failed", e))?;
        let counts: Vec<Count> = res.take(0).map_err(|e| storage("review key deserialize", e))?;
        Ok(counts.first().is_some_and(|c| c.n > 0))
    }

    /// Closes an open item. `None` when it doesn't exist or was already resolved.
    pub async fn resolve(&self, user_id: &str, id: &str, state: ReviewState) -> Result<Option<ReviewItem>, MemoryError> {
        if state == ReviewState::Open {
            return Err(invalid("an item is resolved as accepted or dismissed"));
        }
        let Ok(uuid) = Uuid::parse_str(id.trim().trim_start_matches("review_item:")) else { return Ok(None) };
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

    fn new_review(project: &str, title: &str, key: Option<&str>) -> NewReview {
        NewReview {
            user_id: "u".into(), project_id: project.into(), kind: ReviewKind::Question,
            title: title.into(), detail: None, key: key.map(Into::into),
            payload: serde_json::json!({ "hello": "world" }),
            created_by: "agent".into(), created_by_name: Some("Claude".into()),
            agent_context: Some("saw it in the session".into()),
        }
    }

    #[tokio::test]
    async fn items_are_added_listed_resolved_once_and_scoped_to_their_project() {
        let dir = TempDir::new().unwrap();
        let store = ReviewStore::new(open_surreal_connection(dir.path()).await.unwrap());

        let a = store.add(new_review("p1", "Where does the audit go?", None)).await.unwrap();
        store.add(new_review("p1", "Second", None)).await.unwrap();
        store.add(new_review("p2", "Other project", None)).await.unwrap();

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

    #[test]
    fn a_same_person_item_is_stale_once_one_of_its_people_is_gone() {
        let item = |kind: ReviewKind, state: ReviewState, payload: serde_json::Value| ReviewItem {
            id: "i".into(), project_id: "p".into(), kind, state, title: "t".into(), detail: String::new(),
            key: None, payload, created_by: "agent".into(), created_by_name: None, agent_context: None,
            created_at: String::new(), resolved_at: None,
        };
        let merge = |state| item(ReviewKind::PersonMerge, state, serde_json::json!({ "keep_id": "a", "merge_id": "b" }));
        assert!(!merge(ReviewState::Open).person_merge_is_stale(&["a", "b", "c"]), "both still exist");
        assert!(merge(ReviewState::Open).person_merge_is_stale(&["a", "c"]), "the person to merge is gone");
        assert!(merge(ReviewState::Open).person_merge_is_stale(&["b"]), "the person to keep is gone");
        assert!(!merge(ReviewState::Dismissed).person_merge_is_stale(&[]), "closed items are left alone");
        let question = item(ReviewKind::Question, ReviewState::Open, serde_json::json!({}));
        assert!(!question.person_merge_is_stale(&[]), "only people items can go stale this way");
    }

    #[tokio::test]
    async fn a_dismissed_key_is_remembered_and_the_inbox_has_a_limit() {
        let dir = TempDir::new().unwrap();
        let store = ReviewStore::new(open_surreal_connection(dir.path()).await.unwrap());

        let r = store.add(new_review("p1", "Same person?", Some("a|b"))).await.unwrap();
        assert!(store.key_exists("u", "a|b").await.unwrap());
        store.resolve("u", &r.id, ReviewState::Dismissed).await.unwrap();
        assert!(store.key_exists("u", "a|b").await.unwrap(), "dismissed pairs must not come back");
        assert!(!store.key_exists("u", "c|d").await.unwrap());

        assert!(store.add(new_review("p1", "   ", None)).await.is_err());
        for i in 0..MAX_OPEN_REVIEWS_PER_PROJECT {
            store.add(new_review("p2", &format!("item {i}"), None)).await.unwrap();
        }
        assert!(store.add(new_review("p2", "one too many", None)).await.is_err());
    }
}
