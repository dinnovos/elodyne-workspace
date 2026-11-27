// ProjectStore — the projects of a user, each with its folders (roots).
//
// A project is the container of everything else: entities, relations, git activity and the
// review inbox all carry its `project_id`. It lives in its own `project` table (it is not an
// entity of the memory graph).
//
// Resolution: callers identify a project via one of three alternative inputs — `project_id`,
// `project_path`, or `project_name`. The resolver picks the right one according to a fixed
// priority. A path matches against every root (folder) of every project — see `project_roots`.

use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;
use uuid::Uuid;

use crate::error::MemoryError;
use crate::project_roots::{self, NewProjectRoot, ProjectRoot, ProjectRootPatch, RootRole};
use crate::surreal_db::SurrealDb;

// ---------------------------------------------------------------------------
// Limits and validation
// ---------------------------------------------------------------------------

pub const MAX_NAME_LEN:          usize = 200;
pub const MAX_PATH_LEN:          usize = 4096;
pub const MAX_PROJECTS_PER_USER: usize = 1000;
pub const MAX_TEXT_LEN:          usize = 5_000;
pub const DEFAULT_COLOR:         &str  = "#6366f1";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id:          String,
    pub user_id:     String,
    pub name:        String,
    pub color:       String,
    /// Path of the primary root, if the project has one.
    pub path:        Option<String>,
    /// Every folder of the project; at most one has `role = primary`.
    pub roots:       Vec<ProjectRoot>,
    pub description: Option<String>,
    pub stack:       Option<String>,
    pub conventions: Option<String>,
    pub created_at:  String,
    pub updated_at:  String,
}

#[derive(Debug, Clone)]
pub struct NewProject {
    pub user_id:     String,
    pub name:        String,
    pub color:       Option<String>,
    pub path:        Option<String>,
    pub description: Option<String>,
    pub stack:       Option<String>,
    pub conventions: Option<String>,
}

#[derive(Debug, Default, Clone)]
pub struct PatchProject {
    pub name:  Option<String>,
    pub color: Option<String>,
    pub path:  Option<Option<String>>,
}

