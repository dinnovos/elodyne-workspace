// ProjectStore — master table for projects across Elodyne.
//
// A "project" is the unit by which kanban tasks, agent learnings, and
// knowledge nodes are organized. It is intentionally agnostic of domain:
// `kind` distinguishes code projects (with a filesystem path) from
// personal/other projects (path is None).
//
// Resolution: callers identify a project via one of three alternative
// inputs — `project_id`, `project_path`, or `project_name`. The resolver
// picks the right one according to a fixed priority and returns either
// a stable id, a structured error with candidates (for ambiguous names),
// or NotFound (which the caller may convert to auto-create when the input
// was a path with `kind=code` semantics).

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
pub const MAX_DESCRIPTION_LEN:   usize = 4096;
pub const MAX_PATH_LEN:          usize = 4096;
pub const MAX_STACK_LEN:         usize = 500;
pub const MAX_CONVENTIONS_LEN:   usize = 4096;
pub const MAX_PROJECTS_PER_USER: usize = 1000;

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectKind {
    Code,
    Personal,
    Other,
}

impl ProjectKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Code     => "code",
            Self::Personal => "personal",
            Self::Other    => "other",
        }
    }
}

impl TryFrom<&str> for ProjectKind {
    type Error = String;
    fn try_from(s: &str) -> Result<Self, Self::Error> {
        match s {
            "code"     => Ok(Self::Code),
            "personal" => Ok(Self::Personal),
            "other"    => Ok(Self::Other),
            other      => Err(format!(
                "invalid project kind '{other}'; valid: code, personal, other"
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectStatus {
    Active,
    Archived,
}

impl ProjectStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active   => "active",
            Self::Archived => "archived",
        }
    }
}

impl TryFrom<&str> for ProjectStatus {
    type Error = String;
    fn try_from(s: &str) -> Result<Self, Self::Error> {
        match s {
            "active"   => Ok(Self::Active),
            "archived" => Ok(Self::Archived),
            other      => Err(format!(
                "invalid project status '{other}'; valid: active, archived"
            )),
        }
    }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id:          String,
    pub user_id:     String,
    pub name:        String,
    pub kind:        String,    // ProjectKind serialized
    pub color:       String,
    pub description: Option<String>,
    pub path:        Option<String>,
    pub status:      String,    // ProjectStatus serialized
    pub stack:       Option<String>,
    pub conventions: Option<String>,
    pub created_at:  String,
    pub updated_at:  String,
}

#[derive(Debug, Clone)]
pub struct NewProject {
    pub user_id:     String,
    pub name:        String,
    pub kind:        ProjectKind,
    pub color:       Option<String>,
    pub description: Option<String>,
    pub path:        Option<String>,
    pub stack:       Option<String>,
    pub conventions: Option<String>,
}

#[derive(Debug, Default, Clone)]
pub struct PatchProject {
    pub name:        Option<String>,
    pub color:       Option<String>,
    pub description: Option<Option<String>>,
    pub path:        Option<Option<String>>,
    pub kind:        Option<ProjectKind>,
    pub status:      Option<ProjectStatus>,
    pub stack:       Option<Option<String>>,
    pub conventions: Option<Option<String>>,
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
    pub id:    String,
    pub name:  String,
    pub kind:  String,
    pub path:  Option<String>,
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
    id:          Thing,
    user_id:     String,
    name:        String,
    kind:        String,
    color:       String,
    description: Option<String>,
    path:        Option<String>,
    status:      String,
    #[serde(default)]
    stack:       Option<String>,
    #[serde(default)]
    conventions: Option<String>,
    created_at:  SurrealDatetime,
    updated_at:  SurrealDatetime,
}

impl From<ProjectRow> for Project {
    fn from(r: ProjectRow) -> Self {
        Self {
            id:          r.id.id.to_string().trim_matches('`').to_string(),
            user_id:     r.user_id,
            name:        r.name,
            kind:        r.kind,
            color:       r.color,
            description: r.description,
            path:        r.path,
            status:      r.status,
            stack:       r.stack,
            conventions: r.conventions,
            created_at:  r.created_at.0.to_rfc3339(),
            updated_at:  r.updated_at.0.to_rfc3339(),
        }
    }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/// Normalize a filesystem path for storage and comparison.
///
/// Rules:
///   * trim ASCII whitespace
///   * unify separators to `/`
///   * collapse repeated separators (`//`)
///   * strip trailing separator (except for a lone `/`)
///   * reject empty, root-only (`"/"`, `"\\"`), null bytes, `..` segments,
///     ASCII control characters
///
/// We do NOT touch `std::fs` — paths are stored verbatim (after normalization)
/// because the agent that sent them is the source of truth, not our process.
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

    // Reject path traversal segments. We compare components literally instead
    // of canonicalizing because canonicalize() would touch the filesystem.
    let p = Path::new(trimmed);
    for comp in p.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("path contains '..' segment".into());
        }
    }

