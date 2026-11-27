// Project activity read from git: import + REST.
//
//   GET  /api/v1/projects/{id}/activity          events, newest first (reads git in the background when
//                                                new or stale; `importing` says so)
//   POST /api/v1/projects/{id}/activity/refresh  import now; {"fetch": true} also runs git fetch
//   GET  /api/v1/projects/{id}/branches          current branch heads, most recent first
//
// The import reads the project's primary folder (read-only, see `git_reader`), links each
// commit to its author (a person, matched by email) and to the components whose anchors it
// touches, and stores it as an activity event. Nobody has to do anything for their work to
// show up. Direction: docs/requirements-draft.md.

use std::collections::HashMap;
use std::path::PathBuf;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    ActivityFilter, GitBranch, NewActivityEvent, RootRole, ACTIVITY_KIND_COMMIT, ACTIVITY_KIND_MERGE,
};

use crate::git_reader;
use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

/// How far back the first import of a project goes.
const INITIAL_HISTORY_DAYS: i64 = 180;
/// Re-read this much before the last import, to catch commits with older author dates
/// (rebases, late pushes). Duplicates are harmless: imports are idempotent.
const REIMPORT_OVERLAP_DAYS: i64 = 7;
/// Upper bound of commits read in one import.
const MAX_COMMITS_PER_IMPORT: usize = 5_000;
/// Files kept per event (the total is kept too).
const MAX_FILES_PER_EVENT: usize = 200;
const MAX_BODY_CHARS: usize = 4_000;
/// A listing older than this triggers a quick import (no fetch) first.
const STALE_AFTER_MINUTES: i64 = 5;
/// Canvas channel resource name for activity changes.
const ACTIVITY_RESOURCE: &str = "activity";

#[derive(Debug, Serialize)]
pub struct ImportSummary {
    pub commits:  usize,
    pub branches: usize,
    pub fetched:  bool,
}

fn truncate_chars(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((idx, _)) => format!("{}…", &s[..idx]),
        None => s.to_string(),
    }
}

/// Imports the project's git history. Serialized by `state.git_import_lock` so two imports
/// never interleave.
pub(crate) async fn import_project(state: &AppState, project_id: &str, fetch: bool) -> Result<ImportSummary, String> {
    let _guard = state.git_import_lock.lock().await;
    let people_before = state.people.list(&state.user_id).await.map(|p| p.len()).ok();
    let result = import_locked(state, project_id, fetch).await;
    let error = result.as_ref().err().map(String::as_str);
    if let Err(e) = state.activity.record_import(&state.user_id, project_id, fetch, error).await {
        tracing::warn!(error = %e, "could not record the git import state");
    }
    if result.is_ok() {
        broadcast_data_changed(&state.canvas_channel, ACTIVITY_RESOURCE);
        // Authors found in git become people: screens that already loaded the people list
        // would otherwise show them as "someone" until the next reload.
        let people_after = state.people.list(&state.user_id).await.map(|p| p.len()).ok();
        if people_before != people_after {
            broadcast_data_changed(&state.canvas_channel, "people");
        }
    }
    result
}