/// Reference used by every tool that operates on a project.
/// Exactly one variant is expected; the resolver enforces it.
#[derive(Debug, Clone)]
pub enum ProjectRef<'a> {
    Id(&'a str),
    Path(&'a str),
    Name(&'a str),
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectCandidate {
    pub id:   String,
    pub name: String,
    pub path: Option<String>,
}

/// Errors returned by the resolver.
#[derive(Debug, thiserror::Error)]
pub enum ResolveError {
    #[error("MISSING_PROJECT_REF: provide project_id, project_path or project_name")]
    Missing,

    #[error("PROJECT_NOT_FOUND: no project found for {kind} '{value}'")]
    NotFound { kind: &'static str, value: String },

    #[error("AMBIGUOUS_PROJECT_NAME: '{value}' matches {} projects", candidates.len())]
    Ambiguous {
        value:      String,
        candidates: Vec<ProjectCandidate>,
    },

    #[error("INVALID_PROJECT_REF: {0}")]
    Invalid(String),

    #[error("storage error: {0}")]
    Storage(String),
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ProjectRow {
    rid:         String,
    user_id:     String,
    name:        String,
    color:       String,
    #[serde(default)]
    roots:       Vec<ProjectRoot>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    stack:       Option<String>,
    #[serde(default)]
    conventions: Option<String>,
    created_at:  SurrealDatetime,
    updated_at:  SurrealDatetime,
}

impl From<ProjectRow> for Project {
    fn from(r: ProjectRow) -> Self {
        let path = r.roots.iter()
            .find(|root| root.role == RootRole::Primary)
            .map(|root| root.path.clone());
        Self {
            id: r.rid,
            user_id: r.user_id,
            name: r.name,
            color: r.color,
            path,
            roots: r.roots,
            description: r.description,
            stack: r.stack,
            conventions: r.conventions,
            created_at: r.created_at.0.to_rfc3339(),
            updated_at: r.updated_at.0.to_rfc3339(),
        }
    }
}

const SELECT_PROJECT: &str = "SELECT *, meta::id(id) AS rid FROM project";

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/// Normalize a filesystem path for storage and comparison.
pub fn normalize_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("path cannot be empty".into());
    }
    if trimmed.len() > MAX_PATH_LEN {
        return Err(format!("path exceeds {MAX_PATH_LEN} characters"));
    }
    if trimmed.contains('\0') {
        return Err("path contains null byte".into());
    }
    if trimmed.chars().any(|c| (c as u32) < 0x20) {
        return Err("path contains control characters".into());
    }

    let p = Path::new(trimmed);
    for comp in p.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("path contains '..' segment".into());
        }
    }

    let mut out = String::with_capacity(trimmed.len());
    let mut prev_sep = false;
    for ch in trimmed.chars() {
        let is_sep = ch == '/' || ch == '\\';
        if is_sep {
            if !prev_sep { out.push('/'); }
            prev_sep = true;
        } else {
            out.push(ch);
            prev_sep = false;
        }
    }

    if out.len() > 1 && out.ends_with('/') {
        out.pop();
    }

    if out.is_empty() || out == "/" {
        return Err("path cannot be root or empty after normalization".into());
    }

    Ok(out)
}

/// True when `candidate` is the same path as `base` or a child of it.
/// Both inputs MUST already be normalized (`normalize_path`).
fn is_path_prefix(candidate: &str, base: &str) -> bool {
    let cand_lc = candidate.to_lowercase();
    let base_lc = base.to_lowercase();
    if cand_lc == base_lc {
        return true;
    }
    cand_lc.starts_with(&base_lc) && cand_lc.as_bytes().get(base_lc.len()) == Some(&b'/')
}

fn validate_name(name: &str) -> Result<(), String> {
    let t = name.trim();
    if t.is_empty() {
        return Err("name cannot be empty".into());
    }
    if t.len() > MAX_NAME_LEN {
        return Err(format!("name exceeds {MAX_NAME_LEN} characters"));
    }
    Ok(())
}

fn validate_color(color: &str) -> Result<(), String> {
    if color.len() != 7 || !color.starts_with('#') {
        return Err("color must be a 7-char hex string like '#6366f1'".into());
    }
    if !color[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("color must be hexadecimal".into());
    }
    Ok(())
}

fn validate_text(what: &str, text: Option<&String>) -> Result<(), String> {
    match text {
        Some(t) if t.chars().count() > MAX_TEXT_LEN => Err(format!("{what} exceeds {MAX_TEXT_LEN} characters")),
        _ => Ok(()),
    }
}

fn map_validation(e: String) -> MemoryError {
    MemoryError::Invalid(e)
}

fn folder_taken(path: &str, owner: &Project) -> MemoryError {
    MemoryError::Invalid(format!("the folder '{path}' already belongs to project '{}'", owner.name))
}

fn candidate(p: &Project) -> ProjectCandidate {
    ProjectCandidate { id: p.id.clone(), name: p.name.clone(), path: p.path.clone() }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct ProjectStore {
    db: SurrealDb,
}

impl ProjectStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    // ── List / get ────────────────────────────────────────────────────────────

    pub async fn list(&self, user_id: &str) -> Result<Vec<Project>, MemoryError> {
        let mut res = self.db
            .query(format!("{SELECT_PROJECT} WHERE user_id = $uid ORDER BY created_at ASC"))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("projects list failed", e))?;
        let rows: Vec<ProjectRow> = res.take(0).map_err(|e| storage("projects deserialize", e))?;
        Ok(rows.into_iter().map(Project::from).collect())
    }

    pub async fn get(&self, id: &str) -> Result<Option<Project>, MemoryError> {
        let mut res = self.db
            .query(format!("{SELECT_PROJECT} WHERE id = type::thing('project', $id)"))
            .bind(("id", id.trim().to_string()))
            .await
            .map_err(|e| storage("projects get failed", e))?;
        let rows: Vec<ProjectRow> = res.take(0).map_err(|e| storage("projects get deserialize", e))?;
        Ok(rows.into_iter().next().map(Project::from))
    }

    // ── Create ────────────────────────────────────────────────────────────────

    pub async fn create(&self, input: NewProject) -> Result<Project, MemoryError> {
        validate_name(&input.name).map_err(map_validation)?;
        let color = input.color.unwrap_or_else(|| DEFAULT_COLOR.to_string());
        validate_color(&color).map_err(map_validation)?;
        validate_text("description", input.description.as_ref()).map_err(map_validation)?;
        validate_text("stack", input.stack.as_ref()).map_err(map_validation)?;
        validate_text("conventions", input.conventions.as_ref()).map_err(map_validation)?;

        let home = project_roots::home_dir_from_env();
        let roots: Vec<ProjectRoot> = match input.path {
            Some(p) => {
                let normalized = project_roots::validate_root_path(&p, home.as_deref()).map_err(map_validation)?;
                vec![project_roots::primary_root_from_path(&normalized, &input.name)]
            }
            None => Vec::new(),
        };

        if let Some(root) = roots.first() {
            if let Some(owner) = self.primary_owner(&input.user_id, &root.path, None).await? {
                return Err(folder_taken(&root.path, &owner));
            }
        }
        if self.list(&input.user_id).await?.len() >= MAX_PROJECTS_PER_USER {
            return Err(MemoryError::Invalid(format!("project quota reached ({MAX_PROJECTS_PER_USER}/user)")));
        }

        let id = Uuid::new_v4().to_string();
        let roots_val = serde_json::to_value(&roots).map_err(|e| storage("serialize roots", e))?;
        let mut sets = vec![
            "user_id = $uid", "name = $name", "color = $color", "roots = $roots",
            "created_at = time::now()", "updated_at = time::now()",
        ];
        if input.description.is_some() { sets.push("description = $description"); }
        if input.stack.is_some()       { sets.push("stack = $stack"); }
        if input.conventions.is_some() { sets.push("conventions = $conventions"); }

        let mut q = self.db
            .query(format!(
                "CREATE type::thing('project', $id) SET {} RETURN NONE;
                 {SELECT_PROJECT} WHERE id = type::thing('project', $id)",
                sets.join(", ")
            ))
            .bind(("id", id))
            .bind(("uid", input.user_id))
            .bind(("name", input.name.trim().to_string()))
            .bind(("color", color))
            .bind(("roots", roots_val));
        if let Some(v) = input.description { q = q.bind(("description", v)); }
        if let Some(v) = input.stack       { q = q.bind(("stack", v)); }
        if let Some(v) = input.conventions { q = q.bind(("conventions", v)); }

        let mut res = q.await.and_then(surrealdb::Response::check).map_err(|e| storage("projects create failed", e))?;
        let rows: Vec<ProjectRow> = res.take(1).map_err(|e| storage("projects create deserialize", e))?;
        rows.into_iter().next().map(Project::from)
            .ok_or_else(|| MemoryError::Storage("projects create returned no row".into()))
    }

    // ── Update ────────────────────────────────────────────────────────────────

    pub async fn update(&self, id: &str, patch: PatchProject) -> Result<Option<Project>, MemoryError> {
        if let Some(n) = &patch.name  { validate_name(n).map_err(map_validation)?; }
        if let Some(c) = &patch.color { validate_color(c).map_err(map_validation)?; }
        let Some(current) = self.get(id).await? else { return Ok(None) };

        // The project path is the primary root: changing it rewrites the root list.
        let roots = match &patch.path {
            Some(path) => roots_with_primary_path(current.roots, path.as_deref(), &current.name)?,
            None => current.roots,
        };
        if patch.path.is_some() {
            if let Some(primary) = roots.iter().find(|r| r.role == RootRole::Primary) {
                if let Some(owner) = self.primary_owner(&current.user_id, &primary.path, Some(&current.id)).await? {
                    return Err(folder_taken(&primary.path, &owner));
                }
            }
        }
        let roots_val = serde_json::to_value(&roots).map_err(|e| storage("serialize roots", e))?;
        let mut res = self.db
            .query(format!(
                "UPDATE type::thing('project', $id) SET name = $name, color = $color, roots = $roots,
                    updated_at = time::now() RETURN NONE;
                 {SELECT_PROJECT} WHERE id = type::thing('project', $id)"
            ))
            .bind(("id", current.id))
            .bind(("name", patch.name.map_or(current.name, |n| n.trim().to_string())))
            .bind(("color", patch.color.unwrap_or(current.color)))
            .bind(("roots", roots_val))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("projects update failed", e))?;
        let rows: Vec<ProjectRow> = res.take(1).map_err(|e| storage("projects update deserialize", e))?;
        Ok(rows.into_iter().next().map(Project::from))
    }

    /// The project whose primary folder is exactly `path` (already normalized), other than
    /// `except`. A primary folder belongs to one project only: two projects on the same code
    /// would split its memory and leave a session unable to tell which one it is in. A folder
    /// nested inside another project's folder (a submodule) is a different folder and allowed.
    async fn primary_owner(&self, user_id: &str, path: &str, except: Option<&str>) -> Result<Option<Project>, MemoryError> {
        let wanted = path.to_lowercase();
        Ok(self.list(user_id).await?.into_iter().find(|p| {
            Some(p.id.as_str()) != except && p.path.as_deref().is_some_and(|q| q.to_lowercase() == wanted)
        }))
    }

    // ── Delete ────────────────────────────────────────────────────────────────

    /// Deletes a project and everything that belongs to it.
    pub async fn delete(&self, id: &str) -> Result<bool, MemoryError> {
        let Some(project) = self.get(id).await? else { return Ok(false) };
        self.db
            .query(
                "DELETE entity_relation WHERE project_id = $pid;
                 DELETE entity WHERE project_id = $pid;
                 DELETE links WHERE in.project_id = $pid OR out.project_id = $pid;
                 DELETE knowledge_node WHERE project_id = $pid;
                 DELETE work_session_logs WHERE session_id IN
                    (SELECT VALUE meta::id(id) FROM work_sessions WHERE project_id = $pid);
                 DELETE work_sessions WHERE project_id = $pid;
                 DELETE agent_learnings WHERE project_id = $pid;
                 DELETE activity_event WHERE project_id = $pid;
                 DELETE git_branch WHERE project_id = $pid;
                 DELETE review_item WHERE project_id = $pid;
                 DELETE type::thing('git_import_state', $pid);
                 DELETE type::thing('project', $pid);",
            )
            .bind(("pid", project.id))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("projects delete failed", e))?;
        Ok(true)
    }

    // ── Roots ─────────────────────────────────────────────────────────────────

    /// Adds a folder to a project. Returns the updated project and non-blocking warnings
    /// (folder missing right now, documents folder that looks like a code repo), or `None`
    /// when the project doesn't exist.
    pub async fn add_root(
        &self,
        project_id: &str,
        input:      NewProjectRoot,
    ) -> Result<Option<(Project, Vec<String>)>, MemoryError> {
        let Some(current) = self.get(project_id).await? else { return Ok(None) };
        let home = project_roots::home_dir_from_env();
        let path = project_roots::validate_root_path(&input.path, home.as_deref()).map_err(map_validation)?;

        let label = match input.label {
            Some(l) => l.trim().to_string(),
            None    => derive_project_name(&path),
        };
        let taken: Vec<&str> = current.roots.iter().map(|r| r.id.as_str()).collect();
        let id = match input.id {
            Some(id) => {
                project_roots::validate_root_id(&id).map_err(map_validation)?;
                if taken.contains(&id.as_str()) {
                    return Err(map_validation(format!("root id '{id}' already exists in this project")));
                }
                id
            }
            None => project_roots::unique_root_id(&project_roots::slugify_root_id(&label), &taken),
        };

        let root = ProjectRoot {
            id,
            path,
            label,
            role:            input.role,
            index_documents: input.index_documents,
            exclude:         input.exclude,
        };
        let warnings = project_roots::root_warnings(&root);
        let mut roots = current.roots;
        roots.push(root);
        project_roots::validate_root_set(&roots).map_err(map_validation)?;

        Ok(self.write_roots(project_id, &roots).await?.map(|p| (p, warnings)))
    }

    /// Updates one folder of a project. Returns `None` when the project or root doesn't exist.
    pub async fn update_root(
        &self,
        project_id: &str,
        root_id:    &str,
        patch:      ProjectRootPatch,
    ) -> Result<Option<(Project, Vec<String>)>, MemoryError> {
        let Some(current) = self.get(project_id).await? else { return Ok(None) };
        let mut roots = current.roots;
        let Some(root) = roots.iter_mut().find(|r| r.id == root_id) else { return Ok(None) };

        let path_changed = patch.path.is_some();
        if let Some(path) = patch.path {
            let home = project_roots::home_dir_from_env();
            root.path = project_roots::validate_root_path(&path, home.as_deref()).map_err(map_validation)?;
        }
        if let Some(label) = patch.label           { root.label = label.trim().to_string(); }
        if let Some(index) = patch.index_documents { root.index_documents = index; }
        if let Some(exclude) = patch.exclude       { root.exclude = exclude; }
        let warnings = if path_changed { project_roots::root_warnings(root) } else { Vec::new() };

        project_roots::validate_root_set(&roots).map_err(map_validation)?;
        Ok(self.write_roots(project_id, &roots).await?.map(|p| (p, warnings)))
    }

    /// Removes a folder from a project. Its indexed documents are kept (marked missing by
    /// the indexer), never deleted. Returns `None` when the project or root doesn't exist.
    pub async fn remove_root(&self, project_id: &str, root_id: &str) -> Result<Option<Project>, MemoryError> {
        let Some(current) = self.get(project_id).await? else { return Ok(None) };
        let before = current.roots.len();
        let roots: Vec<ProjectRoot> = current.roots.into_iter().filter(|r| r.id != root_id).collect();
        if roots.len() == before {
            return Ok(None);
        }
        self.write_roots(project_id, &roots).await
    }

    /// Persists the root list. Callers validate the list first.
    async fn write_roots(&self, project_id: &str, roots: &[ProjectRoot]) -> Result<Option<Project>, MemoryError> {
        let roots_val = serde_json::to_value(roots).map_err(|e| storage("serialize roots", e))?;
        let mut res = self.db
            .query(format!(
                "UPDATE type::thing('project', $id) SET roots = $roots, updated_at = time::now() RETURN NONE;
                 {SELECT_PROJECT} WHERE id = type::thing('project', $id)"
            ))
            .bind(("id", project_id.to_string()))
            .bind(("roots", roots_val))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("projects roots update failed", e))?;
        let rows: Vec<ProjectRow> = res.take(1).map_err(|e| storage("projects roots update deserialize", e))?;
        Ok(rows.into_iter().next().map(Project::from))
    }

    // ── Resolver ──────────────────────────────────────────────────────────────

    pub async fn resolve(
        &self,
        r:       ProjectRef<'_>,
        user_id: &str,
    ) -> Result<String, ResolveError> {
        match r {
            ProjectRef::Id(id)     => self.resolve_by_id(id, user_id).await,
            ProjectRef::Path(path) => self.resolve_by_path(path, user_id).await,
            ProjectRef::Name(name) => self.resolve_by_name(name, user_id).await,
        }
    }

    async fn resolve_by_id(&self, id: &str, user_id: &str) -> Result<String, ResolveError> {
        match self.get(id).await.map_err(|e| ResolveError::Storage(e.to_string()))? {
            Some(p) if p.user_id == user_id => Ok(p.id),
            _ => Err(ResolveError::NotFound { kind: "id", value: id.into() }),
        }
    }

    async fn resolve_by_path(&self, path: &str, user_id: &str) -> Result<String, ResolveError> {
        let target = normalize_path(path).map_err(ResolveError::Invalid)?;
        let projects = self.list(user_id).await.map_err(|e| ResolveError::Storage(e.to_string()))?;

        // Longest matching root wins, across every root of every project. Projects sharing
        // exactly the same folder are reported as ambiguous instead of guessed.
        let mut best_len = 0;
        let mut best: Vec<Project> = Vec::new();
        for project in projects {
            let longest = project.roots.iter()
                .filter(|root| is_path_prefix(&target, &root.path))
                .map(|root| root.path.len())
                .max();
            let Some(len) = longest else { continue };
            if len > best_len {
                best_len = len;
                best = vec![project];
            } else if len == best_len {
                best.push(project);
            }
        }

        if best.len() > 1 {
            let candidates = best.iter().map(candidate).collect();
            return Err(ResolveError::Ambiguous { value: target, candidates });
        }
        best.into_iter().next()
            .map(|p| p.id)
            .ok_or(ResolveError::NotFound { kind: "path", value: target })
    }

    async fn resolve_by_name(&self, name: &str, user_id: &str) -> Result<String, ResolveError> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(ResolveError::Invalid("name cannot be empty".into()));
        }
        let wanted = trimmed.to_lowercase();
        let matches: Vec<Project> = self.list(user_id).await
            .map_err(|e| ResolveError::Storage(e.to_string()))?
            .into_iter()
            .filter(|p| p.name.to_lowercase() == wanted)
            .collect();
        match matches.len() {
            0 => Err(ResolveError::NotFound { kind: "name", value: trimmed.into() }),
            1 => Ok(matches.into_iter().next().map(|p| p.id).unwrap_or_default()),
            _ => Err(ResolveError::Ambiguous {
                value: trimmed.into(),
                candidates: matches.iter().take(10).map(candidate).collect(),
            }),
        }
    }

    /// Resolve, and if the input was a `Path` that matched no project, auto-create
    /// a minimal project with that path. Returns `(project_id, was_created)`.
    pub async fn resolve_or_auto_create(
        &self,
        r:       ProjectRef<'_>,
        user_id: &str,
    ) -> Result<(String, bool), ResolveError> {
        match self.resolve(r.clone(), user_id).await {
            Ok(id) => Ok((id, false)),
            Err(ResolveError::NotFound { kind: "path", value: path }) => {
                let name = derive_project_name(&path);
                let new = NewProject {
                    user_id:     user_id.into(),
                    name,
                    color:       None,
                    path:        Some(path),
                    description: None,
                    stack:       None,
                    conventions: None,
                };
                let project = self.create(new).await
                    .map_err(|e| ResolveError::Storage(e.to_string()))?;
                tracing::info!(project_id = %project.id, path = ?project.path, "project auto-created from path");
                Ok((project.id, true))
            }
            Err(other) => Err(other),
        }
    }
}

