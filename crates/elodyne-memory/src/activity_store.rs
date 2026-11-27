// ActivityStore — what actually happened in a project, read from git.
//
// Activity events are dated facts (a commit, a merge) imported read-only from the project's
// primary folder. They are high-volume and append-only, so they live in their own table and
// carry the files they touched. Who wrote a commit and which components it touched are not
// stored: they are computed from the author email (people's identities) and from the files
// (components' anchors) when commits are read, so fixing either fixes every commit.
// A commit's record id is `[project_id, sha]`, so re-importing is idempotent.
//
// Also keeps the current branch heads (who is working on what right now) and the import
// state of each project.
//
// Direction: docs/requirements-draft.md.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::surreal_db::SurrealDb;
use crate::error::MemoryError;

/// Default and maximum page size of `list`.
pub const DEFAULT_ACTIVITY_LIMIT: usize = 200;
pub const MAX_ACTIVITY_LIMIT: usize = 1000;
/// Commits read when filtering by files, which is done after reading.
const MAX_FILE_FILTER_SCAN: usize = 5000;
/// Shortest sha prefix that identifies a commit when resolving references.
pub const MIN_SHA_PREFIX: usize = 7;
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
    /// RFC 3339.
    pub occurred_at:  String,
    pub title:        String,
    pub body:         String,
    /// Changed files relative to the project folder (capped by the importer).
    pub files:        Vec<String>,
    /// Number of changed files before capping.
    pub files_total:  usize,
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
}

#[derive(Debug, Deserialize)]
struct EventRow {
    sha:          String,
    kind:         String,
    author_name:  String,
    author_email: String,
    occurred_at:  SurrealDatetime,
    title:        String,
    #[serde(default)]
    body:         String,
    #[serde(default)]
    files:        Vec<String>,
    #[serde(default)]
    files_total:  usize,
}

impl From<EventRow> for ActivityEvent {
    fn from(r: EventRow) -> Self {
        Self {
            sha: r.sha, kind: r.kind, author_name: r.author_name, author_email: r.author_email,
            person_id: None, occurred_at: r.occurred_at.0.to_rfc3339(), title: r.title,
            body: r.body, files: r.files, files_total: r.files_total,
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
    /// Only commits by these emails (a person's identities).
    pub author_emails: Option<Vec<String>>,
    /// Only commits touching a file these globs match (a component's anchors).
    pub files_matching: Option<globset::GlobSet>,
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
    title:          String,
}

impl From<BranchRow> for GitBranch {
    fn from(r: BranchRow) -> Self {
        Self {
            name: r.name, remote: r.remote, sha: r.sha, last_commit_at: r.last_commit_at.0.to_rfc3339(),
            author_name: r.author_name, author_email: r.author_email, person_id: None, title: r.title,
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
                    "FOR $e IN $rows {
                        UPSERT type::thing('activity_event', [$pid, $e.sha]) SET
                            user_id = $uid, project_id = $pid, source = 'git',
                            sha = $e.sha, kind = $e.kind,
                            author_name = $e.author_name, author_email = $e.author_email,
                            occurred_at = <datetime> $e.occurred_at,
                            title = $e.title, body = $e.body,
                            files = $e.files, files_total = $e.files_total,
                            imported_at = time::now();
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
        let mut clauses = vec!["user_id = $uid", "project_id = $pid"];
        if filter.since.is_some()     { clauses.push("occurred_at >= <datetime> $since"); }
        if filter.until.is_some()     { clauses.push("occurred_at < <datetime> $until"); }
        if filter.author_emails.is_some() { clauses.push("string::lowercase(author_email) INSIDE $emails"); }
        let limit = filter.limit.unwrap_or(DEFAULT_ACTIVITY_LIMIT).clamp(1, MAX_ACTIVITY_LIMIT);
        let matching = filter.files_matching.clone();
        let scan = if matching.is_some() { MAX_FILE_FILTER_SCAN } else { limit };
        let sql = format!(
            "SELECT * FROM activity_event WHERE {} ORDER BY occurred_at DESC LIMIT {scan}",
            clauses.join(" AND "),
        );

        let mut q = self.db.query(sql)
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()));
        if let Some(v) = filter.since     { q = q.bind(("since", v)); }
        if let Some(v) = filter.until     { q = q.bind(("until", v)); }
        if let Some(v) = filter.author_emails { q = q.bind(("emails", v.iter().map(|e| e.to_lowercase()).collect::<Vec<_>>())); }
        let mut res = q.await.map_err(|e| storage("list activity", e))?;
        let rows: Vec<EventRow> = res.take(0).map_err(|e| storage("list activity deserialize", e))?;
        let mut events: Vec<ActivityEvent> = rows.into_iter().map(ActivityEvent::from).collect();
        if let Some(set) = matching {
            events.retain(|e| e.files.iter().any(|f| set.is_match(f)));
            events.truncate(limit);
        }
        Ok(events)
    }

    /// When each commit of a project since `since` happened (RFC 3339), with no page limit:
    /// only the dates are read, for activity charts.
    pub async fn times_since(&self, user_id: &str, project_id: &str, since: &str) -> Result<Vec<String>, MemoryError> {
        #[derive(Deserialize)]
        struct Row { occurred_at: SurrealDatetime }
        let mut res = self.db
            .query("SELECT occurred_at FROM activity_event WHERE user_id = $uid AND project_id = $pid
                      AND occurred_at >= <datetime> $since")
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("since", since.to_string()))
            .await
            .map_err(|e| storage("activity times", e))?;
        let rows: Vec<Row> = res.take(0).map_err(|e| storage("activity times deserialize", e))?;
        Ok(rows.into_iter().map(|r| r.occurred_at.0.to_rfc3339()).collect())
    }

    /// The commits of a project whose sha starts with one of `prefixes` (7 or more hex digits; a
    /// shorter or non-hex prefix names nothing). One read for all of them, not one per prefix. A
    /// prefix that several commits share is the caller's to treat as ambiguous.
    pub async fn commits_by_prefixes(
        &self,
        user_id:    &str,
        project_id: &str,
        prefixes:   &[String],
    ) -> Result<Vec<ActivityEvent>, MemoryError> {
        let prefixes: Vec<String> = prefixes.iter()
            .map(|p| p.trim().to_lowercase())
            .filter(|p| p.len() >= MIN_SHA_PREFIX && p.chars().all(|c| c.is_ascii_hexdigit()))
            .collect();
        if prefixes.is_empty() {
            return Ok(Vec::new());
        }
        let conditions: Vec<String> = (0..prefixes.len()).map(|i| format!("string::starts_with(sha, $p{i})")).collect();
        let sql = format!(
            "SELECT * FROM activity_event WHERE user_id = $uid AND project_id = $pid AND ({})",
            conditions.join(" OR ")
        );
        let mut q = self.db.query(sql)
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()));
        for (i, p) in prefixes.into_iter().enumerate() {
            q = q.bind((format!("p{i}"), p));
        }
        let mut res = q.await.map_err(|e| storage("find commits", e))?;
        let rows: Vec<EventRow> = res.take(0).map_err(|e| storage("find commits deserialize", e))?;
        Ok(rows.into_iter().map(ActivityEvent::from).collect())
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
                        title: $b.title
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

