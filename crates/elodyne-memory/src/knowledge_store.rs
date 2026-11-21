// KnowledgeStore — SurrealDB-backed personal knowledge graph.
//
// Stores notes, projects, research, concepts and their relationships.
// Designed to replicate the core capabilities of Obsidian as a backend:
//   - Typed nodes (atomic, research, project, daily, moc, person, concept,
//     workflow, idea, task, decision)
//   - Bidirectional links between nodes with typed relations
//   - Full-text search (BM25) on title + content
//   - Semantic search (HNSW vector index) on embeddings
//   - Hybrid search (FTS + vector + RRF fusion)
//   - Backlink traversal
//   - Local graph (ego-network up to N hops)
//
// user_id is required on every node from day 1 so that multi-user support
// (family members, etc.) can be added later without schema changes.

use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::embedding::EmbeddingProvider;
use crate::surreal_db::{SurrealDb, knowledge_vector_index_dim, rebuild_knowledge_vector_index};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Node types
// ---------------------------------------------------------------------------

/// Valid node_type values. Stored as strings in SurrealDB.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeType {
    Atomic,
    Research,
    Project,
    Daily,
    Moc,
    Person,
    Concept,
    /// Step-by-step procedure or recipe for a recurring task.
    Workflow,
    /// Spark, hypothesis, or creative idea not yet developed.
    Idea,
    /// Kanban task — stored as knowledge_node with node_type='task'.
    Task,
    /// A decision made about a project, with rationale and alternatives in
    /// `properties`. Superseded by a newer decision via a `supersedes` link
    /// instead of being overwritten — the node's top-level `status` becomes
    /// "superseded" (still searchable, unlike "archived").
    Decision,
    /// A named slice of a project (layer, folder, algorithm, helper, cross-cutting
    /// feature, phase, ...). Other nodes join it through `module_ids`; modules relate to
    /// each other through `part_of` / `uses` links.
    Module,
    /// Something the project must achieve, possibly nested (phase → item). Status is
    /// computed from linked work — see `GoalStore`.
    Goal,
}

impl NodeType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Atomic    => "atomic",
            Self::Research  => "research",
            Self::Project   => "project",
            Self::Daily     => "daily",
            Self::Moc       => "moc",
            Self::Person    => "person",
            Self::Concept   => "concept",
            Self::Workflow  => "workflow",
            Self::Idea      => "idea",
            Self::Task      => "task",
            Self::Decision  => "decision",
            Self::Module    => "module",
            Self::Goal      => "goal",
        }
    }
}

impl std::fmt::Display for NodeType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl TryFrom<&str> for NodeType {
    type Error = String;

    fn try_from(s: &str) -> Result<Self, Self::Error> {
        match s {
            "atomic"   => Ok(Self::Atomic),
            "research" => Ok(Self::Research),
            "project"  => Ok(Self::Project),
            "daily"    => Ok(Self::Daily),
            "moc"      => Ok(Self::Moc),
            "person"   => Ok(Self::Person),
            "concept"  => Ok(Self::Concept),
            "workflow" => Ok(Self::Workflow),
            "idea"     => Ok(Self::Idea),
            "task"     => Ok(Self::Task),
            "decision" => Ok(Self::Decision),
            "module"   => Ok(Self::Module),
            "goal"     => Ok(Self::Goal),
            other => Err(format!(
                "invalid node_type '{other}'; valid: atomic, research, project, daily, moc, person, concept, workflow, idea, task, decision, module, goal"
            )),
        }
    }
}

// ---------------------------------------------------------------------------
// Relation types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationType {
    Wikilink,
    Parent,
    Child,
    Related,
    Cites,
    TaggedWith,
    Supports,
    Contradicts,
    /// From a decision node to the decision it replaces.
    Supersedes,
    /// Grouping without a fixed tree: a node may be part of several others. Cycles are
    /// rejected (they would make "everything under X" undefined).
    PartOf,
    /// The source relies on the target, e.g. a module using a shared helper module.
    Uses,
    /// From a person to a module or node they look after (ongoing responsibility).
    Maintains,
    /// From a task, decision or note to the goal it moves forward.
    ContributesTo,
}

impl RelationType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Wikilink => "wikilink",
            Self::Parent => "parent",
            Self::Child => "child",
            Self::Related => "related",
            Self::Cites => "cites",
            Self::TaggedWith => "tagged_with",
            Self::Supports => "supports",
            Self::Contradicts => "contradicts",
            Self::Supersedes => "supersedes",
            Self::PartOf => "part_of",
            Self::Uses => "uses",
            Self::Maintains => "maintains",
            Self::ContributesTo => "contributes_to",
        }
    }
}

impl std::fmt::Display for RelationType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl TryFrom<&str> for RelationType {
    type Error = String;

    fn try_from(s: &str) -> Result<Self, Self::Error> {
        match s {
            "wikilink" => Ok(Self::Wikilink),
            "parent" => Ok(Self::Parent),
            "child" => Ok(Self::Child),
            "related" => Ok(Self::Related),
            "cites" => Ok(Self::Cites),
            "tagged_with" => Ok(Self::TaggedWith),
            "supports" => Ok(Self::Supports),
            "contradicts" => Ok(Self::Contradicts),
            "supersedes" => Ok(Self::Supersedes),
            "part_of" => Ok(Self::PartOf),
            "uses" => Ok(Self::Uses),
            "maintains" => Ok(Self::Maintains),
            "contributes_to" => Ok(Self::ContributesTo),
            other => Err(format!(
                "invalid relation '{other}'; valid: wikilink, parent, child, related, cites, tagged_with, supports, contradicts, supersedes, part_of, uses, maintains, contributes_to"
            )),
        }
    }
}

// ---------------------------------------------------------------------------
// Public data types
// ---------------------------------------------------------------------------

fn default_created_by() -> String { "user".to_string() }

/// A knowledge graph node as returned by the API.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeNode {
    pub id: String,
    pub title: String,
    pub content: String,
    pub node_type: String,
    pub status: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub properties: Value,
    pub user_id: String,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    /// Modules (`knowledge_node:<uuid>` ids) this node belongs to; any number.
    #[serde(default)]
    pub module_ids: Vec<String>,
    /// Person (`knowledge_node:<uuid>`) who decided or did this; `None` = unknown.
    #[serde(default)]
    pub author_id: Option<String>,
    /// Who recorded it: "user" or "agent" (see `created_by_name`).
    #[serde(default = "default_created_by")]
    pub created_by: String,
    pub created_by_name: Option<String>,
    pub agent_context: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A directed edge between two nodes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeLink {
    pub id: String,
    pub from_id: String,
    pub to_id: String,
    pub relation_type: String,
    pub created_at: String,
    pub metadata: Value,
    /// Title of the source node — populated by get_backlinks, None elsewhere.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_title: Option<String>,
    /// Title of the target node — populated by get_edges, None elsewhere.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_title: Option<String>,
}

/// Payload for creating a new node.
#[derive(Debug, Clone)]
pub struct NewKnowledgeNode {
    pub title: String,
    pub content: String,
    pub node_type: NodeType,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub properties: Value,
    pub embedding: Option<Vec<f32>>,
    pub user_id: String,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    /// Must already be validated against the node's project (`ModuleStore::resolve_module_refs`).
    pub module_ids: Vec<String>,
    /// Must already be resolved to a person id (`PersonStore::resolve_author`).
    pub author_id: Option<String>,
    pub created_by: Option<String>,
    pub created_by_name: Option<String>,
    pub agent_context: Option<String>,
}

/// Fields that can be patched on an existing node.
#[derive(Debug, Clone, Default)]
pub struct NodePatch {
    pub title: Option<String>,
    pub content: Option<String>,
    pub node_type: Option<String>,
    pub status: Option<String>,
    pub tags: Option<Vec<String>>,
    pub aliases: Option<Vec<String>>,
    pub properties: Option<Value>,
    /// `None` keeps the stored vector, `Some(None)` clears it (the text changed but no new
    /// vector could be computed, so the old one would be stale), `Some(Some(v))` replaces it.
    pub embedding: Option<Option<Vec<f32>>>,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    /// Replaces the whole membership list. Must already be validated against the project.
    pub module_ids: Option<Vec<String>>,
    /// `None` keeps the author, `Some(None)` clears it, `Some(Some(id))` sets it.
    pub author_id: Option<Option<String>>,
}

/// Filter for listing nodes.
#[derive(Debug, Clone, Default)]
pub struct NodeFilter {
    pub user_id: Option<String>,
    pub node_type: Option<String>,
    pub status: Option<String>,
    pub tag: Option<String>,
    pub title_contains: Option<String>,
    pub project_id: Option<String>,
    /// Only nodes belonging to this module (any of their memberships).
    pub module_id: Option<String>,
    /// Only nodes authored by this person.
    pub author_id: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

/// Restricts a search to a project and/or a module.
#[derive(Debug, Clone, Copy, Default)]
pub struct SearchScope<'a> {
    pub project_id: Option<&'a str>,
    pub module_id: Option<&'a str>,
    pub author_id: Option<&'a str>,
}

impl SearchScope<'_> {
    /// Extra `AND ...` conditions for this scope; bind with `bind_scope`.
    fn clause(&self) -> String {
        let mut clause = String::new();
        if self.project_id.is_some() {
            clause.push_str(" AND project_id = $pid");
        }
        if self.module_id.is_some() {
            clause.push_str(" AND module_ids CONTAINS $mid");
        }
        if self.author_id.is_some() {
            clause.push_str(" AND author_id = $aid");
        }
        clause
    }
}