async fn import_locked(state: &AppState, project_id: &str, fetch: bool) -> Result<ImportSummary, String> {
    let uid = &state.user_id;
    let project = state.projects.get(project_id).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("project '{project_id}' not found"))?;
    let primary = project.roots.iter()
        .find(|r| r.role == RootRole::Primary)
        .ok_or("the project has no folder — link one to read its git history")?;
    let root = PathBuf::from(&primary.path);
    if !root.is_dir() {
        return Err(format!("folder '{}' does not exist or is not reachable", primary.path));
    }
    if !git_reader::is_repository(&root).await {
        return Err(format!("'{}' is not a git repository", primary.path));
    }

    if fetch {
        git_reader::fetch(&root).await?;
    }

    // The repository's own identity is the Elodyne user.
    if let Some(email) = git_reader::identity_email(&root).await {
        let self_name = crate::routes::people::self_name(state).await;
        if let Err(e) = state.people.link_self_email(uid, &email, &self_name).await {
            tracing::warn!(error = %e, "could not link the repository's git identity to the user");
        }
    }

    let previous = state.activity.import_state(project_id).await.map_err(|e| e.to_string())?;
    let since: DateTime<Utc> = previous.last_import_at.as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map_or_else(
            || Utc::now() - Duration::days(INITIAL_HISTORY_DAYS),
            |d| d.with_timezone(&Utc) - Duration::days(REIMPORT_OVERLAP_DAYS),
        );
    let since_arg = since.to_rfc3339();

    let commits = git_reader::read_commits(&root, Some(&since_arg), MAX_COMMITS_PER_IMPORT).await?;

    let mut people: HashMap<String, String> = HashMap::new();
    let mut person_for = async |name: &str, email: &str| -> Result<String, String> {
        let key = email.trim().to_lowercase();
        if let Some(id) = people.get(&key) {
            return Ok(id.clone());
        }
        let id = state.people.resolve_git_author(uid, name, email).await.map_err(|e| e.to_string())?;
        people.insert(key, id.clone());
        Ok(id)
    };

    let mut events = Vec::with_capacity(commits.len());
    for c in &commits {
        // Every author becomes a person (or is recognised as one); who wrote the commit is
        // computed from the email when it is read, never stored.
        person_for(&c.author_name, &c.author_email).await?;
        events.push(NewActivityEvent {
            sha:          c.sha.clone(),
            kind:         if c.parents > 1 { ACTIVITY_KIND_MERGE } else { ACTIVITY_KIND_COMMIT }.to_string(),
            author_name:  c.author_name.clone(),
            author_email: c.author_email.to_lowercase(),
            occurred_at:  c.authored_at.clone(),
            title:        truncate_chars(&c.subject, MAX_BODY_CHARS),
            body:         truncate_chars(&c.body, MAX_BODY_CHARS),
            files:        c.files.iter().take(MAX_FILES_PER_EVENT).cloned().collect(),
            files_total:  c.files.len(),
        });
    }
    state.activity.upsert_events(uid, project_id, &events).await.map_err(|e| e.to_string())?;

    // Branch heads active in the imported window: who is working on what right now.
    let refs = dedupe_local_copies(git_reader::read_refs(&root).await?);
    let mut branches = Vec::new();
    for r in refs.into_iter().filter(|r| {
        DateTime::parse_from_rfc3339(&r.committed_at).is_ok_and(|d| d.with_timezone(&Utc) >= since)
    }) {
        person_for(&r.author_name, &r.author_email).await?;
        branches.push(GitBranch {
            name: r.name, remote: r.remote, sha: r.sha, last_commit_at: r.committed_at,
            author_name: r.author_name, author_email: r.author_email.to_lowercase(),
            person_id: None, title: truncate_chars(&r.subject, MAX_BODY_CHARS),
        });
    }
    state.activity.replace_branches(uid, project_id, &branches).await.map_err(|e| e.to_string())?;

    tracing::info!(project_id, commits = events.len(), branches = branches.len(), fetched = fetch, "git activity imported");
    Ok(ImportSummary { commits: events.len(), branches: branches.len(), fetched: fetch })
}

/// Drops a local branch when a remote-tracking branch with the same name (after the
/// remote prefix) points at the same commit: it is the same work, and the remote one is
/// what the team shares.
fn dedupe_local_copies(refs: Vec<git_reader::GitRef>) -> Vec<git_reader::GitRef> {
    let remote_heads: std::collections::HashSet<(String, String)> = refs.iter()
        .filter(|r| r.remote)
        .filter_map(|r| r.name.split_once('/').map(|(_, name)| (name.to_string(), r.sha.clone())))
        .collect();
    refs.into_iter()
        .filter(|r| r.remote || !remote_heads.contains(&(r.name.clone(), r.sha.clone())))
        .collect()
}

/// Imports running per project (background refreshes and manual ones), so the screens can say
/// "reading the history…" instead of showing an empty list as if nothing had happened.
static IMPORTING: std::sync::LazyLock<std::sync::Mutex<HashMap<String, usize>>> =
    std::sync::LazyLock::new(Default::default);

/// Marks a project as importing until dropped.
struct ImportGuard(String);

impl Drop for ImportGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = IMPORTING.lock() {
            if let Some(n) = map.get_mut(&self.0) {
                *n -= 1;
                if *n == 0 {
                    map.remove(&self.0);
                }
            }
        }
    }
}

fn begin_import(project_id: &str) -> ImportGuard {
    if let Ok(mut map) = IMPORTING.lock() {
        *map.entry(project_id.to_string()).or_insert(0) += 1;
    }
    ImportGuard(project_id.to_string())
}

/// `None` when an import of this project is already running (one at a time is enough).
fn try_begin_background_import(project_id: &str) -> Option<ImportGuard> {
    let mut map = IMPORTING.lock().ok()?;
    if map.contains_key(project_id) {
        return None;
    }
    map.insert(project_id.to_string(), 1);
    Some(ImportGuard(project_id.to_string()))
}