    // Unify separators and collapse runs.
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

    // Strip trailing slash unless the path is the root.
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

fn validate_description(desc: &str) -> Result<(), String> {
    if desc.len() > MAX_DESCRIPTION_LEN {
        return Err(format!("description exceeds {MAX_DESCRIPTION_LEN} characters"));
    }
    Ok(())
}

fn validate_stack(stack: &str) -> Result<(), String> {
    if stack.len() > MAX_STACK_LEN {
        return Err(format!("stack exceeds {MAX_STACK_LEN} characters"));
    }
    Ok(())
}

fn validate_conventions(conventions: &str) -> Result<(), String> {
    if conventions.len() > MAX_CONVENTIONS_LEN {
        return Err(format!("conventions exceeds {MAX_CONVENTIONS_LEN} characters"));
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

    pub async fn list(
        &self,
        user_id: &str,
        kind:    Option<&str>,
        status:  Option<&str>,
    ) -> Result<Vec<Project>, MemoryError> {
        let mut conditions = vec!["user_id = $uid".to_string()];
        if kind.is_some()   { conditions.push("kind = $kind".to_string()); }
        if status.is_some() { conditions.push("status = $status".to_string()); }

        let sql = format!(
            "SELECT * FROM projects WHERE {} ORDER BY created_at ASC",
            conditions.join(" AND ")
        );

        let mut q = self.db.query(sql).bind(("uid", user_id.to_string()));
        if let Some(v) = kind   { q = q.bind(("kind",   v.to_string())); }
        if let Some(v) = status { q = q.bind(("status", v.to_string())); }

        let mut res = q.await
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

        if let Some(d) = &input.description { validate_description(d).map_err(map_validation)?; }
        if let Some(s) = &input.stack       { validate_stack(s).map_err(map_validation)?; }
        if let Some(c) = &input.conventions { validate_conventions(c).map_err(map_validation)?; }

        let normalized_path = match input.path {
            Some(p) => Some(normalize_path(&p).map_err(map_validation)?),
            None    => None,
        };

        // Enforce per-user quota.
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
                    id:          type::thing('projects', $id),
                    user_id:     $user_id,
                    name:        $name,
                    kind:        $kind,
                    color:       $color,
                    description: $description,
                    path:        $path,
                    stack:       $stack,
                    conventions: $conventions,
                    status:      'active',
                    created_at:  time::now(),
                    updated_at:  time::now()
                } RETURN *",
            )
            .bind(("id",          id))
            .bind(("user_id",     input.user_id))
            .bind(("name",        input.name.trim().to_string()))
            .bind(("kind",        input.kind.as_str().to_string()))
            .bind(("color",       color))
            .bind(("description", input.description))
            .bind(("path",        normalized_path))
            .bind(("stack",       input.stack))
            .bind(("conventions", input.conventions))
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
        if let Some(n) = &patch.name        { validate_name(n).map_err(map_validation)?; }
        if let Some(c) = &patch.color       { validate_color(c).map_err(map_validation)?; }
        if let Some(Some(d)) = &patch.description { validate_description(d).map_err(map_validation)?; }
        if let Some(Some(s)) = &patch.stack       { validate_stack(s).map_err(map_validation)?; }
        if let Some(Some(c)) = &patch.conventions { validate_conventions(c).map_err(map_validation)?; }

        let normalized_path = match &patch.path {
            None             => None,             // leave unchanged
            Some(None)       => Some(None),       // clear
            Some(Some(p))    => Some(Some(normalize_path(p).map_err(map_validation)?)),
        };

        let mut sets: Vec<&str> = Vec::new();
        if patch.name.is_some()        { sets.push("name = $name"); }
        if patch.color.is_some()       { sets.push("color = $color"); }
        if patch.description.is_some() { sets.push("description = $description"); }
        if normalized_path.is_some()   { sets.push("path = $path"); }
        if patch.kind.is_some()        { sets.push("kind = $kind"); }
        if patch.status.is_some()      { sets.push("status = $status"); }
        if patch.stack.is_some()       { sets.push("stack = $stack"); }
        if patch.conventions.is_some() { sets.push("conventions = $conventions"); }

        if sets.is_empty() {
            return self.get(id).await;
        }

        sets.push("updated_at = time::now()");

        let sql = format!(
            "UPDATE type::thing('projects', $id) SET {} RETURN AFTER",
            sets.join(", ")
        );

        let mut q = self.db.query(sql).bind(("id", id.to_string()));
        if let Some(v) = patch.name        { q = q.bind(("name",        v.trim().to_string())); }
        if let Some(v) = patch.color       { q = q.bind(("color",       v)); }
        if let Some(v) = patch.description { q = q.bind(("description", v)); }
        if let Some(v) = normalized_path   { q = q.bind(("path",        v)); }
        if let Some(v) = patch.kind        { q = q.bind(("kind",        v.as_str().to_string())); }
        if let Some(v) = patch.status      { q = q.bind(("status",      v.as_str().to_string())); }
        if let Some(v) = patch.stack       { q = q.bind(("stack",       v)); }
        if let Some(v) = patch.conventions { q = q.bind(("conventions", v)); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("projects update failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects update deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(Project::from))
    }

    // ── Delete ────────────────────────────────────────────────────────────────

    /// Hard-delete a project. Tasks/learnings/notes pointing to it are NOT
    /// deleted — their `project_id` becomes orphan and the caller (REST/MCP
    /// layer) must decide how to expose those (typically: list with project=null).
    pub async fn delete(&self, id: &str) -> Result<bool, MemoryError> {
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

    /// Resolve a project reference to a project id.
    ///
    /// Behavior per variant:
    /// - `Id`:   exact match by Thing id; NotFound if no row.
    /// - `Path`: longest-prefix match against `projects.path` (case-insensitive,
    ///           component-aware). Only `kind="code"` rows are considered.
    /// - `Name`: case-insensitive equality. If multiple rows match, returns
    ///           Ambiguous with up to 10 candidates so the caller can retry
    ///           with `Id`.
    pub async fn resolve(
        &self,
        r:       ProjectRef<'_>,
        user_id: &str,
    ) -> Result<String, ResolveError> {
        match r {
            ProjectRef::Id(id) => self.resolve_by_id(id, user_id).await,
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
            .query(
                "SELECT * FROM projects
                 WHERE user_id = $uid AND kind = 'code' AND path != NONE",
            )
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        // Pick the row whose normalized path is the longest prefix of `target`.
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
            None => Err(ResolveError::NotFound { kind: "path", value: target }),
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
                        kind: r.kind,
                        path: r.path,
                    })
                    .collect();
                Err(ResolveError::Ambiguous { value: trimmed.into(), candidates })
            }
        }
    }

