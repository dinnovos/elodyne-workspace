// ActivityStore — what actually happened in a project, read from git.
//
// Activity events are dated facts (a commit, a merge) imported read-only from the project's
// primary folder. They are high-volume and append-only, so they live in their own table and
// link to people (`person_id`) and modules (`module_ids`) instead of being knowledge nodes.
// A commit's record id is `[project_id, sha]`, so re-importing is idempotent.
//
// Also keeps the current branch heads (who is working on what right now) and the import
// state of each project.
//
// Design: docs/design/phase-2-living-project-map.md §5-§7.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

/// Default and maximum page size of `list`.
pub const DEFAULT_ACTIVITY_LIMIT: usize = 200;
pub const MAX_ACTIVITY_LIMIT: usize = 1000;
/// Rows written per query when storing a batch.
const WRITE_CHUNK: usize = 250;

pub const ACTIVITY_KIND_COMMIT: &str = "commit";
pub const ACTIVITY_KIND_MERGE: &str = "merge";

/// One commit (or merge) to store.
#[derive(Debug, Clone, Serialize)]
pub struct NewActivityEvent {
    pub sha:          String,
    pub kind:         String,
    pub author_name:  String,
    pub author_email: String,
    pub person_id:    Option<String>,
    /// RFC 3339.
    pub occurred_at:  String,
    pub title:        String,
    pub body:         String,
    /// Changed files relative to the project folder (capped by the importer).
    pub files:        Vec<String>,
    /// Number of changed files before capping.
    pub files_total:  usize,
    pub module_ids:   Vec<String>,
    /// Goals whose terms the commit mentions. Stored as automatic links in `activity_goal`;
    /// explicit links made earlier are kept.
    pub goal_ids:     Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityEvent {
    pub sha:          String,
    pub kind:         String,
    pub author_name:  String,
    pub author_email: String,
    pub person_id:    Option<String>,
    pub occurred_at:  String,
    pub title:        String,
    pub body:         String,
    pub files:        Vec<String>,
    pub files_total:  usize,
    pub module_ids:   Vec<String>,
    /// Goals this commit moves forward (term matches ∪ explicit links).
    pub goal_ids:     Vec<String>,
}

#[derive(Debug, Deserialize)]
struct EventRow {
    sha:          String,
    kind:         String,
    author_name:  String,
    author_email: String,
    #[serde(default)]
    person_id:    Option<String>,
    occurred_at:  SurrealDatetime,
    title:        String,
    #[serde(default)]
    body:         String,
    #[serde(default)]
    files:        Vec<String>,
    #[serde(default)]
    files_total:  usize,
    #[serde(default)]
    module_ids:   Vec<String>,
}

impl From<EventRow> for ActivityEvent {
    fn from(r: EventRow) -> Self {
        Self {
            sha: r.sha, kind: r.kind, author_name: r.author_name, author_email: r.author_email,
            person_id: r.person_id, occurred_at: r.occurred_at.0.to_rfc3339(), title: r.title,
            body: r.body, files: r.files, files_total: r.files_total, module_ids: r.module_ids,
            goal_ids: Vec::new(),
        }
    }
}

/// Filters for `ActivityStore::list`; every field is optional.
#[derive(Debug, Clone, Default)]
pub struct ActivityFilter {
    /// RFC 3339, inclusive.
    pub since:     Option<String>,
    /// RFC 3339, exclusive.
    pub until:     Option<String>,
    pub person_id: Option<String>,
    pub module_id: Option<String>,
    pub goal_id:   Option<String>,
    /// Only commits linked to no goal yet (what is left to classify).
    pub unlinked:  bool,
    pub limit:     Option<usize>,
}

/// A branch head: the latest commit on a local or remote-tracking branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBranch {
    pub name:           String,
    pub remote:         bool,
    pub sha:            String,
    /// RFC 3339.
    pub last_commit_at: String,
    pub author_name:    String,
    pub author_email:   String,
    pub person_id:      Option<String>,
    pub title:          String,
}

#[derive(Debug, Deserialize)]
struct BranchRow {
    name:           String,
    remote:         bool,
    sha:            String,
    last_commit_at: SurrealDatetime,
    author_name:    String,
    author_email:   String,
    #[serde(default)]
    person_id:      Option<String>,
    title:          String,
}

impl From<BranchRow> for GitBranch {
    fn from(r: BranchRow) -> Self {
        Self {
            name: r.name, remote: r.remote, sha: r.sha, last_commit_at: r.last_commit_at.0.to_rfc3339(),
            author_name: r.author_name, author_email: r.author_email, person_id: r.person_id, title: r.title,
        }
    }
}

/// When a project was last imported / fetched, and how it went.
#[allow(clippy::struct_field_names)] // "last_" is the meaning, not noise
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ImportState {
    pub last_import_at: Option<String>,
    pub last_fetch_at:  Option<String>,
    pub last_error:     Option<String>,
}