pub(crate) fn is_importing(project_id: &str) -> bool {
    IMPORTING.lock().is_ok_and(|map| map.contains_key(project_id))
}

/// Runs an import that a dropped request can't cancel: a closed tab, a reload or a client
/// timeout would otherwise abort it half way, and the next request would start over.
pub(crate) async fn import_detached(state: &AppState, project_id: &str, fetch: bool) -> Result<ImportSummary, String> {
    let state = state.clone();
    let project_id = project_id.to_string();
    tokio::spawn(async move {
        let _guard = begin_import(&project_id);
        import_project(&state, &project_id, fetch).await
    })
    .await
    .map_err(|e| format!("the import task stopped unexpectedly: {e}"))?
}

fn start_background_import(state: &AppState, project_id: &str) {
    let Some(guard) = try_begin_background_import(project_id) else { return };
    let state = state.clone();
    let project_id = project_id.to_string();
    tokio::spawn(async move {
        let _guard = guard;
        if let Err(e) = import_project(&state, &project_id, false).await {
            tracing::warn!(error = %e, "background git refresh failed");
        }
    });
}

/// What `refresh_if_stale` found.
pub(crate) struct Refresh {
    /// Why the history can't be read (no folder...), for the user.
    pub error:     Option<String>,
    /// An import is running: what is stored may be incomplete.
    pub importing: bool,
}