    /// Resolve, and if the input was a `Path` that matched no project,
    /// auto-create a minimal `kind="code"` project with that path. Used by
    /// `learning_save` so an agent working in a fresh repo can save without
    /// asking the user to register the project first.
    ///
    /// Auto-create only fires for Path; Id/Name still return NotFound.
    ///
    /// Returns `(project_id, was_created)`. Callers can use `was_created` to
    /// broadcast a `projects` data-changed event when a new row was inserted.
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
                    kind:        ProjectKind::Code,
                    color:       None,
                    description: Some("Auto-created from agent path".into()),
                    path:        Some(path),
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

/// Derive a human-friendly project name from a normalized path.
/// `/d/proyectos/klaave-web/src` → `klaave-web`.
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
        assert!(is_path_prefix("/Proj/Foo", "/proj/foo"));   // case-insensitive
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
    fn project_kind_roundtrip() {
        for s in ["code", "personal", "other"] {
            let k = ProjectKind::try_from(s).unwrap();
            assert_eq!(k.as_str(), s);
        }
        assert!(ProjectKind::try_from("invalid").is_err());
    }

    #[test]
    fn derive_project_name_basic() {
        assert_eq!(derive_project_name("/d/proyectos/klaave-web/src"), "src");
        assert_eq!(derive_project_name("/d/proyectos/klaave-web"), "klaave-web");
        assert_eq!(derive_project_name("/"), "Untitled");
    }
}
