// ProjectStore — project management backed by the Knowledge Graph.
//
// Projects are stored as knowledge_node records with node_type="project".
// The canonical project UUID lives in knowledge_node.project_id and is what
// tasks and all other entities use to reference a project.  knowledge_node.id
// is the graph node's own ID and is distinct from the project UUID.
//
// Resolution: callers identify a project via one of three alternative
// inputs — `project_id`, `project_path`, or `project_name`. The resolver
// picks the right one according to a fixed priority. A path matches against
// every root (folder) of every project — see `project_roots`.

use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;
use uuid::Uuid;

use crate::project_roots::{self, NewProjectRoot, ProjectRoot, ProjectRootPatch, RootRole};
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
    /// Path of the primary root (kept for backward compatibility).
    pub path:       Option<String>,
    /// Every folder of the project; at most one has `role = primary`.
    pub roots:      Vec<ProjectRoot>,
    pub created_at: String,
    pub updated_at: String,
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
// Internal row shape — deserializes from knowledge_node
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ProjectRow {
    user_id:    String,
    project_id: Option<String>,
    title:      String,
    properties: serde_json::Value,
    created_at: SurrealDatetime,
    updated_at: SurrealDatetime,
}

impl TryFrom<ProjectRow> for Project {
    type Error = MemoryError;

    fn try_from(r: ProjectRow) -> Result<Self, Self::Error> {
        let id = r.project_id.ok_or_else(|| {
            MemoryError::Storage(
                "knowledge_node of type 'project' is missing project_id field".into(),
            )
        })?;
        let color = r.properties.get("color")
            .and_then(|v| v.as_str())
            .unwrap_or("#6366f1")
            .to_string();
        let roots = roots_from_properties(&r.properties, &r.title);
        let path = roots.iter()
            .find(|root| root.role == RootRole::Primary)
            .map(|root| root.path.clone());
        Ok(Self {
            id,
            user_id:    r.user_id,
            name:       r.title,
            color,
            path,
            roots,
            created_at: r.created_at.0.to_rfc3339(),
            updated_at: r.updated_at.0.to_rfc3339(),
        })
    }
}