/// Keeps a project's activity current when someone looks at it. Never makes the caller wait:
/// a first-ever import (which can take a minute on a big repository) and a stale refresh both
/// run in the background, and the screens refresh themselves through the data-changed event.
pub(crate) async fn refresh_if_stale(state: &AppState, project_id: &str) -> Refresh {
    let last = state.activity.import_state(project_id).await.ok().and_then(|s| s.last_import_at);
    let stale = last.as_deref().is_none_or(|l| {
        DateTime::parse_from_rfc3339(l)
            .map_or(true, |d| Utc::now() - d.with_timezone(&Utc) >= Duration::minutes(STALE_AFTER_MINUTES))
    });
    if stale {
        // Without a folder there is nothing to read: say so now instead of "importing".
        let has_folder = state.projects.get(project_id).await.ok().flatten()
            .is_some_and(|p| p.roots.iter().any(|r| r.role == RootRole::Primary));
        if !has_folder {
            return Refresh {
                error: Some("the project has no folder — link one to read its git history".into()),
                importing: false,
            };
        }
        start_background_import(state, project_id);
    }
    Refresh { error: None, importing: is_importing(project_id) }
}

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ActivityQuery {
    pub since:     Option<String>,
    pub until:     Option<String>,
    pub person_id: Option<String>,
    /// A component (id or name): only commits touching its anchors.
    pub component_id: Option<String>,
    pub limit:     Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct RefreshBody {
    #[serde(default)]
    pub fetch: bool,
}

fn error(status: StatusCode, msg: &dyn std::fmt::Display) -> Response {
    (status, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

async fn ensure_project(state: &AppState, id: &str) -> Option<Response> {
    match state.projects.get(id).await {
        Ok(Some(_)) => None,
        Ok(None) => Some(error(StatusCode::NOT_FOUND, &format!("project '{id}' not found"))),
        Err(e) => Some(error(StatusCode::INTERNAL_SERVER_ERROR, &e)),
    }
}

/// The emails of a person, to filter commits by who wrote them.
pub(crate) async fn person_emails(state: &AppState, person_id: &str) -> Result<Vec<String>, String> {
    let person = state.people.get(&state.user_id, person_id).await.map_err(|e| e.to_string())?
        .ok_or_else(|| format!("person '{person_id}' not found"))?;
    Ok(person.emails)
}

/// Fills in who wrote each commit and who owns each branch, from the people's emails.
pub(crate) async fn attach_people(
    state:    &AppState,
    events:   &mut [elodyne_memory::ActivityEvent],
    branches: &mut [GitBranch],
) {
    let Ok(by_email) = state.people.by_email(&state.user_id).await else { return };
    for e in events.iter_mut() {
        e.person_id = by_email.get(&e.author_email.to_lowercase()).map(|p| p.id.clone());
    }
    for b in branches.iter_mut() {
        b.person_id = by_email.get(&b.author_email.to_lowercase()).map(|p| p.id.clone());
    }
}

/// The anchors of a component (id or name) as a filter on its project's commits, which come
/// from the project's primary folder.
pub(crate) async fn component_files(state: &AppState, project_id: &str, component: &str) -> Result<elodyne_memory::GlobSet, String> {
    let project = state.projects.get(project_id).await.map_err(|e| e.to_string())?
        .ok_or_else(|| format!("project '{project_id}' not found"))?;
    let ids = state.components.resolve_refs(&state.user_id, project_id, &[component.to_string()]).await
        .map_err(|e| e.to_string())?;
    let Some(primary) = project.roots.iter().find(|r| r.role == RootRole::Primary) else {
        return Ok(elodyne_memory::GlobSet::empty());
    };
    let matcher = state.components.matcher(&state.user_id, project_id, &primary.id).await.map_err(|e| e.to_string())?;
    Ok(ids.first().and_then(|id| matcher.set_for(id)).unwrap_or_else(elodyne_memory::GlobSet::empty))
}

/// GET /api/v1/projects/{id}/activity
pub async fn list(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<ActivityQuery>) -> impl IntoResponse {
    if let Some(resp) = ensure_project(&state, &id).await {
        return resp;
    }
    let refresh = refresh_if_stale(&state, &id).await;
    let author_emails = match q.person_id.as_deref() {
        Some(pid) => match person_emails(&state, pid).await {
            Ok(emails) => Some(emails),
            Err(e) => return error(StatusCode::NOT_FOUND, &e),
        },
        None => None,
    };
    let files_matching = match q.component_id.as_deref() {
        Some(c) => match component_files(&state, &id, c).await {
            Ok(set) => Some(set),
            Err(e) => return error(StatusCode::NOT_FOUND, &e),
        },
        None => None,
    };
    let filter = ActivityFilter {
        since: q.since, until: q.until, author_emails, files_matching, limit: q.limit,
    };
    let mut events = match state.activity.list(&state.user_id, &id, filter).await {
        Ok(v) => v,
        Err(e) => return error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    attach_people(&state, &mut events, &mut []).await;
    let import = state.activity.import_state(&id).await.unwrap_or_default();
    Json(serde_json::json!({
        "events": events, "import": import, "import_error": refresh.error, "importing": refresh.importing,
    })).into_response()
}

/// POST /api/v1/projects/{id}/activity/refresh
pub async fn refresh(State(state): State<AppState>, Path(id): Path<String>, body: Option<Json<RefreshBody>>) -> impl IntoResponse {
    if let Some(resp) = ensure_project(&state, &id).await {
        return resp;
    }
    let fetch = body.is_some_and(|Json(b)| b.fetch);
    match import_detached(&state, &id, fetch).await {
        Ok(summary) => Json(serde_json::json!(summary)).into_response(),
        Err(e) => error(StatusCode::UNPROCESSABLE_ENTITY, &e),
    }
}

/// GET /api/v1/projects/{id}/branches
pub async fn branches(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    if let Some(resp) = ensure_project(&state, &id).await {
        return resp;
    }
    let refresh = refresh_if_stale(&state, &id).await;
    match state.activity.list_branches(&state.user_id, &id).await {
        Ok(mut b) => {
            attach_people(&state, &mut [], &mut b).await;
            Json(serde_json::json!({
            "branches": b, "import_error": refresh.error, "importing": refresh.importing,
            })).into_response()
        }
        Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

#[cfg(test)]
mod tests {
    use super::truncate_chars;

    #[test]
    fn local_copies_of_remote_branches_are_dropped_only_when_identical() {
        let r = |name: &str, remote: bool, sha: &str| crate::git_reader::GitRef {
            name: name.into(), remote, sha: sha.into(), committed_at: String::new(),
            author_name: String::new(), author_email: String::new(), subject: String::new(),
        };
        let kept = super::dedupe_local_copies(vec![
            r("feat/a", false, "1"), r("origin/feat/a", true, "1"),   // same → local dropped
            r("feat/b", false, "2"), r("origin/feat/b", true, "3"),   // diverged → both kept
            r("local-only", false, "4"),
        ]);
        let names: Vec<&str> = kept.iter().map(|g| g.name.as_str()).collect();
        assert_eq!(names, vec!["origin/feat/a", "feat/b", "origin/feat/b", "local-only"]);
    }

    #[test]
    fn truncates_on_char_boundaries() {
        assert_eq!(truncate_chars("ñandú", 3), "ñan…");
        assert_eq!(truncate_chars("ok", 5), "ok");
    }
}
