// Agent learnings — technical knowledge saved by AI agents about projects.
//
// Distinct from user_learnings (interaction preferences) — these are
// project-scoped technical learnings: conventions, patterns, errors, and
// gotchas. Project *decisions* are NOT stored here — they live in the
// knowledge graph as knowledge_node records with node_type='decision', so
// they can be linked to their context and superseded without losing history
// (see NodeType::Decision / RelationType::Supersedes in knowledge_store.rs).
//
// Any agent (Claude, Gemini, Codex, etc.) can save and query learnings via
// MCP. Claude Code additionally injects them at session start via the hooks
// endpoint.
//
// Learnings reference projects via `project_id` (resolved from id/path/name
// by the caller — usually `ProjectStore::resolve_or_auto_create`). Global
// learnings have `scope="global"` and `project_id=None`.

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

pub const VALID_CATEGORIES: &[&str] = &[
    "convention", "error", "pattern", "gotcha",
];
pub const VALID_SCOPES: &[&str] = &["global", "project"];
pub const MAX_CONTENT_LEN: usize = 4096;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentLearning {
    pub id:         String,
    pub user_id:    String,
    pub content:    String,
    /// One of VALID_CATEGORIES.
    pub category:   String,
    /// One of VALID_SCOPES.
    pub scope:      String,
    /// Reference to a `projects` row id. None when scope = "global".
    pub project_id: Option<String>,
    /// Agent that saved this learning, e.g. "Claude", "Gemini", "Codex", "user".
    pub agent_name: String,
    pub created_at: String,
}

pub struct NewAgentLearning {
    pub user_id:    String,
    pub content:    String,
    pub category:   String,
    pub scope:      String,
    pub project_id: Option<String>,
    pub agent_name: String,
}

#[derive(Debug, Default)]
pub struct PatchAgentLearning {
    pub content:    Option<String>,
    pub category:   Option<String>,
    pub scope:      Option<String>,
    /// `None` = leave unchanged. `Some(None)` = clear. `Some(Some(id))` = set.
    pub project_id: Option<Option<String>>,
}

pub struct LearningFilter {
    pub user_id:    String,
    /// None = both scopes; Some("global") or Some("project") = filter.
    pub scope:      Option<String>,
    /// When set, returns learnings whose project_id matches plus all global
    /// learnings for the same user (so the agent gets project + global in one call).
    pub project_id: Option<String>,
    pub category:   Option<String>,
    pub limit:      Option<usize>,
}

// ---------------------------------------------------------------------------
// Internal row shape
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct LearningRow {
    id:         Thing,
    user_id:    String,
    content:    String,
    category:   String,
    scope:      String,
    project_id: Option<String>,
    agent_name: String,
    created_at: SurrealDatetime,
}