    fn event(sha: &str, at: &str, email: &str, files: &[&str]) -> NewActivityEvent {
        NewActivityEvent {
            sha: sha.into(), kind: ACTIVITY_KIND_COMMIT.into(), author_name: "Ana".into(),
            author_email: email.into(), occurred_at: at.into(),
            title: format!("commit {sha}"), body: String::new(),
            files: files.iter().map(|f| (*f).to_string()).collect(), files_total: files.len(),
        }
    }

    async fn store() -> (TempDir, ActivityStore) {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        (dir, ActivityStore::new(db))
    }

    #[tokio::test]
    async fn commits_resolve_by_prefix_within_one_project_and_ambiguity_shows() {
        let (_d, s) = store().await;
        s.upsert_events(UID, PID, &[
            event("abcdef1230000", "2026-11-01T10:00:00+00:00", "ana@x.io", &[]),
            event("abcdef1239999", "2026-11-02T10:00:00+00:00", "ana@x.io", &[]),
            event("1111111aaaaaa", "2026-11-03T10:00:00+00:00", "ana@x.io", &[]),
        ]).await.unwrap();
        s.upsert_events(UID, "p2", &[event("2222222bbbbbb", "2026-11-04T10:00:00+00:00", "ana@x.io", &[])]).await.unwrap();

        let found = s.commits_by_prefixes(UID, PID, &["1111111".into(), "ABCDEF123".into(), "2222222".into(), "abc".into(), "zzzzzzz".into()]).await.unwrap();
        let mut shas: Vec<&str> = found.iter().map(|e| e.sha.as_str()).collect();
        shas.sort_unstable();
        // The shared prefix returns both commits (ambiguous); another project's commit, a prefix
        // under 7 digits and a non-hex prefix return nothing.
        assert_eq!(shas, ["1111111aaaaaa", "abcdef1230000", "abcdef1239999"]);
        assert!(s.commits_by_prefixes(UID, PID, &[]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn import_is_idempotent_and_lists_newest_first() {
        let (_d, s) = store().await;
        let batch = vec![
            event("aaa", "2026-11-01T10:00:00+00:00", "ana@x.io", &["src/cart/b.rs"]),
            event("bbb", "2026-11-03T10:00:00-03:00", "bob@x.io", &[]),
        ];
        s.upsert_events(UID, PID, &batch).await.unwrap();
        s.upsert_events(UID, PID, &batch).await.unwrap();

        let all = s.list(UID, PID, ActivityFilter::default()).await.unwrap();
        assert_eq!(all.iter().map(|e| e.sha.as_str()).collect::<Vec<_>>(), vec!["bbb", "aaa"]);
        assert!(s.list(UID, "other", ActivityFilter::default()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn filters_by_time_person_and_files() {
        let (_d, s) = store().await;
        s.upsert_events(UID, PID, &[
            event("a", "2026-10-01T00:00:00Z", "ana@x.io", &["src/cart/b.rs"]),
            event("b", "2026-11-01T00:00:00Z", "bob@x.io", &["src/pay/c.rs"]),
            event("c", "2026-11-10T00:00:00Z", "Ana@Corp.io", &["src/pay/a.rs", "src/cart/b.rs"]),
        ]).await.unwrap();

        let shas = |v: Vec<ActivityEvent>| v.into_iter().map(|e| e.sha).collect::<Vec<_>>();
        let since = ActivityFilter { since: Some("2026-10-15T00:00:00Z".into()), ..Default::default() };
        assert_eq!(shas(s.list(UID, PID, since).await.unwrap()), vec!["c", "b"]);
        // A person is all of their emails, whatever their case.
        let ana = ActivityFilter { author_emails: Some(vec!["ana@x.io".into(), "ana@corp.io".into()]), ..Default::default() };
        assert_eq!(shas(s.list(UID, PID, ana).await.unwrap()), vec!["c", "a"]);
        let pay = globset::GlobSetBuilder::new().add(globset::Glob::new("src/pay/**").unwrap()).build().unwrap();
        let m2 = ActivityFilter { files_matching: Some(pay), limit: Some(1), ..Default::default() };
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

    }
}