#[allow(clippy::struct_field_names)] // mirrors ImportState
#[derive(Debug, Deserialize)]
struct StateRow {
    #[serde(default)]
    last_import_at: Option<SurrealDatetime>,
    #[serde(default)]
    last_fetch_at:  Option<SurrealDatetime>,
    #[serde(default)]
    last_error:     Option<String>,
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

pub struct ActivityStore {
    db: SurrealDb,
}

impl ActivityStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    /// Stores commits; already-known ones (same project + sha) are overwritten with the same
    /// data, so importing twice changes nothing.
    pub async fn upsert_events(
        &self,
        user_id:    &str,
        project_id: &str,
        events:     &[NewActivityEvent],
    ) -> Result<usize, MemoryError> {
        for chunk in events.chunks(WRITE_CHUNK) {
            let rows = serde_json::to_value(chunk).map_err(|e| storage("serialize activity", e))?;
            self.db
                .query(
                    // Goal links: automatic ones the commit no longer matches go away, explicit
                    // ones stay (`manual ?? false` keeps an existing explicit link explicit).
                    "FOR $e IN $rows {
                        UPSERT type::thing('activity_event', [$pid, $e.sha]) SET
                            user_id = $uid, project_id = $pid, source = 'git',
                            sha = $e.sha, kind = $e.kind,
                            author_name = $e.author_name, author_email = $e.author_email,
                            person_id = $e.person_id,
                            occurred_at = <datetime> $e.occurred_at,
                            title = $e.title, body = $e.body,
                            files = $e.files, files_total = $e.files_total,
                            module_ids = $e.module_ids,
                            imported_at = time::now();
                        DELETE activity_goal WHERE project_id = $pid AND sha = $e.sha
                            AND manual = false AND goal_id NOTINSIDE $e.goal_ids;
                        UPDATE activity_goal SET person_id = $e.person_id,
                            occurred_at = <datetime> $e.occurred_at, kind = $e.kind
                            WHERE project_id = $pid AND sha = $e.sha RETURN NONE;
                        FOR $g IN $e.goal_ids {
                            UPSERT type::thing('activity_goal', [$pid, $g, $e.sha]) SET
                                user_id = $uid, project_id = $pid, goal_id = $g, sha = $e.sha,
                                person_id = $e.person_id, occurred_at = <datetime> $e.occurred_at,
                                kind = $e.kind, manual = manual ?? false
                                RETURN NONE;
                        };
                    };",
                )
                .bind(("rows", rows))
                .bind(("uid", user_id.to_string()))
                .bind(("pid", project_id.to_string()))
                .await
                .and_then(surrealdb::Response::check)
                .map_err(|e| storage("store activity", e))?;
        }
        Ok(events.len())
    }

    /// Newest first.
    pub async fn list(
        &self,
        user_id:    &str,
        project_id: &str,
        filter:     ActivityFilter,
    ) -> Result<Vec<ActivityEvent>, MemoryError> {
        // A goal's commits are read through the link table's index, not by scanning every
        // commit of the project.
        let from = if filter.goal_id.is_some() {
            "(SELECT VALUE type::thing('activity_event', [project_id, sha]) FROM activity_goal
                WHERE goal_id = $goal AND project_id = $pid AND user_id = $uid)"
        } else {
            "activity_event"
        };
        let mut clauses = vec!["user_id = $uid", "project_id = $pid"];
        if filter.since.is_some()     { clauses.push("occurred_at >= <datetime> $since"); }
        if filter.until.is_some()     { clauses.push("occurred_at < <datetime> $until"); }
        if filter.person_id.is_some() { clauses.push("person_id = $person"); }
        if filter.module_id.is_some() { clauses.push("module_ids CONTAINS $module"); }
        // Linked shas are read first and passed as a parameter: a subquery here would be
        // re-evaluated for every commit.
        let linked: Vec<String> = if filter.unlinked {
            clauses.push("sha NOTINSIDE $linked");
            let mut res = self.db
                .query("SELECT VALUE sha FROM activity_goal WHERE project_id = $pid AND user_id = $uid")
                .bind(("pid", project_id.to_string()))
                .bind(("uid", user_id.to_string()))
                .await
                .map_err(|e| storage("list linked activity", e))?;
            res.take(0).map_err(|e| storage("list linked activity deserialize", e))?
        } else {
            Vec::new()
        };
        let limit = filter.limit.unwrap_or(DEFAULT_ACTIVITY_LIMIT).clamp(1, MAX_ACTIVITY_LIMIT);
        let sql = format!(
            "SELECT * FROM {from} WHERE {} ORDER BY occurred_at DESC LIMIT {limit}",
            clauses.join(" AND "),
        );

        let mut q = self.db.query(sql)
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()));
        if let Some(v) = filter.since     { q = q.bind(("since", v)); }
        if let Some(v) = filter.until     { q = q.bind(("until", v)); }
        if let Some(v) = filter.person_id { q = q.bind(("person", v)); }
        if let Some(v) = filter.module_id { q = q.bind(("module", v)); }
        if let Some(v) = filter.goal_id   { q = q.bind(("goal", v)); }
        if filter.unlinked                { q = q.bind(("linked", linked)); }
        let mut res = q.await.map_err(|e| storage("list activity", e))?;
        let rows: Vec<EventRow> = res.take(0).map_err(|e| storage("list activity deserialize", e))?;
        let mut events: Vec<ActivityEvent> = rows.into_iter().map(ActivityEvent::from).collect();
        self.attach_goal_ids(project_id, user_id, &mut events).await?;
        Ok(events)
    }

    /// Fills `goal_ids` of listed events from the link table.
    async fn attach_goal_ids(&self, project_id: &str, user_id: &str, events: &mut [ActivityEvent]) -> Result<(), MemoryError> {
        #[derive(Deserialize)]
        struct LinkRow { sha: String, goal_id: String }
        if events.is_empty() {
            return Ok(());
        }
        let mut res = self.db
            .query("SELECT sha, goal_id FROM activity_goal WHERE project_id = $pid AND user_id = $uid AND sha IN $shas")
            .bind(("pid", project_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .bind(("shas", events.iter().map(|e| e.sha.clone()).collect::<Vec<_>>()))
            .await
            .map_err(|e| storage("list activity goals", e))?;
        let links: Vec<LinkRow> = res.take(0).map_err(|e| storage("list activity goals deserialize", e))?;
        for l in links {
            if let Some(e) = events.iter_mut().find(|e| e.sha == l.sha) {
                e.goal_ids.push(l.goal_id);
            }
        }
        Ok(())
    }

    /// Replaces the project's branch heads with the current ones.
    pub async fn replace_branches(
        &self,
        user_id:    &str,
        project_id: &str,
        branches:   &[GitBranch],
    ) -> Result<(), MemoryError> {
        let rows = serde_json::to_value(branches).map_err(|e| storage("serialize branches", e))?;
        self.db
            .query(
                "DELETE git_branch WHERE user_id = $uid AND project_id = $pid;
                 FOR $b IN $rows {
                    CREATE git_branch CONTENT {
                        user_id: $uid, project_id: $pid,
                        name: $b.name, remote: $b.remote, sha: $b.sha,
                        last_commit_at: <datetime> $b.last_commit_at,
                        author_name: $b.author_name, author_email: $b.author_email,
                        person_id: $b.person_id, title: $b.title
                    };
                 };",
            )
            .bind(("rows", rows))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("store branches", e))?;
        Ok(())
    }

    /// Branch heads, most recently active first.
    pub async fn list_branches(&self, user_id: &str, project_id: &str) -> Result<Vec<GitBranch>, MemoryError> {
        let mut res = self.db
            .query("SELECT * FROM git_branch WHERE user_id = $uid AND project_id = $pid ORDER BY last_commit_at DESC")
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("list branches", e))?;
        let rows: Vec<BranchRow> = res.take(0).map_err(|e| storage("list branches deserialize", e))?;
        Ok(rows.into_iter().map(GitBranch::from).collect())
    }

    pub async fn import_state(&self, project_id: &str) -> Result<ImportState, MemoryError> {
        let mut res = self.db
            .query("SELECT * FROM type::thing('git_import_state', $pid)")
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("import state", e))?;
        let rows: Vec<StateRow> = res.take(0).map_err(|e| storage("import state deserialize", e))?;
        Ok(rows.into_iter().next().map(|r| ImportState {
            last_import_at: r.last_import_at.map(|d| d.0.to_rfc3339()),
            last_fetch_at:  r.last_fetch_at.map(|d| d.0.to_rfc3339()),
            last_error:     r.last_error,
        }).unwrap_or_default())
    }

    /// Records an import attempt: success stamps `last_import_at` (and `last_fetch_at` when a
    /// fetch ran) and clears the error; failure only records the error.
    pub async fn record_import(
        &self,
        user_id:    &str,
        project_id: &str,
        fetched:    bool,
        error:      Option<&str>,
    ) -> Result<(), MemoryError> {
        let sets = match (error, fetched) {
            (Some(_), _) => "last_error = $err",
            (None, true) => "last_import_at = time::now(), last_fetch_at = time::now(), last_error = NONE",
            (None, false) => "last_import_at = time::now(), last_error = NONE",
        };
        self.db
            .query(format!(
                "UPSERT type::thing('git_import_state', $pid) SET user_id = $uid, project_id = $pid, {sets}"
            ))
            .bind(("pid", project_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .bind(("err", error.unwrap_or_default().to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("record import", e))?;
        Ok(())
    }

    /// Removes everything imported for a project (used when the project is deleted).
    pub async fn delete_project(&self, project_id: &str) -> Result<(), MemoryError> {
        self.db
            .query(
                "DELETE activity_event WHERE project_id = $pid;
                 DELETE git_branch WHERE project_id = $pid;
                 DELETE type::thing('git_import_state', $pid);",
            )
            .bind(("pid", project_id.to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("delete project activity", e))?;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "u";
    const PID: &str = "p1";

    fn event(sha: &str, at: &str, person: Option<&str>, modules: &[&str]) -> NewActivityEvent {
        NewActivityEvent {
            sha: sha.into(), kind: ACTIVITY_KIND_COMMIT.into(), author_name: "Ana".into(),
            author_email: "ana@x.io".into(), person_id: person.map(Into::into), occurred_at: at.into(),
            title: format!("commit {sha}"), body: String::new(), files: vec!["src/a.rs".into()],
            files_total: 1, module_ids: modules.iter().map(|m| (*m).to_string()).collect(),
            goal_ids: vec![],
        }
    }

    async fn store() -> (TempDir, ActivityStore) {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        (dir, ActivityStore::new(db))
    }

    #[tokio::test]
    async fn import_is_idempotent_and_lists_newest_first() {
        let (_d, s) = store().await;
        let batch = vec![
            event("aaa", "2026-11-01T10:00:00+00:00", Some("person:ana"), &["m1"]),
            event("bbb", "2026-11-03T10:00:00-03:00", None, &[]),
        ];
        s.upsert_events(UID, PID, &batch).await.unwrap();
        s.upsert_events(UID, PID, &batch).await.unwrap();

        let all = s.list(UID, PID, ActivityFilter::default()).await.unwrap();
        assert_eq!(all.iter().map(|e| e.sha.as_str()).collect::<Vec<_>>(), vec!["bbb", "aaa"]);
        assert!(s.list(UID, "other", ActivityFilter::default()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn filters_by_time_person_and_module() {
        let (_d, s) = store().await;
        s.upsert_events(UID, PID, &[
            event("a", "2026-10-01T00:00:00Z", Some("ana"), &["m1"]),
            event("b", "2026-11-01T00:00:00Z", Some("bob"), &["m2"]),
            event("c", "2026-11-10T00:00:00Z", Some("ana"), &["m1", "m2"]),
        ]).await.unwrap();

        let shas = |v: Vec<ActivityEvent>| v.into_iter().map(|e| e.sha).collect::<Vec<_>>();
        let since = ActivityFilter { since: Some("2026-10-15T00:00:00Z".into()), ..Default::default() };
        assert_eq!(shas(s.list(UID, PID, since).await.unwrap()), vec!["c", "b"]);
        let ana = ActivityFilter { person_id: Some("ana".into()), ..Default::default() };
        assert_eq!(shas(s.list(UID, PID, ana).await.unwrap()), vec!["c", "a"]);
        let m2 = ActivityFilter { module_id: Some("m2".into()), limit: Some(1), ..Default::default() };
        assert_eq!(shas(s.list(UID, PID, m2).await.unwrap()), vec!["c"]);
    }

    #[tokio::test]
    async fn branches_are_replaced_and_state_recorded() {
        let (_d, s) = store().await;
        let branch = |name: &str, at: &str| GitBranch {
            name: name.into(), remote: false, sha: "x".into(), last_commit_at: at.into(),
            author_name: "Ana".into(), author_email: "ana@x.io".into(), person_id: None, title: "t".into(),
        };
        s.replace_branches(UID, PID, &[branch("old", "2026-01-01T00:00:00Z")]).await.unwrap();
        s.replace_branches(UID, PID, &[branch("a", "2026-02-01T00:00:00Z"), branch("b", "2026-03-01T00:00:00Z")]).await.unwrap();
        let names: Vec<String> = s.list_branches(UID, PID).await.unwrap().into_iter().map(|b| b.name).collect();
        assert_eq!(names, vec!["b", "a"]);

        assert!(s.import_state(PID).await.unwrap().last_import_at.is_none());
        s.record_import(UID, PID, true, None).await.unwrap();
        let st = s.import_state(PID).await.unwrap();
        assert!(st.last_import_at.is_some() && st.last_fetch_at.is_some() && st.last_error.is_none());
        s.record_import(UID, PID, false, Some("boom")).await.unwrap();
        let st = s.import_state(PID).await.unwrap();
        assert_eq!(st.last_error.as_deref(), Some("boom"));
        assert!(st.last_import_at.is_some(), "a failed attempt keeps the last good import time");

        s.delete_project(PID).await.unwrap();
        assert!(s.list_branches(UID, PID).await.unwrap().is_empty());
    }
}