impl From<LearningRow> for AgentLearning {
    fn from(r: LearningRow) -> Self {
        Self {
            id:         r.id.id.to_string().trim_matches('`').to_string(),
            user_id:    r.user_id,
            content:    r.content,
            category:   r.category,
            scope:      r.scope,
            project_id: r.project_id,
            agent_name: r.agent_name,
            created_at: r.created_at.0.to_rfc3339(),
        }
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct AgentLearningsStore {
    db: SurrealDb,
}

impl AgentLearningsStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    pub async fn save(&self, input: NewAgentLearning) -> Result<AgentLearning, MemoryError> {
        validate_category(&input.category)?;
        validate_scope(&input.scope)?;
        validate_content(&input.content)?;

        if input.scope == "project" && input.project_id.is_none() {
            return Err(MemoryError::Storage(
                "project_id is required when scope = \"project\"".into(),
            ));
        }
        if input.scope == "global" && input.project_id.is_some() {
            return Err(MemoryError::Storage(
                "project_id must not be set when scope = \"global\"".into(),
            ));
        }

        let id = Uuid::new_v4().to_string();

        let mut res = self.db
            .query(
                "CREATE agent_learnings CONTENT {
                    id:         type::thing('agent_learnings', $id),
                    user_id:    $user_id,
                    content:    $content,
                    category:   $category,
                    scope:      $scope,
                    project_id: $project_id,
                    agent_name: $agent_name,
                    created_at: time::now()
                } RETURN *",
            )
            .bind(("id",         id))
            .bind(("user_id",    input.user_id))
            .bind(("content",    input.content.trim().to_string()))
            .bind(("category",   input.category))
            .bind(("scope",      input.scope))
            .bind(("project_id", input.project_id))
            .bind(("agent_name", input.agent_name))
            .await
            .map_err(|e| MemoryError::Storage(format!("agent_learnings save failed: {e}")))?;

        let rows: Vec<LearningRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("agent_learnings save deserialize: {e}")))?;

        rows.into_iter().next().map(AgentLearning::from)
            .ok_or_else(|| MemoryError::Storage("agent_learnings save returned no row".into()))
    }

    /// List learnings matching the filter.
    ///
    /// When `project_id` is set, returns the union of learnings with that
    /// project_id and learnings with scope="global" for the same user.
    pub async fn list(&self, filter: LearningFilter) -> Result<Vec<AgentLearning>, MemoryError> {
        if let Some(s) = &filter.scope {
            validate_scope(s)?;
        }
        let limit = filter.limit.unwrap_or(20).min(100);
        let uid   = filter.user_id.clone();

        let rows = match (&filter.scope, &filter.project_id) {
            (Some(s), Some(pid)) if s == "project" => {
                let mut res = self.db.query(
                    "SELECT * FROM agent_learnings
                     WHERE user_id = $uid
                       AND ((scope = 'project' AND project_id = $pid) OR scope = 'global')
                       AND ($category IS NONE OR category = $category)
                     ORDER BY created_at DESC
                     LIMIT $limit",
                )
                .bind(("uid",      uid))
                .bind(("pid",      pid.clone()))
                .bind(("category", filter.category.clone()))
                .bind(("limit",    limit as i64))
                .await
                .map_err(|e| MemoryError::Storage(format!("agent_learnings list failed: {e}")))?;
                res.take::<Vec<LearningRow>>(0)
                    .map_err(|e| MemoryError::Storage(format!("agent_learnings list deserialize: {e}")))?
            }
            (Some(s), _) if s == "global" => {
                let mut res = self.db.query(
                    "SELECT * FROM agent_learnings
                     WHERE user_id = $uid
                       AND scope = 'global'
                       AND ($category IS NONE OR category = $category)
                     ORDER BY created_at DESC
                     LIMIT $limit",
                )
                .bind(("uid",      uid))
                .bind(("category", filter.category.clone()))
                .bind(("limit",    limit as i64))
                .await
                .map_err(|e| MemoryError::Storage(format!("agent_learnings list (global) failed: {e}")))?;
                res.take::<Vec<LearningRow>>(0)
                    .map_err(|e| MemoryError::Storage(format!("agent_learnings list (global) deserialize: {e}")))?
            }
            _ => {
                let mut res = self.db.query(
                    "SELECT * FROM agent_learnings
                     WHERE user_id = $uid
                       AND ($category IS NONE OR category = $category)
                     ORDER BY created_at DESC
                     LIMIT $limit",
                )
                .bind(("uid",      uid))
                .bind(("category", filter.category.clone()))
                .bind(("limit",    limit as i64))
                .await
                .map_err(|e| MemoryError::Storage(format!("agent_learnings list (all) failed: {e}")))?;
                res.take::<Vec<LearningRow>>(0)
                    .map_err(|e| MemoryError::Storage(format!("agent_learnings list (all) deserialize: {e}")))?
            }
        };

        Ok(rows.into_iter().map(AgentLearning::from).collect())
    }

    /// Full-text search over learning content (BM25). When `project_id` is
    /// provided, restricts to learnings with that id plus all global ones.
    pub async fn search(
        &self,
        user_id:    &str,
        query:      &str,
        project_id: Option<&str>,
        limit:      usize,
    ) -> Result<Vec<AgentLearning>, MemoryError> {
        let limit = limit.min(50);

        let rows = match project_id {
            Some(pid) => {
                let mut res = self.db.query(
                    "SELECT * FROM agent_learnings
                     WHERE user_id = $uid
                       AND ((scope = 'project' AND project_id = $pid) OR scope = 'global')
                       AND content @@ $query
                     ORDER BY created_at DESC
                     LIMIT $limit",
                )
                .bind(("uid",   user_id.to_string()))
                .bind(("pid",   pid.to_string()))
                .bind(("query", query.to_string()))
                .bind(("limit", limit as i64))
                .await
                .map_err(|e| MemoryError::Storage(format!("agent_learnings search failed: {e}")))?;
                res.take::<Vec<LearningRow>>(0)
                    .map_err(|e| MemoryError::Storage(format!("agent_learnings search deserialize: {e}")))?
            }
            None => {
                let mut res = self.db.query(
                    "SELECT * FROM agent_learnings
                     WHERE user_id = $uid AND content @@ $query
                     ORDER BY created_at DESC
                     LIMIT $limit",
                )
                .bind(("uid",   user_id.to_string()))
                .bind(("query", query.to_string()))
                .bind(("limit", limit as i64))
                .await
                .map_err(|e| MemoryError::Storage(format!("agent_learnings search (global) failed: {e}")))?;
                res.take::<Vec<LearningRow>>(0)
                    .map_err(|e| MemoryError::Storage(format!("agent_learnings search (global) deserialize: {e}")))?
            }
        };

        Ok(rows.into_iter().map(AgentLearning::from).collect())
    }

    pub async fn update(
        &self,
        id:      &str,
        user_id: &str,
        patch:   PatchAgentLearning,
    ) -> Result<Option<AgentLearning>, MemoryError> {
        if let Some(c) = &patch.content  { validate_content(c)?; }
        if let Some(c) = &patch.category { validate_category(c)?; }
        if let Some(s) = &patch.scope    { validate_scope(s)?; }

        // Validate scope/project_id consistency when both are changing together.
        if let Some(scope) = &patch.scope {
            if scope == "project" && matches!(&patch.project_id, Some(None)) {
                return Err(MemoryError::Storage(
                    "project_id is required when scope = \"project\"".into(),
                ));
            }
            if scope == "global" && matches!(&patch.project_id, Some(Some(_))) {
                return Err(MemoryError::Storage(
                    "project_id must not be set when scope = \"global\"".into(),
                ));
            }
        }

        let mut sets: Vec<&str> = Vec::new();
        if patch.content.is_some()    { sets.push("content = $content"); }
        if patch.category.is_some()   { sets.push("category = $category"); }
        if patch.scope.is_some()      { sets.push("scope = $scope"); }
        if patch.project_id.is_some() { sets.push("project_id = $project_id"); }

        if sets.is_empty() {
            return self.get(id).await;
        }

        let sql = format!(
            "UPDATE type::thing('agent_learnings', $id) SET {} WHERE user_id = $uid RETURN AFTER",
            sets.join(", ")
        );

        let mut q = self.db.query(sql)
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()));
        if let Some(v) = patch.content    { q = q.bind(("content",    v.trim().to_string())); }
        if let Some(v) = patch.category   { q = q.bind(("category",   v)); }
        if let Some(v) = patch.scope      { q = q.bind(("scope",      v)); }
        if let Some(v) = patch.project_id { q = q.bind(("project_id", v)); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("agent_learnings update failed: {e}")))?;

        let rows: Vec<LearningRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("agent_learnings update deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(AgentLearning::from))
    }

    pub async fn delete(&self, id: &str, user_id: &str) -> Result<bool, MemoryError> {
        let mut res = self.db
            .query("DELETE type::thing('agent_learnings', $id) WHERE user_id = $uid RETURN BEFORE")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("agent_learnings delete failed: {e}")))?;

        let deleted: Vec<LearningRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("agent_learnings delete deserialize: {e}")))?;

        Ok(!deleted.is_empty())
    }

    pub async fn get(&self, id: &str) -> Result<Option<AgentLearning>, MemoryError> {
        let mut res = self.db
            .query("SELECT * FROM type::thing('agent_learnings', $id)")
            .bind(("id", id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("agent_learnings get failed: {e}")))?;

        let rows: Vec<LearningRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("agent_learnings get deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(AgentLearning::from))
    }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

fn validate_category(cat: &str) -> Result<(), MemoryError> {
    if VALID_CATEGORIES.contains(&cat) {
        Ok(())
    } else if cat == "decision" {
        Err(MemoryError::Storage(
            "category 'decision' is no longer valid here — project decisions are tracked in the \
             knowledge graph now. Use knowledge_save with node_type=\"decision\" (properties.rationale, \
             properties.alternatives_considered) instead of learning_save.".to_string(),
        ))
    } else {
        Err(MemoryError::Storage(format!(
            "invalid category '{cat}'; valid: {}",
            VALID_CATEGORIES.join(", ")
        )))
    }
}

fn validate_scope(scope: &str) -> Result<(), MemoryError> {
    if VALID_SCOPES.contains(&scope) {
        Ok(())
    } else {
        Err(MemoryError::Storage(format!(
            "invalid scope '{scope}'; valid: {}",
            VALID_SCOPES.join(", ")
        )))
    }
}

fn validate_content(content: &str) -> Result<(), MemoryError> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err(MemoryError::Storage("content cannot be empty".into()));
    }
    if trimmed.len() > MAX_CONTENT_LEN {
        return Err(MemoryError::Storage(format!(
            "content exceeds {MAX_CONTENT_LEN} characters"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decision_category_is_no_longer_valid() {
        assert!(!VALID_CATEGORIES.contains(&"decision"));
    }

    #[test]
    fn decision_category_error_redirects_to_knowledge_save() {
        let err = validate_category("decision").unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("knowledge_save"), "error should redirect to knowledge_save: {msg}");
        assert!(msg.contains("node_type"), "error should mention node_type=\"decision\": {msg}");
    }

    #[test]
    fn other_invalid_category_lists_valid_options() {
        let err = validate_category("not-a-category").unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("convention"), "error should list valid categories: {msg}");
        assert!(!msg.contains("knowledge_save"), "unrelated invalid input shouldn't mention knowledge_save: {msg}");
    }
}