/// Graph data for canvas rendering.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GraphData {
    pub nodes: Vec<KnowledgeNode>,
    pub edges: Vec<KnowledgeLink>,
}

/// Hierarchical tree node returned by `get_tree`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNode {
    pub id:             String,
    pub title:          String,
    pub node_type:      String,
    /// Total number of direct children (even if `children` is empty due to depth cap).
    pub children_count: usize,
    pub children:       Vec<TreeNode>,
}

/// A search result entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeSearchHit {
    pub node: KnowledgeNode,
    pub score: f32,
    pub highlights: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal SurrealDB record shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct NodeRecord {
    id: Thing,
    title: String,
    content: String,
    node_type: String,
    status: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    properties: Value,
    user_id: String,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    parent_id: Option<String>,
    #[serde(default)]
    module_ids: Option<Vec<String>>,
    #[serde(default)]
    author_id: Option<String>,
    #[serde(default)]
    created_by: Option<String>,
    #[serde(default)]
    created_by_name: Option<String>,
    #[serde(default)]
    agent_context: Option<String>,
    created_at: SurrealDatetime,
    updated_at: SurrealDatetime,
}

impl NodeRecord {
    fn into_node(self) -> KnowledgeNode {
        KnowledgeNode {
            id: thing_to_string(self.id),
            title: self.title,
            content: self.content,
            node_type: self.node_type,
            status: self.status,
            tags: self.tags,
            aliases: self.aliases,
            properties: self.properties,
            user_id: self.user_id,
            project_id: self.project_id,
            parent_id: self.parent_id,
            module_ids: self.module_ids.unwrap_or_default(),
            author_id: self.author_id,
            created_by: self.created_by.unwrap_or_else(|| "user".to_string()),
            created_by_name: self.created_by_name,
            agent_context: self.agent_context,
            created_at: self.created_at.0.to_rfc3339(),
            updated_at: self.updated_at.0.to_rfc3339(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct LinkRecord {
    id: Thing,
    #[serde(rename = "in")]
    from: Thing,
    #[serde(rename = "out")]
    to: Thing,
    relation_type: String,
    created_at: SurrealDatetime,
    #[serde(default)]
    metadata: Value,
    #[serde(default)]
    to_title: Option<String>,
    #[serde(default)]
    from_title: Option<String>,
}

impl LinkRecord {
    fn into_link(self) -> KnowledgeLink {
        KnowledgeLink {
            id: thing_to_string(self.id),
            from_id: thing_to_string(self.from),
            to_id: thing_to_string(self.to),
            relation_type: self.relation_type,
            created_at: self.created_at.0.to_rfc3339(),
            metadata: self.metadata,
            to_title: self.to_title,
            from_title: self.from_title,
        }
    }
}

/// Binds the parameters referenced by `SearchScope::clause`.
fn bind_scope<'q, C: surrealdb::Connection>(
    mut q: surrealdb::method::Query<'q, C>,
    scope: SearchScope<'_>,
) -> surrealdb::method::Query<'q, C> {
    if let Some(pid) = scope.project_id {
        q = q.bind(("pid", pid.to_owned()));
    }
    if let Some(mid) = scope.module_id {
        q = q.bind(("mid", mid.to_owned()));
    }
    if let Some(aid) = scope.author_id {
        q = q.bind(("aid", aid.to_owned()));
    }
    q
}

/// Convert a SurrealDB `Thing` to "table:raw_id" string without backtick quoting.
///
/// SurrealDB's `Id::to_string()` wraps string IDs that contain special chars
/// (like UUID hyphens) in backticks: `table:\`uuid\``. We strip those so the
/// IDs round-trip cleanly through the API and back into SurrealQL bindings.
fn thing_to_string(thing: Thing) -> String {
    let id_str = thing.id.to_string();
    let id_clean = id_str.trim_matches('`');
    format!("{}:{}", thing.tb, id_clean)
}

// ---------------------------------------------------------------------------
// KnowledgeStore
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct KnowledgeStore {
    db: SurrealDb,
    /// Dimension of the active HNSW index on `knowledge_node.embedding`, set by
    /// `prepare_vector_index`/`reset_vector_index` when an embedding provider is activated.
    /// `None` = no active index: embeddings are dropped on write and hybrid search skips its
    /// vector leg. Writes hold the read lock for their whole DB round trip and a reset holds
    /// the write lock, so a vector can never land in an index of a different dimension.
    vector_dim: Arc<tokio::sync::RwLock<Option<usize>>>,
}

impl KnowledgeStore {
    pub fn new(db: SurrealDb) -> Self {
        Self {
            db,
            vector_dim: Arc::new(tokio::sync::RwLock::new(None)),
        }
    }

    // ── CRUD ────────────────────────────────────────────────────────────────

    /// Create a new knowledge node. Returns the created node.
    pub async fn create_node(&self, node: NewKnowledgeNode) -> Result<KnowledgeNode, MemoryError> {
        let id = Uuid::new_v4().to_string();

        // Held until the CREATE completes — see `vector_dim`.
        let index_dim = self.vector_dim.read().await;
        let node_embedding = usable_embedding(*index_dim, node.embedding);

        let node_type = node.node_type.as_str().to_owned();

        // Tasks need task_status in properties so the kanban board can display them.
        let properties = if node.node_type == NodeType::Task {
            let mut props = match node.properties {
                Value::Object(m) => m,
                _ => serde_json::Map::new(),
            };
            props.entry("task_status").or_insert_with(|| Value::String("todo".to_string()));
            props.entry("position").or_insert_with(|| serde_json::json!(0));
            Value::Object(props)
        } else {
            node.properties
        };

        // Option<Vec<f32>> cannot be bound directly — SurrealDB 2.x serializer rejects None enums.
        let embedding: serde_json::Value = node_embedding
            .map(|v| serde_json::to_value(v).unwrap_or(serde_json::Value::Null))
            .unwrap_or(serde_json::Value::Null);

        let created_by = node.created_by.unwrap_or_else(|| "user".to_string());

        let project_id_val: serde_json::Value = node
            .project_id
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);

        let parent_id_val: serde_json::Value = node
            .parent_id
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);

        let mut res = self
            .db
            .query(
                "CREATE type::thing('knowledge_node', $id) CONTENT {
                    title:         $title,
                    content:       $content,
                    node_type:     $node_type,
                    status:        'active',
                    tags:          $tags,
                    aliases:       $aliases,
                    properties:    $properties,
                    embedding:     $embedding,
                    user_id:       $user_id,
                    project_id:    $project_id,
                    parent_id:     $parent_id,
                    module_ids:    $module_ids,
                    author_id:     $author_id,
                    created_by:      $created_by,
                    created_by_name: $created_by_name,
                    agent_context:   $agent_context,
                    created_at:      time::now(),
                    updated_at:      time::now()
                }",
            )
            .bind(("id", id))
            .bind(("title", node.title))
            .bind(("content", node.content))
            .bind(("node_type", node_type))
            .bind(("tags", node.tags))
            .bind(("aliases", node.aliases))
            .bind(("properties", properties))
            .bind(("embedding", embedding))
            .bind(("user_id", node.user_id))
            .bind(("project_id", project_id_val))
            .bind(("parent_id", parent_id_val))
            .bind(("module_ids", node.module_ids))
            .bind(("author_id", node.author_id.map_or(serde_json::Value::Null, serde_json::Value::String)))
            .bind(("created_by", created_by))
            .bind(("created_by_name", node.created_by_name))
            .bind(("agent_context", node.agent_context))
            .await
            .map_err(|e| MemoryError::Storage(format!("create_node failed: {e}")))?;
        drop(index_dim);

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("create_node deserialize: {e}")))?;

        records
            .into_iter()
            .next()
            .map(NodeRecord::into_node)
            .ok_or_else(|| MemoryError::Storage("create_node returned no record".into()))
    }

    /// Get a node by its ID (format: `knowledge_node:<uuid>`).
    pub async fn get_node(&self, id: &str) -> Result<Option<KnowledgeNode>, MemoryError> {
        let clean = strip_table_prefix(id).to_owned();
        let mut res = self
            .db
            .query("SELECT * OMIT embedding FROM type::thing('knowledge_node', $id)")
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_node failed: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_node deserialize: {e}")))?;

        Ok(records.into_iter().next().map(NodeRecord::into_node))
    }

    /// Find a node by exact title (first match, active only).
    pub async fn get_node_by_title(
        &self,
        title: &str,
        user_id: &str,
    ) -> Result<Option<KnowledgeNode>, MemoryError> {
        let title = title.to_owned();
        let user_id = user_id.to_owned();
        let mut res = self
            .db
            .query(
                "SELECT * OMIT embedding FROM knowledge_node
                 WHERE title = $title AND user_id = $uid AND status != 'archived'
                 LIMIT 1",
            )
            .bind(("title", title))
            .bind(("uid", user_id))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_node_by_title failed: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_node_by_title deserialize: {e}")))?;

        Ok(records.into_iter().next().map(NodeRecord::into_node))
    }

    /// Update fields on an existing node. Returns the updated node.
    pub async fn update_node(
        &self,
        id: &str,
        patch: NodePatch,
    ) -> Result<KnowledgeNode, MemoryError> {
        let clean = strip_table_prefix(id);

        // Build a SET clause only for fields that are present in the patch.
        // Use time::now() directly in SurrealQL — binding chrono strings to TYPE datetime fails.
        let mut sets: Vec<String> = vec![
            "updated_at = time::now()".into(),
            // Heal legacy nodes that have NONE for created_by (schema requires string)
            "created_by = IF created_by IS NONE THEN 'user' ELSE created_by END".into(),
        ];
        if patch.title.is_some() {
            sets.push("title = $title".into());
        }
        if patch.content.is_some() {
            sets.push("content = $content".into());
        }
        if patch.node_type.is_some() {
            sets.push("node_type = $node_type".into());
        }
        if patch.status.is_some() {
            sets.push("status = $status".into());
        }
        if patch.tags.is_some() {
            sets.push("tags = $tags".into());
        }
        if patch.aliases.is_some() {
            sets.push("aliases = $aliases".into());
        }
        if patch.properties.is_some() {
            sets.push("properties = $properties".into());
        }
        // Held until the UPDATE completes — see `vector_dim`.
        let index_dim = self.vector_dim.read().await;
        let embedding = patch.embedding.map(|emb| usable_embedding(*index_dim, emb));
        match embedding {
            Some(Some(_)) => sets.push("embedding = $embedding".into()),
            Some(None) => sets.push("embedding = NONE".into()),
            None => {}
        }
        if patch.project_id.is_some() {
            sets.push("project_id = $project_id".into());
        }
        if patch.parent_id.is_some() {
            sets.push("parent_id = $parent_id".into());
        }
        if patch.module_ids.is_some() {
            sets.push("module_ids = $module_ids".into());
        } else if patch.project_id.is_some() {
            // Modules belong to a project: moving the node invalidates its memberships.
            sets.push("module_ids = []".into());
        }
        match &patch.author_id {
            Some(Some(_)) => sets.push("author_id = $author_id".into()),
            Some(None) => sets.push("author_id = NONE".into()),
            None => {}
        }

        let sql = format!(
            "UPDATE type::thing('knowledge_node', $id) SET {} RETURN AFTER",
            sets.join(", ")
        );

        // Convert Option<T> fields to serde_json::Value — SurrealDB 2.x .bind()
        // cannot serialize Option::None (enum). Only bind the values that are present;
        // unused bindings are ignored by SurrealDB when the param is absent from the query.
        let title_val: serde_json::Value = patch
            .title
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);
        let content_val: serde_json::Value = patch
            .content
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);
        let node_type_val: serde_json::Value = patch
            .node_type
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);
        let status_val: serde_json::Value = patch
            .status
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);
        let tags_val: serde_json::Value = patch
            .tags
            .map(|v| {
                serde_json::Value::Array(v.into_iter().map(serde_json::Value::String).collect())
            })
            .unwrap_or(serde_json::Value::Null);
        let aliases_val: serde_json::Value = patch
            .aliases
            .map(|v| {
                serde_json::Value::Array(v.into_iter().map(serde_json::Value::String).collect())
            })
            .unwrap_or(serde_json::Value::Null);
        let props_val: serde_json::Value = patch.properties.unwrap_or(serde_json::Value::Null);
        let emb_val: serde_json::Value = embedding
            .flatten()
            .map(|v| serde_json::to_value(v).unwrap_or(serde_json::Value::Null))
            .unwrap_or(serde_json::Value::Null);
        let project_id_val: serde_json::Value = patch
            .project_id
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);
        let parent_id_val: serde_json::Value = patch
            .parent_id
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null);

        let clean = clean.to_owned();
        let mut res = self
            .db
            .query(sql)
            .bind(("id", clean))
            .bind(("title", title_val))
            .bind(("content", content_val))
            .bind(("node_type", node_type_val))
            .bind(("status", status_val))
            .bind(("tags", tags_val))
            .bind(("aliases", aliases_val))
            .bind(("properties", props_val))
            .bind(("embedding", emb_val))
            .bind(("project_id", project_id_val))
            .bind(("parent_id", parent_id_val))
            .bind(("module_ids", patch.module_ids.unwrap_or_default()))
            .bind(("author_id", patch.author_id.flatten().unwrap_or_default()))
            .await
            .map_err(|e| MemoryError::Storage(format!("update_node failed: {e}")))?;
        drop(index_dim);

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("update_node deserialize: {e}")))?;

        records
            .into_iter()
            .next()
            .map(NodeRecord::into_node)
            .ok_or_else(|| MemoryError::Storage(format!("node {id} not found for update")))
    }

    /// Soft-delete a node (set status = 'archived') and remove all its links.
    pub async fn archive_node(&self, id: &str) -> Result<bool, MemoryError> {
        let clean = strip_table_prefix(id).to_owned();

        // Remove all edges connected to this node so the graph stays consistent.
        self.db
            .query(
                "DELETE FROM links WHERE in  = type::thing('knowledge_node', $id)
                                      OR out = type::thing('knowledge_node', $id)",
            )
            .bind(("id", clean.clone()))
            .await
            .map_err(|e| MemoryError::Storage(format!("archive_node delete_links failed: {e}")))?;

        let mut res = self
            .db
            .query(
                "UPDATE type::thing('knowledge_node', $id)
                 SET status = 'archived', updated_at = time::now()
                 RETURN BEFORE",
            )
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("archive_node failed: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("archive_node deserialize: {e}")))?;

        Ok(!records.is_empty())
    }

    // ── Links ────────────────────────────────────────────────────────────────

    /// Create a directed link between two nodes.
    pub async fn create_link(
        &self,
        from_id: &str,
        to_id: &str,
        relation: RelationType,
        metadata: Option<Value>,
    ) -> Result<KnowledgeLink, MemoryError> {
        let from_clean = strip_table_prefix(from_id).to_owned();
        let to_clean = strip_table_prefix(to_id).to_owned();
        let meta = metadata.unwrap_or(Value::Object(Default::default()));
        let rel = relation.as_str().to_owned();

        // Verify both nodes exist and are not archived before creating the relation.
        // SurrealDB RELATE creates the edge even if the referenced records do not exist,
        // so this check prevents phantom links to missing/deleted nodes.
        let mut check = self
            .db
            .query(
                "SELECT id FROM knowledge_node WHERE id = type::thing('knowledge_node', $from_id) AND status != 'archived';
                 SELECT id FROM knowledge_node WHERE id = type::thing('knowledge_node', $to_id)   AND status != 'archived'",
            )
            .bind(("from_id", from_clean.clone()))
            .bind(("to_id", to_clean.clone()))
            .await
            .map_err(|e| MemoryError::Storage(format!("create_link existence check: {e}")))?;

        // `id` is a native SurrealDB record id (Thing), not a self-describing value —
        // deserializing rows shaped `{ id }` into `serde_json::Value` fails with
        // "invalid type: enum, expected any valid JSON value". Use a typed row instead.
        #[derive(Deserialize)]
        struct IdRow {
            #[allow(dead_code)]
            id: Thing,
        }

        let from_found: Vec<IdRow> = check
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("create_link check deser: {e}")))?;
        if from_found.is_empty() {
            return Err(MemoryError::Storage(format!(
                "create_link: source node '{}' not found or archived", from_clean
            )));
        }

        let to_found: Vec<IdRow> = check
            .take(1)
            .map_err(|e| MemoryError::Storage(format!("create_link check deser: {e}")))?;
        if to_found.is_empty() {
            return Err(MemoryError::Storage(format!(
                "create_link: target node '{}' not found or archived", to_clean
            )));
        }

        if relation == RelationType::PartOf {
            self.ensure_no_part_of_cycle(&from_clean, &to_clean).await?;
        }
        if relation == RelationType::Maintains {
            self.ensure_is_person(&from_clean).await?;
        }

        let from_thing = surrealdb::sql::thing(&format!("knowledge_node:`{}`", from_clean))
            .map_err(|e| MemoryError::Storage(format!("invalid from_id: {e}")))?;
        let to_thing = surrealdb::sql::thing(&format!("knowledge_node:`{}`", to_clean))
            .map_err(|e| MemoryError::Storage(format!("invalid to_id: {e}")))?;

        let mut res = self
            .db
            .query(
                "RELATE $from->links->$to CONTENT {
                     relation_type: $rel,
                     created_at:    time::now(),
                     metadata:      $meta
                 }",
            )
            .bind(("from", from_thing))
            .bind(("to", to_thing))
            .bind(("rel", rel))
            .bind(("meta", meta))
            .await
            .map_err(|e| MemoryError::Storage(format!("create_link failed: {e}")))?;

        let records: Vec<LinkRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("create_link deserialize: {e}")))?;

        records
            .into_iter()
            .next()
            .map(LinkRecord::into_link)
            .ok_or_else(|| MemoryError::Storage("create_link returned no record".into()))
    }

    /// Rejects `from part_of to` when `to` already is (transitively) part of `from`, or
    /// when both are the same node. Walks `part_of` edges upwards from `to`, breadth-first,
    /// visiting each node once.
    async fn ensure_no_part_of_cycle(&self, from_clean: &str, to_clean: &str) -> Result<(), MemoryError> {
        const MAX_PART_OF_WALK: usize = 2_000;

        if from_clean == to_clean {
            return Err(MemoryError::Storage("a node cannot be part_of itself".into()));
        }
        let mut visited: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut frontier = vec![to_clean.to_string()];
        while !frontier.is_empty() {
            if visited.len() > MAX_PART_OF_WALK {
                return Err(MemoryError::Storage(format!(
                    "part_of hierarchy too large to check (> {MAX_PART_OF_WALK} nodes)"
                )));
            }
            let things: Vec<Thing> = frontier
                .iter()
                .map(|id| Thing::from(("knowledge_node", id.as_str())))
                .collect();
            let mut res = self
                .db
                .query("SELECT VALUE out FROM links WHERE relation_type = 'part_of' AND in IN $ids")
                .bind(("ids", things))
                .await
                .map_err(|e| MemoryError::Storage(format!("part_of cycle check failed: {e}")))?;
            let parents: Vec<Thing> = res
                .take(0)
                .map_err(|e| MemoryError::Storage(format!("part_of cycle check deserialize: {e}")))?;

            frontier.clear();
            for parent in parents {
                let id = strip_table_prefix(&thing_to_string(parent)).to_string();
                if id == from_clean {
                    return Err(MemoryError::Storage(
                        "part_of cycle: the target is already part of the source".into(),
                    ));
                }
                if visited.insert(id.clone()) {
                    frontier.push(id);
                }
            }
        }
        Ok(())
    }

    /// `maintains` links always start at a person.
    async fn ensure_is_person(&self, node_clean: &str) -> Result<(), MemoryError> {
        let mut res = self
            .db
            .query("SELECT VALUE node_type FROM type::thing('knowledge_node', $id)")
            .bind(("id", node_clean.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("maintains check failed: {e}")))?;
        let types: Vec<String> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("maintains check deserialize: {e}")))?;
        if types.first().map(String::as_str) != Some("person") {
            return Err(MemoryError::Invalid("'maintains' links must start at a person".into()));
        }
        Ok(())
    }

    /// Delete a link by its ID (format: `links:<uuid>`).
    pub async fn delete_link(&self, id: &str) -> Result<bool, MemoryError> {
        let clean = strip_table_prefix(id).to_owned();
        let mut res = self
            .db
            .query("DELETE type::thing('links', $id) RETURN BEFORE")
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("delete_link failed: {e}")))?;

        let records: Vec<LinkRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("delete_link deserialize: {e}")))?;

        Ok(!records.is_empty())
    }

    /// Fetch a single link by ID. Returns None when the link does not exist.
    pub async fn get_link_by_id(&self, id: &str) -> Result<Option<KnowledgeLink>, MemoryError> {
        let clean = strip_table_prefix(id).to_owned();
        let mut res = self
            .db
            .query("SELECT * FROM type::thing('links', $id)")
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_link_by_id failed: {e}")))?;

        let records: Vec<LinkRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_link_by_id deserialize: {e}")))?;

        Ok(records.into_iter().next().map(LinkRecord::into_link))
    }

    /// Get outgoing links from a node.
    pub async fn get_edges(&self, node_id: &str) -> Result<Vec<KnowledgeLink>, MemoryError> {
        let clean = strip_table_prefix(node_id).to_owned();

        let mut res = self
            .db
            .query(
                "SELECT *, out.title AS to_title FROM links
                 WHERE in = type::thing('knowledge_node', $id)",
            )
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_edges failed: {e}")))?;

        let records: Vec<LinkRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_edges deserialize: {e}")))?;

        Ok(records.into_iter().map(LinkRecord::into_link).collect())
    }

    /// Get links that point TO the given node (backlinks).
    pub async fn get_backlinks(&self, node_id: &str) -> Result<Vec<KnowledgeLink>, MemoryError> {
        let clean = strip_table_prefix(node_id).to_owned();

        let mut res = self
            .db
            .query("SELECT *, `in`.title AS from_title FROM links WHERE out = type::thing('knowledge_node', $id)")
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_backlinks failed: {e}")))?;

        let records: Vec<LinkRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_backlinks deserialize: {e}")))?;

        Ok(records.into_iter().map(LinkRecord::into_link).collect())
    }

    // ── Search ───────────────────────────────────────────────────────────────

    /// Full-text search on title + content using BM25, restricted to `scope`.
    pub async fn search_text(
        &self,
        query: &str,
        user_id: &str,
        limit: usize,
        scope: SearchScope<'_>,
    ) -> Result<Vec<KnowledgeSearchHit>, MemoryError> {
        let query = query.to_owned();
        let user_id = user_id.to_owned();
        let scope_clause = scope.clause();
        let sql = format!(
            "SELECT *,
                    search::score(1) + search::score(2) AS _score,
                    search::highlight('<mark>', '</mark>', 2) AS _hl
             OMIT embedding
             FROM knowledge_node
             WHERE (title @1@ $q OR content @2@ $q)
               AND user_id = $uid
               AND status != 'archived'
               {scope_clause}
             ORDER BY _score DESC
             LIMIT $limit"
        );
        let mut q = self.db.query(sql)
            .bind(("q", query))
            .bind(("uid", user_id))
            .bind(("limit", limit));
        q = bind_scope(q, scope);
        let mut res = q
            .await
            .map_err(|e| MemoryError::Storage(format!("search_text failed: {e}")))?;

        #[derive(Deserialize)]
        struct Row {
            id: Thing,
            title: String,
            content: String,
            node_type: String,
            status: String,
            #[serde(default)]
            tags: Vec<String>,
            #[serde(default)]
            aliases: Vec<String>,
            #[serde(default)]
            properties: Value,
            user_id: String,
            #[serde(default)]
            project_id: Option<String>,
            #[serde(default)]
            parent_id: Option<String>,
            #[serde(default)]
            module_ids: Option<Vec<String>>,
            #[serde(default)]
            author_id: Option<String>,
            #[serde(default)]
            created_by: Option<String>,
            #[serde(default)]
            created_by_name: Option<String>,
            #[serde(default)]
            agent_context: Option<String>,
            created_at: SurrealDatetime,
            updated_at: SurrealDatetime,
            #[serde(rename = "_score", default)]
            score: f32,
            #[serde(rename = "_hl")]
            hl: Option<String>,
        }

        let rows: Vec<Row> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("search_text deserialize: {e}")))?;

        Ok(rows
            .into_iter()
            .map(|r| KnowledgeSearchHit {
                node: KnowledgeNode {
                    id: thing_to_string(r.id),
                    title: r.title,
                    content: r.content,
                    node_type: r.node_type,
                    status: r.status,
                    tags: r.tags,
                    aliases: r.aliases,
                    properties: r.properties,
                    user_id: r.user_id,
                    project_id: r.project_id,
                    parent_id: r.parent_id,
                    module_ids: r.module_ids.unwrap_or_default(),
                    author_id: r.author_id,
                    created_by: r.created_by.unwrap_or_else(|| "user".to_string()),
                    created_by_name: r.created_by_name,
                    agent_context: r.agent_context,
                    created_at: r.created_at.0.to_rfc3339(),
                    updated_at: r.updated_at.0.to_rfc3339(),
                },
                score: r.score,
                highlights: r.hl,
            })
            .collect())
    }

    /// Semantic search: approximate k-nearest-neighbours over the HNSW index (cosine
    /// distance). Only nodes with a stored embedding are considered. `query_embedding` must
    /// match the index dimension — `search_hybrid` checks that before calling.
    async fn search_vector(
        &self,
        query_embedding: &[f32],
        user_id: &str,
        limit: usize,
        scope: SearchScope<'_>,
    ) -> Result<Vec<KnowledgeSearchHit>, MemoryError> {
        let user_id = user_id.to_owned();
        let scope_clause = scope.clause();
        // `k` and `ef` must be literals in the KNN operator; both are plain integers.
        let ef = limit.max(HNSW_EF_SEARCH);
        // The KNN operator MUST be the last condition: SurrealDB then applies the preceding
        // filters inside the HNSW search, returning the k nearest *matching* nodes. Placed
        // first, its right operand would swallow the rest of the expression (`$query AND
        // ...`), and even parenthesized it would filter only after picking the global top-k
        // — losing results whenever other users' nodes are closer.
        let sql = format!(
            "SELECT *, vector::distance::knn() AS _distance
             OMIT embedding
             FROM knowledge_node
             WHERE user_id = $uid
               AND status != 'archived'
               {scope_clause}
               AND embedding <|{limit},{ef}|> $query
             ORDER BY _distance ASC"
        );
        let mut q = self.db.query(sql)
            .bind(("query", query_embedding.to_vec()))
            .bind(("uid", user_id));
        q = bind_scope(q, scope);
        let mut res = q
            .await
            .map_err(|e| MemoryError::Storage(format!("search_vector failed: {e}")))?;

        #[derive(Deserialize)]
        struct Row {
            id: Thing,
            title: String,
            content: String,
            node_type: String,
            status: String,
            #[serde(default)]
            tags: Vec<String>,
            #[serde(default)]
            aliases: Vec<String>,
            #[serde(default)]
            properties: Value,
            user_id: String,
            #[serde(default)]
            project_id: Option<String>,
            #[serde(default)]
            parent_id: Option<String>,
            #[serde(default)]
            module_ids: Option<Vec<String>>,
            #[serde(default)]
            author_id: Option<String>,
            #[serde(default)]
            created_by: Option<String>,
            #[serde(default)]
            created_by_name: Option<String>,
            #[serde(default)]
            agent_context: Option<String>,
            created_at: SurrealDatetime,
            updated_at: SurrealDatetime,
            #[serde(rename = "_distance", default)]
            distance: f32,
        }

        let rows: Vec<Row> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("search_vector deserialize: {e}")))?;

        Ok(rows
            .into_iter()
            .map(|r| KnowledgeSearchHit {
                node: KnowledgeNode {
                    id: thing_to_string(r.id),
                    title: r.title,
                    content: r.content,
                    node_type: r.node_type,
                    status: r.status,
                    tags: r.tags,
                    aliases: r.aliases,
                    properties: r.properties,
                    user_id: r.user_id,
                    project_id: r.project_id,
                    parent_id: r.parent_id,
                    module_ids: r.module_ids.unwrap_or_default(),
                    author_id: r.author_id,
                    created_by: r.created_by.unwrap_or_else(|| "user".to_string()),
                    created_by_name: r.created_by_name,
                    agent_context: r.agent_context,
                    created_at: r.created_at.0.to_rfc3339(),
                    updated_at: r.updated_at.0.to_rfc3339(),
                },
                // Cosine distance -> similarity, so a higher score is a better match.
                score: 1.0 - r.distance,
                highlights: None,
            })
            .collect())
    }

    /// Hybrid search: full-text (BM25) + semantic (HNSW k-NN), fused by Reciprocal Rank
    /// Fusion (k=60). Falls back to full-text alone when `provider` is `None`, no vector
    /// index is active, or any part of the vector leg fails (embedding call, dimension
    /// mismatch, query error) — semantic search being unavailable never fails a search.
    pub async fn search_hybrid(
        &self,
        query: &str,
        user_id: &str,
        limit: usize,
        scope: SearchScope<'_>,
        provider: Option<Arc<dyn EmbeddingProvider>>,
    ) -> Result<Vec<KnowledgeSearchHit>, MemoryError> {
        const RRF_K: f32 = 60.0;
        const CANDIDATE_OVERSAMPLE_FACTOR: usize = 3;
        const MAX_CANDIDATE_LIMIT: usize = 200;

        // Defensive: callers today already clamp `limit` to <=50, but this method is
        // `pub` — clamp here too so `candidate_limit`'s `.clamp(limit, MAX_CANDIDATE_LIMIT)`
        // below can never panic on a min > max (which `limit > MAX_CANDIDATE_LIMIT` would
        // otherwise trigger).
        let limit = limit.clamp(1, MAX_CANDIDATE_LIMIT);
        let candidate_limit = limit
            .saturating_mul(CANDIDATE_OVERSAMPLE_FACTOR)
            .clamp(limit, MAX_CANDIDATE_LIMIT);

        let text_future = self.search_text(query, user_id, candidate_limit, scope);
        let vector_future = async {
            let provider = provider?;
            let index_dim = (*self.vector_dim.read().await)?;
            let embedding = provider
                .embed(query)
                .await
                .map_err(|e| {
                    tracing::warn!(error = %e, "query embedding failed, using full-text search only");
                })
                .ok()?;
            if embedding.len() != index_dim {
                tracing::warn!(
                    expected = index_dim,
                    got = embedding.len(),
                    "query embedding dimension does not match the vector index, using full-text search only"
                );
                return None;
            }
            self.search_vector(&embedding, user_id, candidate_limit, scope)
                .await
                .map_err(|e| {
                    tracing::warn!(error = %e, "vector search failed, using full-text search only");
                })
                .ok()
        };

        let (text_hits, vector_hits) = tokio::join!(text_future, vector_future);
        let text_hits = text_hits?;

        let Some(vector_hits) = vector_hits else {
            return Ok(text_hits.into_iter().take(limit).collect());
        };

        let mut fused: HashMap<String, (f32, KnowledgeNode)> = HashMap::new();
        for (rank, hit) in text_hits.into_iter().enumerate() {
            let node = hit.node;
            let entry = fused
                .entry(node.id.clone())
                .or_insert_with(|| (0.0, node));
            // rank <= MAX_CANDIDATE_LIMIT (200), well within f32's exact integer range.
            #[allow(clippy::cast_precision_loss)]
            let rank_f32 = rank as f32;
            entry.0 += 1.0 / (RRF_K + rank_f32 + 1.0);
        }
        for (rank, hit) in vector_hits.into_iter().enumerate() {
            let node = hit.node;
            let entry = fused
                .entry(node.id.clone())
                .or_insert_with(|| (0.0, node));
            // rank <= MAX_CANDIDATE_LIMIT (200), well within f32's exact integer range.
            #[allow(clippy::cast_precision_loss)]
            let rank_f32 = rank as f32;
            entry.0 += 1.0 / (RRF_K + rank_f32 + 1.0);
        }

        let mut ranked: Vec<(f32, KnowledgeNode)> = fused.into_values().collect();
        ranked.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

        Ok(ranked
            .into_iter()
            .take(limit)
            .map(|(score, node)| KnowledgeSearchHit { node, score, highlights: None })
            .collect())
    }

    /// Activates the vector index for `dim` when the stored vectors are already known to be
    /// valid for it (same provider fingerprint and dimension as when they were written, e.g.
    /// on boot). Reuses an existing index of that dimension instead of rebuilding it, so a
    /// restart never re-indexes every vector.
    pub async fn prepare_vector_index(&self, dim: usize) -> Result<(), MemoryError> {
        let mut index_dim = self.vector_dim.write().await;
        if *index_dim == Some(dim) {
            return Ok(());
        }
        if knowledge_vector_index_dim(&self.db).await? != Some(dim) {
            rebuild_knowledge_vector_index(&self.db, dim).await?;
        }
        *index_dim = Some(dim);
        Ok(())
    }

    /// Clears every stored vector and (re)builds the index for `dim` — used when the active
    /// embedding model changes, since vectors from two different models are not comparable
    /// even at equal length. Runs under the index write lock, so no write can interleave a
    /// vector from the previous model. Full-text search is unaffected; cleared nodes regain
    /// semantic search once saved again. Returns the number of vectors cleared.
    pub async fn reset_vector_index(&self, dim: usize) -> Result<usize, MemoryError> {
        #[derive(Deserialize)]
        struct Count {
            count: usize,
        }

        let mut index_dim = self.vector_dim.write().await;
        // Mark the index inactive first: if anything below fails, writes and searches must
        // not keep assuming the old dimension.
        *index_dim = None;

        let mut res = self
            .db
            .query(
                "SELECT count() FROM knowledge_node WHERE embedding != NONE GROUP ALL;
                 UPDATE knowledge_node SET embedding = NONE WHERE embedding != NONE RETURN NONE;",
            )
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| MemoryError::Storage(format!("reset_vector_index clear failed: {e}")))?;
        let counts: Vec<Count> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("reset_vector_index count deserialize: {e}")))?;

        rebuild_knowledge_vector_index(&self.db, dim).await?;
        *index_dim = Some(dim);
        Ok(counts.first().map_or(0, |c| c.count))
    }

    // ── List & Graph ─────────────────────────────────────────────────────────

    /// List nodes with optional filters.
    ///
    /// Status semantics:
    ///   None    → exclude archived (default view)
    ///   "all"   → no status filter (returns every status including archived)
    ///   other   → return only nodes with that exact status (e.g. "archived")
    pub async fn list_nodes(&self, filter: NodeFilter) -> Result<Vec<KnowledgeNode>, MemoryError> {
        let limit = filter.limit.unwrap_or(100).min(500);
        let offset = filter.offset.unwrap_or(0);

        // SurrealDB 2.x .bind() cannot serialize Option::None, so we build WHERE
        // clauses dynamically for None-filtered fields. Fields that come from
        // user input (tag, title_contains) are bound as parameters to prevent
        // SurrealQL injection. Server-controlled fields (user_id, node_type, status)
        // use the safe '' escaping as a defence-in-depth measure.
        let mut clauses: Vec<String> = Vec::new();
        let mut bind_tag: Option<String>      = None;
        let mut bind_title: Option<String>    = None;
        let mut bind_project: Option<String>  = None;
        let mut bind_module: Option<String>   = None;
        let mut bind_author: Option<String>   = None;

        if let Some(ref uid) = filter.user_id {
            clauses.push(format!("user_id = '{}'", uid.replace('\'', "''")));
        }
        if let Some(ref t) = filter.node_type {
            clauses.push(format!("node_type = '{}'", t.replace('\'', "''")));
        }
        match filter.status.as_deref() {
            None        => clauses.push("status != 'archived'".to_string()),
            Some("all") => {}
            Some(s)     => clauses.push(format!("status = '{}'", s.replace('\'', "''"))),
        }
        if filter.tag.is_some() {
            clauses.push("tags CONTAINS $tag".to_string());
            bind_tag = filter.tag.clone();
        }
        if filter.title_contains.is_some() {
            clauses.push(
                "string::contains(string::lowercase(title), string::lowercase($title_q))"
                    .to_string(),
            );
            bind_title = filter.title_contains.clone();
        }
        if filter.project_id.is_some() {
            clauses.push("project_id = $project_id".to_string());
            bind_project = filter.project_id.clone();
        }
        if filter.module_id.is_some() {
            clauses.push("module_ids CONTAINS $module_id".to_string());
            bind_module = filter.module_id.clone();
        }
        if filter.author_id.is_some() {
            clauses.push("author_id = $author_id".to_string());
            bind_author = filter.author_id.clone();
        }

        let where_clause = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };

        let sql = format!(
            "SELECT * OMIT embedding FROM knowledge_node {} ORDER BY updated_at DESC LIMIT {} START {}",
            where_clause, limit, offset
        );

        let mut q = self.db.query(sql);
        if let Some(v) = bind_tag     { q = q.bind(("tag",        v)); }
        if let Some(v) = bind_title   { q = q.bind(("title_q",    v)); }
        if let Some(v) = bind_project { q = q.bind(("project_id", v)); }
        if let Some(v) = bind_module  { q = q.bind(("module_id",  v)); }
        if let Some(v) = bind_author  { q = q.bind(("author_id",  v)); }

        let mut res = q
            .await
            .map_err(|e| MemoryError::Storage(format!("list_nodes failed: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("list_nodes deserialize: {e}")))?;

        Ok(records.into_iter().map(NodeRecord::into_node).collect())
    }

    /// Return the full graph (all active nodes + all links) for canvas rendering.
    pub async fn get_full_graph(&self, user_id: &str) -> Result<GraphData, MemoryError> {
        let uid = user_id.to_owned();
        let nodes = self.list_nodes(NodeFilter {
            user_id: Some(uid.clone()),
            status: Some("active".into()),
            ..Default::default()
        }).await?;
        let node_ids: Vec<&str> = nodes.iter().map(|n| n.id.as_str()).collect();

        // Real semantic links stored in the links table.
        let mut edges = self.get_links_between(&node_ids).await?;

        // Virtual structural edges derived from parent_id.
        // These represent the tree hierarchy without polluting the links table.
        // Skip any virtual edge that duplicates a real link of the same type to avoid double rendering.
        let real_edge_keys: std::collections::HashSet<(String, String, String)> = edges
            .iter()
            .map(|e| (e.from_id.clone(), e.to_id.clone(), e.relation_type.clone()))
            .collect();

        for node in &nodes {
            if let Some(ref pid) = node.parent_id {
                let key = (pid.clone(), node.id.clone(), "child".to_string());
                if !real_edge_keys.contains(&key) {
                    edges.push(KnowledgeLink {
                        id: format!("virtual:parent:{}:{}", pid, node.id),
                        from_id: pid.clone(),
                        to_id: node.id.clone(),
                        relation_type: "child".to_string(),
                        created_at: node.created_at.clone(),
                        metadata: serde_json::Value::Object(Default::default()),
                        from_title: None,
                        to_title: None,
                    });
                }
            }
        }

        Ok(GraphData { nodes, edges })
    }

    /// Return the full project graph: seed nodes (tagged project_id) + ALL transitive descendants.
    /// BFS from all seeds simultaneously, no depth cap, limited to 500 total nodes.
    pub async fn get_project_full_graph(
        &self,
        user_id: &str,
        project_id: &str,
    ) -> Result<GraphData, MemoryError> {
        use std::collections::HashSet;

        // Step 1: gather seed nodes directly tagged with this project
        let seeds = self.list_nodes(NodeFilter {
            user_id: Some(user_id.to_owned()),
            project_id: Some(project_id.to_owned()),
            status: Some("active".into()),
            ..Default::default()
        }).await?;

        if seeds.is_empty() {
            return Ok(GraphData { nodes: vec![], edges: vec![] });
        }

        // Build initial frontier from seed IDs
        let mut all_ids: HashSet<String> = HashSet::new();
        let mut frontier: Vec<String> = Vec::new();
        for n in &seeds {
            let full = format!("knowledge_node:{}", strip_table_prefix(&n.id));
            if all_ids.insert(full.clone()) {
                frontier.push(full);
            }
        }

        // Step 2: BFS — expand until no new nodes or limit reached
        const MAX_NODES: usize = 500;
        while !frontier.is_empty() && all_ids.len() < MAX_NODES {
            let pairs = self.bfs_hop(&frontier, 1000).await?;
            let mut new_frontier: Vec<String> = Vec::new();
            for (from, to) in pairs {
                for id in [from, to] {
                    if all_ids.len() < MAX_NODES && all_ids.insert(id.clone()) {
                        new_frontier.push(id);
                    }
                }
            }
            frontier = new_frontier;
        }

        // Step 3: fetch all discovered nodes
        let id_list = all_ids
            .iter()
            .map(|id| {
                let c = strip_table_prefix(id);
                format!("type::thing('knowledge_node', '{c}')")
            })
            .collect::<Vec<_>>()
            .join(", ");

        let sql = format!(
            "SELECT * OMIT embedding FROM knowledge_node WHERE id IN [{id_list}] AND status != 'archived' LIMIT {MAX_NODES}"
        );

        let mut res = self
            .db
            .query(sql)
            .await
            .map_err(|e| MemoryError::Storage(format!("get_project_full_graph nodes: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_project_full_graph deser nodes: {e}")))?;

        let nodes: Vec<KnowledgeNode> = records.into_iter().map(NodeRecord::into_node).collect();
        let node_ids: Vec<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
        let edges = self.get_links_between(&node_ids).await?;
        Ok(GraphData { nodes, edges })
    }

    /// Return the local graph centered on a node up to `depth` hops.
    /// Uses BFS via plain link queries to avoid SurrealDB graph-traversal depth syntax.
    pub async fn get_local_graph(
        &self,
        node_id: &str,
        depth: u8,
    ) -> Result<GraphData, MemoryError> {
        use std::collections::HashSet;

        let depth = depth.min(3) as usize;
        let clean = strip_table_prefix(node_id).to_owned();
        let center = format!("knowledge_node:{}", clean);

        let mut all_ids: HashSet<String> = HashSet::new();
        all_ids.insert(center.clone());
        let mut frontier: Vec<String> = vec![center];

        // BFS: expand by one hop per iteration
        for _ in 0..depth {
            if frontier.is_empty() {
                break;
            }
            let pairs = self.bfs_hop(&frontier, 500).await?;
            let mut new_frontier: Vec<String> = Vec::new();
            for (from, to) in pairs {
                for id in [from, to] {
                    if all_ids.insert(id.clone()) {
                        new_frontier.push(id);
                    }
                }
            }
            frontier = new_frontier;
        }

        // Fetch all discovered nodes (excluding archived)
        let id_list = all_ids
            .iter()
            .map(|id| {
                let c = strip_table_prefix(id);
                format!("type::thing('knowledge_node', '{c}')")
            })
            .collect::<Vec<_>>()
            .join(", ");

        let sql = format!(
            "SELECT * OMIT embedding FROM knowledge_node WHERE id IN [{id_list}] AND status != 'archived' LIMIT 200"
        );

        let mut res = self
            .db
            .query(sql)
            .await
            .map_err(|e| MemoryError::Storage(format!("get_local_graph nodes failed: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_local_graph deserialize: {e}")))?;

        let nodes: Vec<KnowledgeNode> = records.into_iter().map(NodeRecord::into_node).collect();
        let node_ids: Vec<&str> = nodes.iter().map(|n| n.id.as_str()).collect();

        let mut edges = self.get_links_between(&node_ids).await?;

        // Add virtual structural edges from parent_id.
        for node in &nodes {
            if let Some(ref pid) = node.parent_id {
                edges.push(KnowledgeLink {
                    id: format!("virtual:parent:{}:{}", pid, node.id),
                    from_id: pid.clone(),
                    to_id: node.id.clone(),
                    relation_type: "child".to_string(),
                    created_at: node.created_at.clone(),
                    metadata: serde_json::Value::Object(Default::default()),
                    from_title: None,
                    to_title: None,
                });
            }
        }

        Ok(GraphData { nodes, edges })
    }

    /// BFS hop helper: given a frontier of node ID strings (format `knowledge_node:<id>`),
    /// returns all `(from, to)` pairs found in the links table for those nodes.
    async fn bfs_hop(&self, frontier: &[String], limit: usize) -> Result<Vec<(String, String)>, MemoryError> {
        if frontier.is_empty() {
            return Ok(vec![]);
        }

        #[derive(serde::Deserialize)]
        struct EdgeEnds {
            #[serde(rename = "in")]
            from: Thing,
            #[serde(rename = "out")]
            to: Thing,
        }

        let id_list = frontier
            .iter()
            .map(|id| {
                let c = strip_table_prefix(id);
                format!("type::thing('knowledge_node', '{c}')")
            })
            .collect::<Vec<_>>()
            .join(", ");

        let sql = format!(
            "SELECT in, out FROM links WHERE in IN [{ids}] OR out IN [{ids}] LIMIT {limit}",
            ids = id_list
        );

        let mut res = self.db.query(sql).await
            .map_err(|e| MemoryError::Storage(format!("bfs_hop: {e}")))?;

        let rows: Vec<EdgeEnds> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("bfs_hop deser: {e}")))?;

        Ok(rows.into_iter().map(|r| (thing_to_string(r.from), thing_to_string(r.to))).collect())
    }

    /// Graph stats for the desktop.
    pub async fn get_stats(&self, user_id: &str) -> Result<GraphStats, MemoryError> {
        #[derive(Deserialize)]
        struct CountRow {
            node_type: String,
            count: usize,
        }

        let user_id = user_id.to_owned();
        let mut res = self
            .db
            .query(
                "SELECT node_type, count() AS count
                 FROM knowledge_node
                 WHERE user_id = $uid AND status != 'archived'
                 GROUP BY node_type",
            )
            .bind(("uid", user_id))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_stats failed: {e}")))?;

        let type_counts: Vec<CountRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_stats deserialize: {e}")))?;

        let total_nodes: usize = type_counts.iter().map(|r| r.count).sum();
        let by_type: HashMap<String, usize> = type_counts
            .into_iter()
            .map(|r| (r.node_type, r.count))
            .collect();

        let total_edges = self.count_links().await?;

        Ok(GraphStats {
            total_nodes,
            total_edges,
            by_type,
        })
    }

    // ── Daily notes ──────────────────────────────────────────────────────────

    /// Get or create the daily note for a given date (YYYY-MM-DD). Idempotent.
    pub async fn get_or_create_daily_note(
        &self,
        user_id: &str,
        date: &str,
    ) -> Result<KnowledgeNode, MemoryError> {
        let title = format!("Daily — {date}");

        if let Some(existing) = self.get_node_by_title(&title, user_id).await? {
            return Ok(existing);
        }

        self.create_node(NewKnowledgeNode {
            title,
            content: format!("# Daily Note — {date}\n\n"),
            node_type: NodeType::Daily,
            tags: vec!["daily".into()],
            aliases: vec![date.into()],
            properties: serde_json::json!({ "date": date }),
            embedding: None,
            user_id: user_id.into(),
            project_id: None,
            parent_id: None,
            module_ids: Vec::new(),
            author_id: None,
            created_by: None,
            created_by_name: None,
            agent_context: None,
        })
        .await
    }

    // ── Private helpers ──────────────────────────────────────────────────────

    async fn get_links_between(&self, ids: &[&str]) -> Result<Vec<KnowledgeLink>, MemoryError> {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let id_list = ids
            .iter()
            .map(|id| {
                let clean = strip_table_prefix(id);
                format!("type::thing('knowledge_node', '{clean}')")
            })
            .collect::<Vec<_>>()
            .join(", ");

        let sql = format!("SELECT * FROM links WHERE in IN [{id_list}] AND out IN [{id_list}]");

        let mut res = self
            .db
            .query(sql)
            .await
            .map_err(|e| MemoryError::Storage(format!("get_links_between failed: {e}")))?;

        let records: Vec<LinkRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_links_between deserialize: {e}")))?;

        Ok(records.into_iter().map(LinkRecord::into_link).collect())
    }

    // ── Tree + Inbox ─────────────────────────────────────────────────────────

    /// Return a hierarchical tree rooted at `root_id`, up to `max_depth` levels
    /// (capped at 6). Uses the `parent_id` field on each node — no link traversal.
    pub async fn get_tree(&self, root_id: &str, max_depth: u8) -> Result<TreeNode, MemoryError> {
        use std::collections::HashMap;

        let depth = max_depth.min(6);

        // Fetch root node first.
        let root = self
            .get_node(root_id)
            .await?
            .ok_or_else(|| MemoryError::Storage(format!("root node '{root_id}' not found")))?;

        // Fetch all nodes for this user that have a non-null parent_id so we can
        // build the full children map in a single query.
        let uid = root.user_id.clone();
        let mut res = self
            .db
            .query("SELECT id, title, node_type, parent_id FROM knowledge_node WHERE user_id = $uid AND parent_id != NONE AND status != 'archived'")
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_tree query failed: {e}")))?;

        #[derive(Debug, Deserialize)]
        struct ChildRow {
            id: Thing,
            title: String,
            node_type: String,
            #[serde(default)]
            parent_id: Option<String>,
        }

        let rows: Vec<ChildRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_tree deserialize: {e}")))?;

        // parent_id → Vec<(child_id, child_title, child_node_type)>
        let mut children_map: HashMap<String, Vec<(String, String, String)>> = HashMap::new();
        for row in rows {
            if let Some(pid) = row.parent_id {
                children_map
                    .entry(pid)
                    .or_default()
                    .push((thing_to_string(row.id), row.title, row.node_type));
            }
        }

        fn build(
            id: &str,
            title: &str,
            node_type: &str,
            children_map: &HashMap<String, Vec<(String, String, String)>>,
            depth: u8,
        ) -> TreeNode {
            let child_entries = children_map.get(id).map(|v| v.as_slice()).unwrap_or(&[]);
            let children_count = child_entries.len();
            let children = if depth > 0 {
                child_entries
                    .iter()
                    .map(|(cid, ctitle, ctype)| {
                        build(cid, ctitle, ctype, children_map, depth - 1)
                    })
                    .collect()
            } else {
                vec![]
            };
            TreeNode {
                id: id.to_owned(),
                title: title.to_owned(),
                node_type: node_type.to_owned(),
                children_count,
                children,
            }
        }

        Ok(build(
            &root.id,
            &root.title,
            &root.node_type,
            &children_map,
            depth,
        ))
    }

    /// Find the inbox node for a user (tagged `__inbox__`).
    pub async fn get_inbox_node(&self, user_id: &str) -> Result<Option<KnowledgeNode>, MemoryError> {
        let uid = user_id.to_owned();
        let mut res = self
            .db
            .query("SELECT * OMIT embedding FROM knowledge_node WHERE user_id = $uid AND tags CONTAINS '__inbox__' AND status != 'archived' LIMIT 1")
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("get_inbox_node failed: {e}")))?;

        let records: Vec<NodeRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("get_inbox_node deserialize: {e}")))?;

        Ok(records.into_iter().next().map(NodeRecord::into_node))
    }

    async fn count_links(&self) -> Result<usize, MemoryError> {
        #[derive(Deserialize)]
        struct Row {
            count: usize,
        }
        let mut res = self
            .db
            .query("SELECT count() AS count FROM links GROUP ALL")
            .await
            .map_err(|e| MemoryError::Storage(format!("count_links failed: {e}")))?;

        let rows: Vec<Row> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("count_links deserialize: {e}")))?;

        Ok(rows.first().map(|r| r.count).unwrap_or(0))
    }
}