/// Returns `roots` with the primary root re-pointed to `path`, created when missing, or
/// removed when `path` is `None`. Validates the resulting set.
fn roots_with_primary_path(
    mut roots:    Vec<ProjectRoot>,
    path:         Option<&str>,
    project_name: &str,
) -> Result<Vec<ProjectRoot>, MemoryError> {
    match path {
        None => roots.retain(|r| r.role != RootRole::Primary),
        Some(raw) => {
            let home = project_roots::home_dir_from_env();
            let normalized = project_roots::validate_root_path(raw, home.as_deref()).map_err(map_validation)?;
            if let Some(primary) = roots.iter_mut().find(|r| r.role == RootRole::Primary) {
                primary.path = normalized;
            } else {
                let mut primary = project_roots::primary_root_from_path(&normalized, project_name);
                let taken: Vec<&str> = roots.iter().map(|r| r.id.as_str()).collect();
                primary.id = project_roots::unique_root_id(&primary.id, &taken);
                roots.insert(0, primary);
            }
        }
    }
    project_roots::validate_root_set(&roots).map_err(map_validation)?;
    Ok(roots)
}

/// Derive a human-friendly project name from a normalized path.
fn derive_project_name(path: &str) -> String {
    path.rsplit('/')
        .find(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Untitled".into())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_path_basic() {
        assert_eq!(normalize_path(r"C:\foo\bar").unwrap(), "C:/foo/bar");
        assert_eq!(normalize_path("/foo//bar/").unwrap(), "/foo/bar");
        assert_eq!(normalize_path(" /a/b ").unwrap(), "/a/b");
    }

    #[test]
    fn normalize_path_rejects_bad() {
        assert!(normalize_path("").is_err());
        assert!(normalize_path("/").is_err());
        assert!(normalize_path("\\").is_err());
        assert!(normalize_path("a\0b").is_err());
        assert!(normalize_path("/a/../b").is_err());
    }

    #[test]
    fn is_path_prefix_respects_boundary() {
        assert!(is_path_prefix("/proj/foo", "/proj/foo"));
        assert!(is_path_prefix("/proj/foo/src", "/proj/foo"));
        assert!(!is_path_prefix("/proj/foobar", "/proj/foo"));
        assert!(is_path_prefix("/Proj/Foo", "/proj/foo"));
    }

    #[test]
    fn validate_color_accepts_hex() {
        assert!(validate_color("#6366f1").is_ok());
        assert!(validate_color("#FFFFFF").is_ok());
        assert!(validate_color("#fff").is_err());
        assert!(validate_color("6366f1").is_err());
        assert!(validate_color("#zzzzzz").is_err());
    }

    #[test]
    fn validate_name_rejects_empty_and_oversize() {
        assert!(validate_name("").is_err());
        assert!(validate_name("   ").is_err());
        assert!(validate_name(&"x".repeat(MAX_NAME_LEN + 1)).is_err());
        assert!(validate_name("Klaave Web").is_ok());
    }

    // ── Roots (DB-backed) ────────────────────────────────────────────────────

    const UID: &str = "test-user";

    async fn store() -> (tempfile::TempDir, ProjectStore) {
        let dir = tempfile::TempDir::new().unwrap();
        let db = crate::surreal_db::open_surreal_connection(dir.path()).await.unwrap();
        (dir, ProjectStore::new(db))
    }

    fn new_project(name: &str, path: Option<&str>) -> NewProject {
        NewProject {
            user_id: UID.into(), name: name.into(), color: None, path: path.map(Into::into),
            description: None, stack: None, conventions: None,
        }
    }

    fn docs_root(path: &str) -> NewProjectRoot {
        NewProjectRoot {
            id: None, path: path.into(), label: Some("Client docs".into()),
            role: RootRole::Documents, index_documents: false, exclude: vec![],
        }
    }

    #[tokio::test]
    async fn path_becomes_the_primary_root_and_stays_in_sync() {
        let (_dir, store) = store().await;
        let p = store.create(new_project("Shop", Some(r"D:\work\shop"))).await.unwrap();
        assert_eq!(p.path.as_deref(), Some("D:/work/shop"));
        assert_eq!(p.roots.len(), 1);
        assert_eq!(p.roots[0].role, RootRole::Primary);

        let moved = store.update(&p.id, PatchProject { path: Some(Some("D:/work/shop-v2".into())), ..Default::default() })
            .await.unwrap().unwrap();
        assert_eq!(moved.path.as_deref(), Some("D:/work/shop-v2"));
        assert_eq!(moved.roots[0].path, "D:/work/shop-v2");

        let cleared = store.update(&p.id, PatchProject { path: Some(None), ..Default::default() })
            .await.unwrap().unwrap();
        assert_eq!(cleared.path, None);
        assert!(cleared.roots.is_empty());
    }

    #[tokio::test]
    async fn documents_roots_resolve_to_their_project_and_reject_overlap() {
        let (_dir, store) = store().await;
        let p = store.create(new_project("Shop", Some("D:/work/shop"))).await.unwrap();

        let (with_docs, _warnings) = store.add_root(&p.id, docs_root("C:/Drive/Clients/Shop"))
            .await.unwrap().unwrap();
        assert_eq!(with_docs.roots.len(), 2);
        assert_eq!(with_docs.roots[1].id, "client-docs");
        assert_eq!(with_docs.path.as_deref(), Some("D:/work/shop"), "primary path unchanged");

        let resolved = store.resolve(ProjectRef::Path("C:/Drive/Clients/Shop/contracts"), UID).await.unwrap();
        assert_eq!(resolved, p.id);

        let nested = store.add_root(&p.id, docs_root("D:/work/shop/docs")).await;
        assert!(matches!(nested, Err(MemoryError::Invalid(_))), "nested inside the primary root");
        let drive = store.add_root(&p.id, docs_root("E:/")).await;
        assert!(matches!(drive, Err(MemoryError::Invalid(_))), "whole drive");

        let removed = store.remove_root(&p.id, "client-docs").await.unwrap().unwrap();
        assert_eq!(removed.roots.len(), 1);
        assert!(store.resolve(ProjectRef::Path("C:/Drive/Clients/Shop"), UID).await.is_err());
        assert!(store.remove_root(&p.id, "client-docs").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn update_root_toggles_indexing_and_validates_exclusions() {
        let (_dir, store) = store().await;
        let p = store.create(new_project("Shop", Some("D:/work/shop"))).await.unwrap();
        let (updated, _) = store.update_root(&p.id, "main", ProjectRootPatch {
            index_documents: Some(true),
            exclude: Some(vec!["backups/**".into()]),
            ..Default::default()
        }).await.unwrap().unwrap();
        assert!(updated.roots[0].index_documents);
        assert_eq!(updated.roots[0].exclude, vec!["backups/**".to_string()]);

        let bad = store.update_root(&p.id, "main", ProjectRootPatch {
            exclude: Some(vec!["../escape/**".into()]),
            ..Default::default()
        }).await;
        assert!(matches!(bad, Err(MemoryError::Invalid(_))));
        assert!(store.update_root(&p.id, "ghost", ProjectRootPatch::default()).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn shared_folder_is_ambiguous_but_longest_root_wins() {
        let (_dir, store) = store().await;
        let a = store.create(new_project("A", Some("D:/work/a"))).await.unwrap();
        let b = store.create(new_project("B", Some("D:/work/b"))).await.unwrap();
        store.add_root(&a.id, docs_root("D:/shared/specs")).await.unwrap();
        store.add_root(&b.id, docs_root("D:/shared/specs")).await.unwrap();
        store.add_root(&b.id, docs_root("D:/shared/specs-b")).await.unwrap();

        let shared = store.resolve(ProjectRef::Path("D:/shared/specs/api.md"), UID).await;
        assert!(matches!(shared, Err(ResolveError::Ambiguous { .. })));
        let only_b = store.resolve(ProjectRef::Path("D:/shared/specs-b/x.md"), UID).await.unwrap();
        assert_eq!(only_b, b.id);
    }

    #[tokio::test]
    async fn a_code_folder_belongs_to_one_project_only() {
        let (_dir, store) = store().await;
        let a = store.create(new_project("Albi", Some("D:/work/albi"))).await.unwrap();

        let same = store.create(new_project("Albi again", Some(r"d:\work\albi\"))).await.unwrap_err().to_string();
        assert!(same.contains("already belongs to project 'Albi'"), "{same}");

        let sub = store.create(new_project("Albi submodule", Some("D:/work/albi/lib/engine"))).await.unwrap();
        let moved = store.update(&sub.id, PatchProject { path: Some(Some("D:/work/albi".into())), ..Default::default() }).await;
        assert!(matches!(moved, Err(MemoryError::Invalid(_))), "cannot move onto another project's folder");

        let renamed = store.update(&a.id, PatchProject { path: Some(Some("D:/work/albi".into())), ..Default::default() }).await;
        assert!(renamed.unwrap().is_some(), "a project may keep its own folder");
        store.delete(&a.id).await.unwrap();
        store.create(new_project("Albi reborn", Some("D:/work/albi"))).await.unwrap();
    }

    #[test]
    fn derive_project_name_basic() {
        assert_eq!(derive_project_name("/d/proyectos/klaave-web/src"), "src");
        assert_eq!(derive_project_name("/d/proyectos/klaave-web"), "klaave-web");
        assert_eq!(derive_project_name("/"), "Untitled");
    }
}