/// Reads `properties.roots`, falling back to a primary root built from the legacy
/// `properties.path` (projects written before migration 006).
fn roots_from_properties(props: &serde_json::Value, project_name: &str) -> Vec<ProjectRoot> {
    if let Some(raw) = props.get("roots").filter(|v| !v.is_null()) {
        match serde_json::from_value::<Vec<ProjectRoot>>(raw.clone()) {
            Ok(roots) => return roots,
            Err(e) => tracing::error!("corrupt properties.roots ignored for project '{project_name}': {e}"),
        }
    }
    props.get("path")
        .and_then(|v| v.as_str())
        .map(|p| vec![project_roots::primary_root_from_path(p, project_name)])
        .unwrap_or_default()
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
    MemoryError::Invalid(e)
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
            .query(
                "SELECT * FROM knowledge_node
                 WHERE user_id = $uid AND node_type = 'project' AND status != 'archived'
                 ORDER BY created_at ASC",
            )
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects list failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects deserialize: {e}")))?;

        Ok(rows.into_iter().filter_map(|r| match Project::try_from(r) {
            Ok(p)  => Some(p),
            Err(e) => { tracing::error!("corrupt project node skipped: {e}"); None }
        }).collect())
    }

    pub async fn get(&self, id: &str) -> Result<Option<Project>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * FROM knowledge_node
                 WHERE project_id = $pid AND node_type = 'project' LIMIT 1",
            )
            .bind(("pid", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects get failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects get deserialize: {e}")))?;

        rows.into_iter().next().map(Project::try_from).transpose()
    }

    // ── Create ────────────────────────────────────────────────────────────────

    pub async fn create(&self, input: NewProject) -> Result<Project, MemoryError> {
        validate_name(&input.name).map_err(map_validation)?;
        let color = input.color.unwrap_or_else(|| "#6366f1".to_string());
        validate_color(&color).map_err(map_validation)?;

        let home = project_roots::home_dir_from_env();
        let normalized_path = match input.path {
            Some(p) => Some(project_roots::validate_root_path(&p, home.as_deref()).map_err(map_validation)?),
            None    => None,
        };
        let roots: Vec<ProjectRoot> = normalized_path.iter()
            .map(|p| project_roots::primary_root_from_path(p, &input.name))
            .collect();

        let count = self.count_for_user(&input.user_id).await?;
        if count >= MAX_PROJECTS_PER_USER {
            return Err(MemoryError::Storage(format!(
                "project quota reached ({MAX_PROJECTS_PER_USER}/user)"
            )));
        }

        let project_id = Uuid::new_v4().to_string();
        let node_id    = Uuid::new_v4().to_string();

        let mut props = serde_json::json!({ "color": color, "roots": roots });
        if let Some(p) = &normalized_path    { props["path"]        = serde_json::json!(p); }
        if let Some(d) = &input.description  { props["description"] = serde_json::json!(d); }
        if let Some(s) = &input.stack        { props["stack"]       = serde_json::json!(s); }
        if let Some(c) = &input.conventions  { props["conventions"] = serde_json::json!(c); }

        let mut res = self.db
            .query(
                "CREATE type::thing('knowledge_node', $node_id) CONTENT {
                    user_id:         $user_id,
                    project_id:      $project_id,
                    parent_id:       NONE,
                    title:           $name,
                    content:         '',
                    node_type:       'project',
                    status:          'active',
                    tags:            ['proyecto'],
                    aliases:         [],
                    properties:      $props,
                    embedding:       NONE,
                    created_by:      'user',
                    created_by_name: NONE,
                    agent_context:   NONE,
                    created_at:      time::now(),
                    updated_at:      time::now()
                } RETURN *",
            )
            .bind(("node_id",    node_id))
            .bind(("user_id",    input.user_id))
            .bind(("project_id", project_id))
            .bind(("name",       input.name.trim().to_string()))
            .bind(("props",      props))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects create failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects create deserialize: {e}")))?;

        let row = rows.into_iter().next()
            .ok_or_else(|| MemoryError::Storage("projects create returned no row".into()))?;
        Project::try_from(row)
    }

    async fn count_for_user(&self, user_id: &str) -> Result<usize, MemoryError> {
        #[derive(Deserialize)]
        struct Cnt { cnt: i64 }
        let mut res = self.db
            .query(
                "SELECT count() AS cnt FROM knowledge_node
                 WHERE user_id = $uid AND node_type = 'project' AND status != 'archived'
                 GROUP ALL",
            )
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

        // The project path is the primary root: changing it rewrites the root list.
        if let Some(path) = &patch.path {
            let Some(current) = self.get(id).await? else { return Ok(None) };
            let roots = roots_with_primary_path(current.roots, path.as_deref(), &current.name)?;
            self.write_roots(id, &roots).await?;
        }

        let mut sets: Vec<&str> = Vec::new();
        if patch.name.is_some()      { sets.push("title = $name"); }
        if patch.color.is_some()     { sets.push("properties.color = $color"); }

        if sets.is_empty() {
            return self.get(id).await;
        }

        sets.push("updated_at = time::now()");

        let sql = format!(
            "UPDATE knowledge_node SET {}
             WHERE project_id = $pid AND node_type = 'project'
             RETURN AFTER",
            sets.join(", ")
        );

        let mut q = self.db.query(sql).bind(("pid", id.to_string()));
        if let Some(v) = patch.name  { q = q.bind(("name",  v.trim().to_string())); }
        if let Some(v) = patch.color { q = q.bind(("color", v)); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("projects update failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects update deserialize: {e}")))?;

        rows.into_iter().next().map(Project::try_from).transpose()
    }

    // ── Delete ────────────────────────────────────────────────────────────────

    pub async fn delete(&self, id: &str) -> Result<bool, MemoryError> {
        // Remove graph edges that reference any node belonging to this project.
        self.db
            .query(
                "DELETE FROM links
                 WHERE in  IN (SELECT VALUE id FROM knowledge_node WHERE project_id = $pid)
                    OR out IN (SELECT VALUE id FROM knowledge_node WHERE project_id = $pid)",
            )
            .bind(("pid", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("cascade delete links failed: {e}")))?;

        // Remove learnings and sessions tied to this project.
        // work_session_logs must be deleted before work_sessions (FK-like dependency).
        self.db
            .query(
                "DELETE FROM work_session_logs
                 WHERE session_id IN (
                     SELECT VALUE meta::id(id) FROM work_sessions WHERE project_id = $pid
                 )",
            )
            .bind(("pid", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("cascade delete work_session_logs failed: {e}")))?;
        // Imported git activity of this project.
        self.db
            .query(
                "DELETE activity_event WHERE project_id = $pid;
                 DELETE activity_goal WHERE project_id = $pid;
                 DELETE review_item WHERE project_id = $pid;
                 DELETE git_branch WHERE project_id = $pid;
                 DELETE type::thing('git_import_state', $pid);",
            )
            .bind(("pid", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("cascade delete activity failed: {e}")))?;

        for table in ["agent_learnings", "work_sessions"] {
            self.db
                .query(format!("DELETE FROM {table} WHERE project_id = $pid"))
                .bind(("pid", id.to_string()))
                .await
                .map_err(|e| MemoryError::Storage(format!("cascade delete {table} failed: {e}")))?;
        }

        // Cascade: remove all child nodes belonging to this project.
        for node_type in ["task", "task_group", "decision"] {
            self.db
                .query("DELETE FROM knowledge_node WHERE project_id = $pid AND node_type = $nt")
                .bind(("pid", id.to_string()))
                .bind(("nt",  node_type.to_string()))
                .await
                .map_err(|e| MemoryError::Storage(format!("cascade delete {node_type}s failed: {e}")))?;
        }

        let mut res = self.db
            .query(
                "DELETE FROM knowledge_node
                 WHERE project_id = $pid AND node_type = 'project'
                 RETURN BEFORE",
            )
            .bind(("pid", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects delete failed: {e}")))?;

        let deleted: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects delete deserialize: {e}")))?;

        Ok(!deleted.is_empty())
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

    /// Persists the root list and keeps the legacy `properties.path` in sync with the
    /// primary root. Callers validate the list first.
    async fn write_roots(&self, project_id: &str, roots: &[ProjectRoot]) -> Result<Option<Project>, MemoryError> {
        let primary_path = roots.iter()
            .find(|r| r.role == RootRole::Primary)
            .map_or(serde_json::Value::Null, |r| serde_json::Value::String(r.path.clone()));
        let roots_val = serde_json::to_value(roots)
            .map_err(|e| MemoryError::Storage(format!("serialize roots: {e}")))?;

        let mut res = self.db
            .query(
                "UPDATE knowledge_node
                 SET properties.roots = $roots, properties.path = $path, updated_at = time::now()
                 WHERE project_id = $pid AND node_type = 'project'
                 RETURN AFTER",
            )
            .bind(("pid",   project_id.to_string()))
            .bind(("roots", roots_val))
            .bind(("path",  primary_path))
            .await
            .map_err(|e| MemoryError::Storage(format!("projects roots update failed: {e}")))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("projects roots update deserialize: {e}")))?;
        rows.into_iter().next().map(Project::try_from).transpose()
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
            .query(
                "SELECT * FROM knowledge_node
                 WHERE project_id = $pid AND user_id = $uid AND node_type = 'project'
                 LIMIT 1",
            )
            .bind(("pid", id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| ResolveError::Storage(e.to_string()))?;
        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| ResolveError::Storage(e.to_string()))?;
        rows.into_iter().next()
            .ok_or_else(|| ResolveError::NotFound { kind: "id", value: id.into() })
            .and_then(|r| r.project_id.ok_or_else(|| ResolveError::Storage(
                "project node missing project_id".into()
            )))
    }

    async fn resolve_by_path(&self, path: &str, user_id: &str) -> Result<String, ResolveError> {
        let target = normalize_path(path).map_err(ResolveError::Invalid)?;

        let mut res = self.db
            .query(
                "SELECT * FROM knowledge_node
                 WHERE user_id = $uid AND node_type = 'project' AND status != 'archived'",
            )
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        let rows: Vec<ProjectRow> = res.take(0)
            .map_err(|e| ResolveError::Storage(e.to_string()))?;

        // Longest matching root wins, across every root of every project. Projects sharing
        // exactly the same folder are reported as ambiguous instead of guessed.
        let mut best_len = 0;
        let mut best: Vec<ProjectRow> = Vec::new();
        for row in rows {
            let longest = roots_from_properties(&row.properties, &row.title).iter()
                .filter(|root| is_path_prefix(&target, &root.path))
                .map(|root| root.path.len())
                .max();
            let Some(len) = longest else { continue };
            if len > best_len {
                best_len = len;
                best = vec![row];
            } else if len == best_len {
                best.push(row);
            }
        }

        if best.len() > 1 {
            let candidates = best.into_iter().filter_map(|r| {
                let path = roots_from_properties(&r.properties, &r.title).into_iter()
                    .find(|root| root.role == RootRole::Primary)
                    .map(|root| root.path);
                Some(ProjectCandidate { id: r.project_id?, name: r.title, path })
            }).collect();
            return Err(ResolveError::Ambiguous { value: target, candidates });
        }
        match best.into_iter().next() {
            Some(row) => row.project_id.ok_or_else(|| ResolveError::Storage(
                "project node missing project_id".into()
            )),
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
                "SELECT * FROM knowledge_node
                 WHERE user_id = $uid
                   AND node_type = 'project'
                   AND status != 'archived'
                   AND string::lowercase(title) = string::lowercase($name)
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
            1 => {
                let r = rows.into_iter().next().unwrap();
                r.project_id.ok_or_else(|| ResolveError::Storage(
                    "project node missing project_id".into()
                ))
            }
            _ => {
                let candidates: Vec<ProjectCandidate> = rows.into_iter()
                    .take(10)
                    .filter_map(|r| {
                        let id = r.project_id?;
                        Some(ProjectCandidate {
                            id,
                            name: r.title,
                            path: r.properties.get("path").and_then(|v| v.as_str()).map(|s| s.to_string()),
                        })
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

    #[test]
    fn derive_project_name_basic() {
        assert_eq!(derive_project_name("/d/proyectos/klaave-web/src"), "src");
        assert_eq!(derive_project_name("/d/proyectos/klaave-web"), "klaave-web");
        assert_eq!(derive_project_name("/"), "Untitled");
    }
}