// ---------------------------------------------------------------------------
// GraphStats
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphStats {
    pub total_nodes: usize,
    pub total_edges: usize,
    pub by_type: HashMap<String, usize>,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// HNSW search breadth (`ef`) for k-NN queries — higher trades latency for recall.
const HNSW_EF_SEARCH: usize = 100;

/// Keeps `embedding` only if it fits the active vector index; otherwise drops it with a
/// warning. A vector that can't be indexed must never fail the save of the note itself.
fn usable_embedding(index_dim: Option<usize>, embedding: Option<Vec<f32>>) -> Option<Vec<f32>> {
    let embedding = embedding?;
    match index_dim {
        Some(dim) if dim == embedding.len() => Some(embedding),
        Some(dim) => {
            tracing::warn!(
                expected = dim,
                got = embedding.len(),
                "dropping embedding whose dimension does not match the vector index"
            );
            None
        }
        None => {
            tracing::warn!("dropping embedding: no vector index is active");
            None
        }
    }
}

fn strip_table_prefix(id: &str) -> &str {
    // "knowledge_node:abc" → "abc", "links:abc" → "abc", "abc" → "abc"
    id.find(':').map(|i| &id[i + 1..]).unwrap_or(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use crate::test_utils::MockEmbeddingProvider;
    use tempfile::TempDir;

    fn test_node(title: &str, content: &str, embedding: Option<Vec<f32>>) -> NewKnowledgeNode {
        NewKnowledgeNode {
            title: title.to_string(),
            content: content.to_string(),
            node_type: NodeType::Atomic,
            tags: vec![],
            aliases: vec![],
            properties: Value::Object(Default::default()),
            embedding,
            user_id: "test-user".to_string(),
            project_id: None,
            parent_id: None,
            module_ids: Vec::new(),
            author_id: None,
            created_by: None,
            created_by_name: None,
            agent_context: None,
        }
    }

    async fn make_store(dir: &TempDir) -> KnowledgeStore {
        let db = open_surreal_connection(dir.path()).await.unwrap();
        KnowledgeStore::new(db)
    }

    #[tokio::test]
    async fn search_hybrid_falls_back_to_text_when_no_provider() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        store
            .create_node(test_node("uniquekeywordalpha", "body", None))
            .await
            .unwrap();

        let hits = store
            .search_hybrid("uniquekeywordalpha", "test-user", 10, SearchScope::default(), None)
            .await
            .unwrap();

        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].node.title, "uniquekeywordalpha");
    }

    #[tokio::test]
    async fn search_hybrid_ranks_node_found_by_both_legs_above_text_only_match() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();
        let provider: Arc<dyn EmbeddingProvider> = Arc::new(MockEmbeddingProvider::new(TEST_DIM));

        // Node A matches both the BM25 leg (identical content) and the vector leg
        // (its stored embedding is the exact embedding of the query text, so cosine
        // similarity against the query is the maximum possible, 1.0).
        let query_embedding = provider.embed("uniquekeywordalpha").await.unwrap();
        let node_a = store
            .create_node(test_node(
                "uniquekeywordalpha",
                "uniquekeywordalpha",
                Some(query_embedding),
            ))
            .await
            .unwrap();

        // Node B has identical text (ties in BM25) but no embedding at all, so it is
        // excluded from the vector leg entirely.
        let node_b = store
            .create_node(test_node("uniquekeywordalpha", "uniquekeywordalpha", None))
            .await
            .unwrap();

        let hits = store
            .search_hybrid("uniquekeywordalpha", "test-user", 10, SearchScope::default(), Some(provider))
            .await
            .unwrap();

        assert_eq!(hits.len(), 2);
        assert_eq!(
            hits[0].node.id, node_a.id,
            "node found by both text and vector legs should outrank a text-only match"
        );
        assert_eq!(hits[1].node.id, node_b.id);
    }

    struct FailingEmbeddingProvider;

    #[async_trait::async_trait]
    impl EmbeddingProvider for FailingEmbeddingProvider {
        async fn embed(&self, _text: &str) -> Result<Vec<f32>, MemoryError> {
            Err(MemoryError::Embedding("simulated provider outage".into()))
        }
        fn dimension(&self) -> usize {
            3
        }
        fn fingerprint(&self) -> String {
            "failing:mock".to_string()
        }
    }

    #[tokio::test]
    async fn search_hybrid_degrades_to_text_when_query_embedding_fails() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        let provider: Arc<dyn EmbeddingProvider> = Arc::new(FailingEmbeddingProvider);

        store
            .create_node(test_node("uniquekeywordalpha", "body", None))
            .await
            .unwrap();

        let hits = store
            .search_hybrid("uniquekeywordalpha", "test-user", 10, SearchScope::default(), Some(provider))
            .await
            .unwrap();

        assert_eq!(hits.len(), 1, "a failing embedding provider must not break search");
    }

    #[tokio::test]
    async fn search_hybrid_does_not_panic_when_limit_exceeds_candidate_cap() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        store
            .create_node(test_node("uniquekeywordalpha", "body", None))
            .await
            .unwrap();

        // Regression test: `limit` used to be passed straight into
        // `candidate_limit.clamp(limit, 200)`, which panics when `limit > 200`
        // (min > max). `search_hybrid` is `pub` and must not trust its callers to have
        // already bounded `limit`.
        let hits = store
            .search_hybrid("uniquekeywordalpha", "test-user", 1000, SearchScope::default(), None)
            .await
            .unwrap();

        assert_eq!(hits.len(), 1);
    }

    const TEST_DIM: usize = 32; // HNSW_MIN_DIM requires >= 32.

    #[tokio::test]
    async fn create_node_drops_embedding_with_mismatched_dimension_instead_of_failing() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();

        let node = store
            .create_node(test_node("wrongdim", "body", Some(vec![0.1_f32; TEST_DIM + 8])))
            .await
            .expect("a bad vector must never block saving the note");

        assert_eq!(fetch_embedding_dim(&store, &node.id).await, None);
    }

    #[tokio::test]
    async fn create_node_drops_embedding_when_no_vector_index_is_active() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        let node = store
            .create_node(test_node("noindex", "body", Some(vec![0.1_f32; TEST_DIM])))
            .await
            .unwrap();

        assert_eq!(fetch_embedding_dim(&store, &node.id).await, None);
    }

    #[tokio::test]
    async fn update_node_can_clear_a_stale_embedding() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();
        let node = store
            .create_node(test_node("stale", "old text", Some(vec![0.1_f32; TEST_DIM])))
            .await
            .unwrap();
        assert_eq!(fetch_embedding_dim(&store, &node.id).await, Some(TEST_DIM));

        store
            .update_node(
                &node.id,
                NodePatch {
                    content: Some("new text".to_string()),
                    embedding: Some(None),
                    ..Default::default()
                },
            )
            .await
            .unwrap();

        assert_eq!(fetch_embedding_dim(&store, &node.id).await, None);
    }

    #[tokio::test]
    async fn update_node_without_embedding_field_keeps_the_stored_vector() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();
        let node = store
            .create_node(test_node("keep", "text", Some(vec![0.1_f32; TEST_DIM])))
            .await
            .unwrap();

        store
            .update_node(
                &node.id,
                NodePatch { tags: Some(vec!["x".to_string()]), ..Default::default() },
            )
            .await
            .unwrap();

        assert_eq!(fetch_embedding_dim(&store, &node.id).await, Some(TEST_DIM));
    }

    #[tokio::test]
    async fn vector_search_never_returns_other_users_nodes() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();
        let provider: Arc<dyn EmbeddingProvider> = Arc::new(MockEmbeddingProvider::new(TEST_DIM));
        let query_embedding = provider.embed("zzqueryterm").await.unwrap();

        // Another user's node is the exact nearest neighbour of the query.
        let mut foreign = test_node("foreign", "foreign", Some(query_embedding.clone()));
        foreign.user_id = "someone-else".to_string();
        store.create_node(foreign).await.unwrap();
        let own = store
            .create_node(test_node("own", "own", Some(vec![0.3_f32; TEST_DIM])))
            .await
            .unwrap();

        let hits = store
            .search_vector(&query_embedding, "test-user", 10, SearchScope::default())
            .await
            .unwrap();

        assert_eq!(hits.len(), 1, "only the caller's nodes may be returned: {:?}",
            hits.iter().map(|h| &h.node.title).collect::<Vec<_>>());
        assert_eq!(hits[0].node.id, own.id);
    }

    #[tokio::test]
    async fn search_hybrid_uses_text_only_when_query_dimension_mismatches_index() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();
        store
            .create_node(test_node("uniquekeywordalpha", "body", Some(vec![0.1_f32; TEST_DIM])))
            .await
            .unwrap();
        // Provider now produces vectors of a different size than the index.
        let provider: Arc<dyn EmbeddingProvider> =
            Arc::new(MockEmbeddingProvider::new(TEST_DIM + 8));

        let hits = store
            .search_hybrid("uniquekeywordalpha", "test-user", 10, SearchScope::default(), Some(provider))
            .await
            .expect("a dimension mismatch must degrade to full-text, not fail");

        assert_eq!(hits.len(), 1);
    }

    #[tokio::test]
    async fn prepare_vector_index_reuses_an_existing_index_across_restarts() {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();

        let first_run = KnowledgeStore::new(db.clone());
        first_run.prepare_vector_index(TEST_DIM).await.unwrap();
        let node = first_run
            .create_node(test_node("persisted", "body", Some(vec![0.1_f32; TEST_DIM])))
            .await
            .unwrap();
        assert_eq!(knowledge_vector_index_dim(&db).await.unwrap(), Some(TEST_DIM));

        // A fresh store (as after a restart) must adopt the index, not wipe vectors.
        let second_run = KnowledgeStore::new(db.clone());
        second_run.prepare_vector_index(TEST_DIM).await.unwrap();

        assert_eq!(fetch_embedding_dim(&second_run, &node.id).await, Some(TEST_DIM));
        let hits = second_run
            .search_vector(&[0.1_f32; TEST_DIM], "test-user", 5, SearchScope::default())
            .await
            .unwrap();
        assert_eq!(hits.len(), 1);
    }

    #[tokio::test]
    async fn reset_vector_index_clears_every_vector_and_switches_dimension() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store.prepare_vector_index(TEST_DIM).await.unwrap();

        let a = store
            .create_node(test_node("a", "a", Some(vec![0.1_f32; TEST_DIM])))
            .await
            .unwrap();
        let b = store
            .create_node(test_node("b", "b", Some(vec![0.2_f32; TEST_DIM])))
            .await
            .unwrap();

        let new_dim = TEST_DIM * 2;
        let cleared = store.reset_vector_index(new_dim).await.unwrap();
        assert_eq!(cleared, 2);
        assert_eq!(fetch_embedding_dim(&store, &a.id).await, None);
        assert_eq!(fetch_embedding_dim(&store, &b.id).await, None);
        assert_eq!(knowledge_vector_index_dim(&store.db).await.unwrap(), Some(new_dim));

        // Writes at the new dimension are accepted again.
        let c = store
            .create_node(test_node("c", "c", Some(vec![0.1_f32; new_dim])))
            .await
            .unwrap();
        assert_eq!(fetch_embedding_dim(&store, &c.id).await, Some(new_dim));
    }

    async fn fetch_embedding_dim(store: &KnowledgeStore, id: &str) -> Option<usize> {
        #[derive(Deserialize)]
        struct Row {
            embedding: Option<Vec<f32>>,
        }
        let mut res = store
            .db
            .query("SELECT embedding FROM type::thing('knowledge_node', $id)")
            .bind(("id", strip_table_prefix(id).to_string()))
            .await
            .unwrap();
        let rows: Vec<Row> = res.take(0).unwrap();
        rows.into_iter().next().and_then(|r| r.embedding).map(|e| e.len())
    }

    #[test]
    fn node_type_decision_round_trips() {
        assert_eq!(NodeType::Decision.as_str(), "decision");
        assert_eq!(NodeType::try_from("decision"), Ok(NodeType::Decision));
    }

    #[test]
    fn relation_type_supersedes_round_trips() {
        assert_eq!(RelationType::Supersedes.as_str(), "supersedes");
        assert_eq!(RelationType::try_from("supersedes"), Ok(RelationType::Supersedes));
    }

    #[test]
    fn invalid_node_type_lists_decision_as_valid() {
        let err = NodeType::try_from("not-a-type").unwrap_err();
        assert!(err.contains("decision"), "error should list 'decision' as a valid node_type: {err}");
    }

    #[test]
    fn invalid_relation_type_lists_supersedes_as_valid() {
        let err = RelationType::try_from("not-a-relation").unwrap_err();
        assert!(err.contains("supersedes"), "error should list 'supersedes' as a valid relation_type: {err}");
    }
}
