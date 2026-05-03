// ProjectStore — slim path-resolution index for projects.
//
// The `projects` table stores only what is needed for fast hook-path
// resolution: id, user_id, name, path, color.
// Rich metadata (description, stack, conventions, kind, status) lives in the
// knowledge_node with node_type="project" and project_id matching this row.
//
// Resolution: callers identify a project via one of three alternative
// inputs — `project_id`, `project_path`, or `project_name`. The resolver
// picks the right one according to a fixed priority.

use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Limits and validation
// ---------------------------------------------------------------------------

pub const MAX_NAME_LEN:          usize = 200;
pub const MAX_PATH_LEN:          usize = 4096;
pub const MAX_PROJECTS_PER_USER: usize = 1000;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id:         String,
    pub user_id:    String,
    pub name:       String,
    pub color:      String,
    pub path:       Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct NewProject {
    pub user_id: String,
    pub name:    String,
    pub color:   Option<String>,
    pub path:    Option<String>,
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
// Internal row shape
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ProjectRow {
    id:         Thing,
    user_id:    String,
    name:       String,
    color:      String,
    path:       Option<String>,
    created_at: SurrealDatetime,
    updated_at: SurrealDatetime,
}

impl From<ProjectRow> for Project {
    fn from(r: ProjectRow) -> Self {
        Self {
            id:         r.id.id.to_string().trim_matches('`').to_string(),
            user_id:    r.user_id,
            name:       r.name,
            color:      r.color,
            path:       r.path,
            created_at: r.created_at.0.to_rfc3339(),
            updated_at: r.updated_at.0.to_rfc3339(),
        }
    }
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

fn map_validation(e: String) -> MemoryError {
    MemoryError::Storage(e)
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
            .query("SELECT * FROM projects WHERE user_id = $uid ORDER BY created_at ASC")
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects list failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects deserialize: {e}")))?;

        Ok(rows.into_iter().map(Project::from).collect())
    }

    pub async fn get(&self, id: &str) -> Result<Option<Project>, MemoryError> {
        let mut res = self.db
            .query("SELECT * FROM type::thing('projects', $id)")
            .bind(("id", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects get failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects get deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(Project::from))
    }

    // ── Create ────────────────────────────────────────────────────────────────

    pub async fn create(&self, input: NewProject) -> Result<Project, MemoryError> {
        validate_name(&input.name).map_err(map_validation)?;
        let color = input.color.unwrap_or_else(|| "#6366f1".to_string());
        validate_color(&color).map_err(map_validation)?;

        let normalized_path = match input.path {
            Some(p) => Some(normalize_path(&p).map_err(map_validation)?),
            None    => None,
        };

        let count = self.count_for_user(&input.user_id).await?;
        if count >= MAX_PROJECTS_PER_USER {
            return Err(MemoryError::Storage(format!(
                "project quota reached ({MAX_PROJECTS_PER_USER}/user)"
            )));
        }

        let id = Uuid::new_v4().to_string();

        let mut res = self.db
            .query(
                "CREATE projects CONTENT {
                    id:         type::thing('projects', $id),
                    user_id:    $user_id,
                    name:       $name,
                    color:      $color,
                    path:       $path,
                    created_at: time::now(),
                    updated_at: time::now()
                } RETURN *",
            )
            .bind(("id",      id))
            .bind(("user_id", input.user_id))
            .bind(("name",    input.name.trim().to_string()))
            .bind(("color",   color))
            .bind(("path",    normalized_path))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects create failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects create deserialize: {e}")))?;

        rows.into_iter().next().map(Project::from)
            .ok_or_else(|| MemoryError::Storage("projects create returned no row".into()))
    }

    async fn count_for_user(&self, user_id: &str) -> Result<usize, MemoryError> {
        #[derive(Deserialize)]
        struct Cnt { cnt: i64 }
        let mut res = self.db
            .query("SELECT count() AS cnt FROM projects WHERE user_id = $uid GROUP ALL")
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects count failed: {e}")))?;
        let rows: Vec<Cnt> = res.take(0).unwrap_or_default();
        Ok(rows.first().map(|r| r.cnt as usize).unwrap_or(0))
    }

    // ── Update ────────────────────────────────────────────────────────────────

    pub async fn update(&self, id: &str, patch: PatchProject) -> Result<Option<Project>, MemoryError> {
        if let Some(n) = &patch.name  { validate_name(n).map_err(map_validation)?; }
        if let Some(c) = &patch.color { validate_color(c).map_err(map_validation)?; }

        let normalized_path = match &patch.path {
            None             => None,
            Some(None)       => Some(None),
            Some(Some(p))    => Some(Some(normalize_path(p).map_err(map_validation)?)),
        };

        let mut sets: Vec<&str> = Vec::new();
        if patch.name.is_some()      { sets.push("name = $name"); }
        if patch.color.is_some()     { sets.push("color = $color"); }
        if normalized_path.is_some() { sets.push("path = $path"); }

        if sets.is_empty() {
            return self.get(id).await;
        }

        sets.push("updated_at = time::now()");

        let sql = format!(
            "UPDATE type::thing('projects', $id) SET {} RETURN AFTER",
            sets.join(", ")
        );

        let mut q = self.db.query(sql).bind(("id", id.to_string()));
        if let Some(v) = patch.name  { q = q.bind(("name",  v.trim().to_string())); }
        if let Some(v) = patch.color { q = q.bind(("color", v)); }
        if let Some(v) = normalized_path { q = q.bind(("path", v)); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("projects update failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects update deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(Project::from))
    }

    // ── Delete ────────────────────────────────────────────────────────────────

    pub async fn delete(&self, id: &str) -> Result<bool, MemoryError> {
        // Cascade: remove task nodes and legacy task_groups that belong to this project.
        for node_type in ["task", "task_group"] {
            self.db
                .query("DELETE FROM knowledge_node WHERE project_id = $pid AND node_type = $nt")
                .bind(("pid", id.to_string()))
                .bind(("nt",  node_type.to_string()))
                .await
                .map_err(|e| MemoryError::Storage(format!("cascade delete {node_type}s failed: {e}")))?;
        }

        let mut res = self.db
            .query("DELETE type::thing('projects', $id) RETURN BEFORE")
            .bind(("id", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects delete failed: {e}")))?;

        let deleted: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects delete deserialize: {e}")))?;

        Ok(!deleted.is_empty())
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
        let mut res = self.db
            .query("SELECT * FROM type::thing('projects', $id) WHERE user_id = $uid")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| ResolveError::Storage(e.to_string()))?;
        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| ResolveError::Storage(e.to_string()))?;
        rows.into_iter().next()
            .map(|r| r.id.id.to_string().trim_matches('`').to_string())
            .ok_or_else(|| ResolveError::NotFound { kind: "id", value: id.into() })
    }

    async fn resolve_by_path(&self, path: &str, user_id: &str) -> Result<String, ResolveError> {
        let target = normalize_path(path).map_err(ResolveError::Invalid)?;

        let mut res = self.db
            .query("SELECT * FROM projects WHERE user_id = $uid AND path != NONE")
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        let mut best: Option<(usize, ProjectRow)> = None;
        for row in rows {
            let Some(p) = row.path.as_deref() else { continue };
            if !is_path_prefix(&target, p) { continue }
            let len = p.len();
            if best.as_ref().map_or(true, |(b, _)| len > *b) {
                best = Some((len, row));
            }
        }

        match best {
            Some((_, row)) => Ok(row.id.id.to_string().trim_matches('`').to_string()),
            None           => Err(ResolveError::NotFound { kind: "path", value: target }),
        }
    }

    async fn resolve_by_name(&self, name: &str, user_id: &str) -> Result<String, ResolveError> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(ResolveError::Invalid("name cannot be empty".into()));
        }

        let mut res = self.db
            .query(
                "SELECT * FROM projects
                 WHERE user_id = $uid
                   AND string::lowercase(name) = string::lowercase($name)
                 LIMIT 11",
            )
            .bind(("uid",  user_id.to_string()))
            .bind(("name", trimmed.to_string()))
            .await
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        match rows.len() {
            0 => Err(ResolveError::NotFound { kind: "name", value: trimmed.into() }),
            1 => Ok(rows.into_iter().next().unwrap()
                    .id.id.to_string().trim_matches('`').to_string()),
            _ => {
                let candidates: Vec<ProjectCandidate> = rows.into_iter()
                    .take(10)
                    .map(|r| ProjectCandidate {
                        id:   r.id.id.to_string().trim_matches('`').to_string(),
                        name: r.name,
                        path: r.path,
                    })
                    .collect();
                Err(ResolveError::Ambiguous { value: trimmed.into(), candidates })
            }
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
                    user_id: user_id.into(),
                    name,
                    color: None,
                    path:  Some(path),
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

    #[test]
    fn derive_project_name_basic() {
        assert_eq!(derive_project_name("/d/proyectos/klaave-web/src"), "src");
        assert_eq!(derive_project_name("/d/proyectos/klaave-web"), "klaave-web");
        assert_eq!(derive_project_name("/"), "Untitled");
    }
}
