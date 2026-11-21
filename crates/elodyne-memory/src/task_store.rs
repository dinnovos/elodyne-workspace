// TaskStore — kanban tasks as individual knowledge_node records.
//
// Each task is a knowledge_node with node_type='task'. Task-specific fields
// (task_status, priority, due_date, position) live in the FLEXIBLE `properties`
// object so no schema change is needed. The `content` field holds the
// description, and `tags` (already an array<string>) enables tag-based filtering.
//
// REST API: /api/v1/tasks
// MCP tools: kanban_*

use std::fmt::Write as FmtWrite;

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Graph helpers
// ---------------------------------------------------------------------------

/// Strip `table:` prefix from a `SurrealDB` id string, e.g. `knowledge_node:abc` → `abc`.
fn strip_prefix(id: &str) -> &str {
    id.split_once(':').map_or(id, |(_, tail)| tail)
}

// ---------------------------------------------------------------------------
// Limits & constants
// ---------------------------------------------------------------------------

pub const MAX_TASK_TITLE_LEN:  usize = 500;
pub const MAX_DESCRIPTION_LEN: usize = 10_000;
pub const MAX_TAGS:            usize = 20;
pub const MAX_TAG_LEN:         usize = 100;

const VALID_STATUSES:  &[&str] = &["todo", "doing", "done"];
const VALID_PRIORITIES: &[&str] = &["low", "medium", "high"];

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KanbanTask {
    pub id:              String,
    pub user_id:         String,
    pub project_id:      Option<String>,
    pub title:           String,
    pub description:     Option<String>,
    pub tags:            Vec<String>,
    pub task_status:     String,        // "todo" | "doing" | "done"
    pub priority:        Option<String>, // "low" | "medium" | "high"
    pub due_date:        Option<String>,
    pub position:        i64,
    /// Modules (`knowledge_node:<uuid>`) the task belongs to.
    pub module_ids:      Vec<String>,
    /// Person who did / owns the task; `None` = unknown.
    pub author_id:       Option<String>,
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
    pub created_at:      String,
    pub updated_at:      String,
}

#[derive(Debug, Clone)]
pub struct NewKanbanTask {
    pub user_id:         String,
    pub project_id:      Option<String>,
    pub title:           String,
    pub description:     Option<String>,
    pub tags:            Vec<String>,
    pub task_status:     Option<String>,
    pub priority:        Option<String>,
    pub due_date:        Option<String>,
    /// Must already be validated against the task's project (`ModuleStore::resolve_module_refs`).
    pub module_ids:      Vec<String>,
    /// Must already be resolved to a person id (`PersonStore::resolve_author`).
    pub author_id:       Option<String>,
    pub created_by:      Option<String>,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

#[derive(Debug, Default, Clone)]
pub struct PatchKanbanTask {
    pub title:       Option<String>,
    pub description: Option<Option<String>>,
    pub tags:        Option<Vec<String>>,
    pub task_status: Option<String>,
    pub priority:    Option<Option<String>>,
    pub due_date:    Option<Option<String>>,
    pub project_id:  Option<Option<String>>,
    /// Replaces the membership list. When `project_id` changes and this is `None`, the
    /// memberships are cleared: modules belong to the old project.
    pub module_ids:  Option<Vec<String>>,
    /// `None` keeps the author, `Some(None)` clears it, `Some(Some(id))` sets it.
    pub author_id:   Option<Option<String>>,
}

/// Filters for `TaskStore::list_tasks_filtered`; every field is optional.
#[derive(Debug, Default, Clone, Copy)]
pub struct TaskFilter<'a> {
    pub project_id:  Option<&'a str>,
    pub task_status: Option<&'a str>,
    pub priority:    Option<&'a str>,
    /// Tasks having ANY of these tags.
    pub tags:        Option<&'a [String]>,
    /// Tasks belonging to this module.
    pub module_id:   Option<&'a str>,
    /// Tasks authored by this person.
    pub author_id:   Option<&'a str>,
    pub limit:       Option<usize>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct TaskStatusCounts {
    pub todo:  usize,
    pub doing: usize,
    pub done:  usize,
}

// ---------------------------------------------------------------------------
// Internal deserialization types
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize, Default)]
struct TaskProperties {
    #[serde(default = "default_todo")]
    task_status: String,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    due_date: Option<String>,
    #[serde(default)]
    position: i64,
}

fn default_todo() -> String {
    "todo".to_string()
}

#[derive(Debug, Deserialize)]
struct TaskRow {
    id:              Thing,
    user_id:         String,
    project_id:      Option<String>,
    title:           String,
    content:         String,
    #[serde(default)]
    tags:            Vec<String>,
    #[serde(default)]
    properties:      TaskProperties,
    #[serde(default)]
    module_ids:      Option<Vec<String>>,
    #[serde(default)]
    author_id:       Option<String>,
    #[serde(default)]
    created_by:      Option<String>,
    #[serde(default)]
    created_by_name: Option<String>,
    #[serde(default)]
    agent_context:   Option<String>,
    created_at:      SurrealDatetime,
    updated_at:      SurrealDatetime,
}

impl From<TaskRow> for KanbanTask {
    fn from(r: TaskRow) -> Self {
        Self {
            id:              r.id.id.to_string().trim_matches('`').to_string(),
            user_id:         r.user_id,
            project_id:      r.project_id,
            title:           r.title,
            description:     if r.content.is_empty() { None } else { Some(r.content) },
            tags:            r.tags,
            task_status:     r.properties.task_status,
            priority:        r.properties.priority,
            due_date:        r.properties.due_date,
            position:        r.properties.position,
            module_ids:      r.module_ids.unwrap_or_default(),
            author_id:       r.author_id,
            created_by:      r.created_by.unwrap_or_else(|| "user".to_string()),
            created_by_name: r.created_by_name,
            agent_context:   r.agent_context,
            created_at:      r.created_at.0.to_rfc3339(),
            updated_at:      r.updated_at.0.to_rfc3339(),
        }
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct TaskStore {
    db: SurrealDb,
}

impl TaskStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    // ── Queries ────────────────────────────────────────────────────────────────

    /// List tasks with optional filters. Tags filter uses CONTAINSANY (OR logic).
    pub async fn list_tasks_filtered(
        &self,
        user_id: &str,
        filter:  TaskFilter<'_>,
    ) -> Result<Vec<KanbanTask>, MemoryError> {
        let TaskFilter { project_id, task_status, priority, tags, module_id, author_id, limit } = filter;
        let mut conditions = vec![
            "user_id = $uid".to_string(),
            "node_type = 'task'".to_string(),
        ];
        if project_id.is_some()  { conditions.push("project_id = $pid".to_string()); }
        if task_status.is_some() { conditions.push("properties.task_status = $ts".to_string()); }
        if priority.is_some()    { conditions.push("properties.priority = $pri".to_string()); }
        if tags.is_some_and(|t| !t.is_empty()) {
            conditions.push("tags CONTAINSANY $tags".to_string());
        }
        if module_id.is_some()   { conditions.push("module_ids CONTAINS $mid".to_string()); }
        if author_id.is_some()   { conditions.push("author_id = $aid".to_string()); }

        let effective_limit = limit.unwrap_or(500).min(1000);
        let sql = format!(
            "SELECT * FROM knowledge_node WHERE {} ORDER BY properties.task_status, properties.position ASC LIMIT {}",
            conditions.join(" AND "),
            effective_limit,
        );

        let mut q = self.db.query(sql).bind(("uid", user_id.to_string()));
        if let Some(v) = project_id  { q = q.bind(("pid", v.to_string())); }
        if let Some(v) = task_status { q = q.bind(("ts",  v.to_string())); }
        if let Some(v) = priority    { q = q.bind(("pri", v.to_string())); }
        if let Some(v) = tags.filter(|t| !t.is_empty()) {
            q = q.bind(("tags", v.to_vec()));
        }
        if let Some(v) = module_id { q = q.bind(("mid", v.to_string())); }
        if let Some(v) = author_id { q = q.bind(("aid", v.to_string())); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("task list failed: {e}")))?;

        let rows: Vec<TaskRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task list deserialize: {e}")))?;

        Ok(rows.into_iter().map(KanbanTask::from).collect())
    }

    /// Fetch a single task by ID, enforcing user ownership.
    pub async fn get_task(&self, id: &str, user_id: &str) -> Result<Option<KanbanTask>, MemoryError> {
        parse_uuid(id)?;
        let mut res = self.db
            .query("SELECT * FROM type::thing('knowledge_node', $id) WHERE user_id = $uid AND node_type = 'task'")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("task get failed: {e}")))?;

        let rows: Vec<TaskRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task get deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(KanbanTask::from))
    }

    /// Create a new task node. Position is set to the current count in the same status column.
    pub async fn create_task(&self, input: NewKanbanTask) -> Result<KanbanTask, MemoryError> {
        validate_title(&input.title)?;
        if let Some(d) = &input.description { validate_description(d)?; }
        validate_tags(&input.tags)?;
        let task_status = input.task_status.as_deref().unwrap_or("todo");
        validate_task_status(task_status)?;
        if let Some(p) = &input.priority { validate_priority(p)?; }
        if let Some(d) = &input.due_date { validate_due_date(d)?; }

        let uid = input.user_id.clone();
        let ts  = task_status.to_string();
        let pid = input.project_id.clone();

        // Compute position = count of existing tasks with the same status (for this user + project).
        let position = self.next_position(&uid, pid.as_deref(), &ts).await?;

        let id          = new_id();
        let content     = input.description.unwrap_or_default();
        let created_by  = input.created_by.unwrap_or_else(|| "user".to_string());

        let mut res = self.db
            .query("CREATE knowledge_node CONTENT { id: type::thing('knowledge_node', $id), user_id: $uid, project_id: $pid, parent_id: NONE, title: $title, content: $content, node_type: 'task', status: 'active', tags: $tags, aliases: [], properties: { task_status: $ts, priority: $pri, due_date: $due, position: $pos }, module_ids: $mids, author_id: $aid, embedding: NONE, created_by: $cb, created_by_name: $cbn, agent_context: $ac, created_at: time::now(), updated_at: time::now() } RETURN *")
            .bind(("id",    id))
            .bind(("uid",   input.user_id))
            .bind(("pid",   input.project_id))
            .bind(("title", input.title))
            .bind(("content", content))
            .bind(("tags",  input.tags))
            .bind(("ts",    ts))
            .bind(("pri",   input.priority))
            .bind(("due",   input.due_date))
            .bind(("pos",   position))
            .bind(("mids",  input.module_ids))
            .bind(("aid",   input.author_id.map_or(serde_json::Value::Null, serde_json::Value::String)))
            .bind(("cb",    created_by))
            .bind(("cbn",   input.created_by_name))
            .bind(("ac",    input.agent_context))
            .await
            .map_err(|e| MemoryError::Storage(format!("task create failed: {e}")))?;

        let rows: Vec<TaskRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task create deserialize: {e}")))?;

        let task = rows.into_iter().next().map(KanbanTask::from)
            .ok_or_else(|| MemoryError::Storage("task create returned no row".into()))?;

        // Fire-and-forget: link task → project node in the knowledge graph.
        if let Some(ref p) = pid {
            if let Err(e) = self.link_task_to_project(&task.id, p).await {
                tracing::warn!("task-project graph link failed (non-blocking): {e}");
            }
        }

        Ok(task)
    }

    /// Partial update of a task. Only provided fields are modified.
    pub async fn update_task(
        &self,
        id:      &str,
        user_id: &str,
        patch:   PatchKanbanTask,
    ) -> Result<Option<KanbanTask>, MemoryError> {
        parse_uuid(id)?;

        if let Some(ref t) = patch.title       { validate_title(t)?; }
        if let Some(Some(ref d)) = patch.description { validate_description(d)?; }
        if let Some(Some(ref p)) = patch.priority    { validate_priority(p)?; }
        if let Some(ref ts) = patch.task_status { validate_task_status(ts)?; }
        if let Some(Some(ref d)) = patch.due_date    { validate_due_date(d)?; }
        if let Some(ref tags) = patch.tags { validate_tags(tags)?; }

        // Capture before consuming in binds below.
        let project_id_changed = patch.project_id.is_some();

        let mut sets = vec!["updated_at = time::now()".to_string()];
        if patch.title.is_some()       { sets.push("title = $title".to_string()); }
        if patch.description.is_some() { sets.push("content = $content".to_string()); }
        if patch.tags.is_some()        { sets.push("tags = $tags".to_string()); }
        if patch.task_status.is_some() { sets.push("properties.task_status = $ts".to_string()); }
        if patch.priority.is_some()    { sets.push("properties.priority = $pri".to_string()); }
        if patch.due_date.is_some()    { sets.push("properties.due_date = $due".to_string()); }
        if project_id_changed          { sets.push("project_id = $pid".to_string()); }
        if patch.module_ids.is_some() {
            sets.push("module_ids = $mids".to_string());
        } else if project_id_changed {
            sets.push("module_ids = []".to_string());
        }
        match &patch.author_id {
            Some(Some(_)) => sets.push("author_id = $aid".to_string()),
            Some(None)    => sets.push("author_id = NONE".to_string()),
            None          => {}
        }

        let sql = format!(
            "UPDATE type::thing('knowledge_node', $id) SET {} WHERE user_id = $uid AND node_type = 'task' RETURN *",
            sets.join(", "),
        );

        let mut q = self.db.query(sql)
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()));

        if let Some(v) = patch.title       { q = q.bind(("title",   v)); }
        if let Some(v) = patch.description { q = q.bind(("content", v.unwrap_or_default())); }
        if let Some(v) = patch.tags        { q = q.bind(("tags",    v)); }
        if let Some(v) = patch.task_status { q = q.bind(("ts",      v)); }
        if let Some(v) = patch.priority    { q = q.bind(("pri",     v)); }
        if let Some(v) = patch.due_date    { q = q.bind(("due",     v)); }
        if let Some(v) = patch.project_id  { q = q.bind(("pid",     v)); }
        if let Some(v) = patch.module_ids  { q = q.bind(("mids",    v)); }
        if let Some(Some(v)) = patch.author_id { q = q.bind(("aid",   v)); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("task update failed: {e}")))?;

        let rows: Vec<TaskRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task update deserialize: {e}")))?;

        let updated = rows.into_iter().next().map(KanbanTask::from);

        // If project_id changed, rewire the graph edge.
        if project_id_changed {
            if let Some(ref task) = updated {
                if let Err(e) = self.unlink_task(&task.id).await {
                    tracing::warn!("task unlink on project change failed: {e}");
                }
                if let Some(ref new_pid) = task.project_id {
                    if let Err(e) = self.link_task_to_project(&task.id, new_pid).await {
                        tracing::warn!("task relink on project change failed: {e}");
                    }
                }
            }
        }

        Ok(updated)
    }

    /// Move a task to a different status column. Position = end of target column.
    pub async fn move_task(
        &self,
        id:          &str,
        user_id:     &str,
        task_status: &str,
    ) -> Result<Option<KanbanTask>, MemoryError> {
        parse_uuid(id)?;
        validate_task_status(task_status)?;

        // Fetch the task first to get its project_id (needed for scoped position calc).
        let existing = self.get_task(id, user_id).await?;
        let Some(existing) = existing else { return Ok(None); };

        let position = self.next_position(user_id, existing.project_id.as_deref(), task_status).await?;

        let mut res = self.db
            .query("UPDATE type::thing('knowledge_node', $id) SET properties.task_status = $ts, properties.position = $pos, updated_at = time::now() WHERE user_id = $uid AND node_type = 'task' RETURN *")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .bind(("ts",  task_status.to_string()))
            .bind(("pos", position))
            .await
            .map_err(|e| MemoryError::Storage(format!("task move failed: {e}")))?;

        let rows: Vec<TaskRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task move deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(KanbanTask::from))
    }

    /// Bulk-set positions and statuses for a list of tasks in a single transaction.
    ///
    /// IDs must be valid UUIDs; statuses must be one of "todo"/"doing"/"done".
    /// Uses string interpolation inside the transaction (`SurrealDB` bind variables
    /// are not supported inside BEGIN/COMMIT blocks) — safe because all values
    /// are validated against strict allowlists before reaching this code.
    pub async fn reorder_tasks(&self, user_id: &str, items: &[(String, i64, String)]) -> Result<(), MemoryError> {
        if items.is_empty() { return Ok(()); }

        validate_user_id(user_id)?;
        for (id, _pos, status) in items {
            parse_uuid(id)?;
            validate_task_status(status)?;
        }

        let mut sql = String::from("BEGIN TRANSACTION;\n");
        for (id, position, status) in items {
            writeln!(
                sql,
                "UPDATE type::thing('knowledge_node', '{id}') SET properties.task_status = '{status}', properties.position = {position}, updated_at = time::now() WHERE user_id = '{user_id}';"
            ).expect("write to String is infallible");
        }
        sql.push_str("COMMIT TRANSACTION;");

        self.db.query(sql).await
            .map_err(|e| MemoryError::Storage(format!("task reorder failed: {e}")))?;

        Ok(())
    }

    /// Delete a task, enforcing user ownership.
    pub async fn delete_task(&self, id: &str, user_id: &str) -> Result<bool, MemoryError> {
        parse_uuid(id)?;

        // Check ownership before deleting.
        let existing = self.get_task(id, user_id).await?;
        if existing.is_none() {
            return Ok(false);
        }

        // Clean up graph edges before deleting the node.
        if let Err(e) = self.unlink_task(id).await {
            tracing::warn!("task edge cleanup failed (non-blocking): {e}");
        }

        self.db
            .query("DELETE type::thing('knowledge_node', $id) WHERE user_id = $uid AND node_type = 'task'")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("task delete failed: {e}")))?;

        Ok(true)
    }

    /// Return counts per status column for a user, optionally filtered by project.
    pub async fn count_by_status(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
    ) -> Result<TaskStatusCounts, MemoryError> {
        #[derive(Deserialize)]
        struct Cnt { cnt: i64 }

        let (base_where, has_pid) = if project_id.is_some() {
            ("user_id = $uid AND node_type = 'task' AND project_id = $pid AND properties.task_status = $ts", true)
        } else {
            ("user_id = $uid AND node_type = 'task' AND properties.task_status = $ts", false)
        };
        let sql = format!("SELECT count() AS cnt FROM knowledge_node WHERE {base_where} GROUP ALL");

        let count_for = |status: &'static str| {
            let mut q = self.db.query(sql.clone())
                .bind(("uid", user_id.to_string()))
                .bind(("ts",  status.to_string()));
            if has_pid {
                if let Some(pid) = project_id {
                    q = q.bind(("pid", pid.to_string()));
                }
            }
            async move {
                let mut res = q.await
                    .map_err(|e| MemoryError::Storage(format!("task count failed: {e}")))?;
                let rows: Vec<Cnt> = res.take(0).unwrap_or_default();
                Ok::<usize, MemoryError>(rows.first().map_or(0, |r| usize::try_from(r.cnt).unwrap_or(0)))
            }
        };

        let (todo, doing, done) = tokio::join!(
            count_for("todo"),
            count_for("doing"),
            count_for("done"),
        );

        Ok(TaskStatusCounts { todo: todo?, doing: doing?, done: done? })
    }

    /// Return a deduplicated, sorted list of all tags used by this user's tasks.
    pub async fn list_tags(&self, user_id: &str) -> Result<Vec<String>, MemoryError> {
        let mut res = self.db
            .query("SELECT VALUE tags FROM knowledge_node WHERE user_id = $uid AND node_type = 'task'")
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("task list_tags failed: {e}")))?;

        let tag_arrays: Vec<Vec<String>> = res.take(0).unwrap_or_default();
        let mut flat: Vec<String> = tag_arrays.into_iter().flatten().collect();
        flat.sort();
        flat.dedup();
        Ok(flat)
    }

    /// Return the highest-priority pending task for a user (doing > todo, then by position).
    /// Optionally scoped to a project.
    pub async fn next_task(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
    ) -> Result<Option<KanbanTask>, MemoryError> {
        let mut conditions = vec![
            "user_id = $uid".to_string(),
            "node_type = 'task'".to_string(),
            "properties.task_status IN ['todo', 'doing']".to_string(),
        ];
        if project_id.is_some() { conditions.push("project_id = $pid".to_string()); }

        let sql = format!(
            "SELECT * FROM knowledge_node WHERE {} ORDER BY properties.task_status ASC, properties.position ASC LIMIT 1",
            conditions.join(" AND "),
        );

        let mut q = self.db.query(sql).bind(("uid", user_id.to_string()));
        if let Some(pid) = project_id { q = q.bind(("pid", pid.to_string())); }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("task next_task failed: {e}")))?;

        let rows: Vec<TaskRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task next_task deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(KanbanTask::from))
    }

    // ── Private helpers ────────────────────────────────────────────────────────

    /// Count existing tasks with a given status (for positioning a new task at the end).
    async fn next_position(
        &self,
        user_id:     &str,
        project_id:  Option<&str>,
        task_status: &str,
    ) -> Result<i64, MemoryError> {
        #[derive(Deserialize)]
        struct CountRow { cnt: i64 }

        let (where_clause, has_pid) = if project_id.is_some() {
            ("user_id = $uid AND node_type = 'task' AND project_id = $pid AND properties.task_status = $ts", true)
        } else {
            ("user_id = $uid AND node_type = 'task' AND properties.task_status = $ts", false)
        };
        let sql = format!("SELECT count() AS cnt FROM knowledge_node WHERE {where_clause} GROUP ALL");

        let mut q = self.db.query(sql)
            .bind(("uid", user_id.to_string()))
            .bind(("ts",  task_status.to_string()));
        if has_pid {
            if let Some(pid) = project_id { q = q.bind(("pid", pid.to_string())); }
        }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("task position query failed: {e}")))?;

        let rows: Vec<CountRow> = res.take(0).unwrap_or_default();
        Ok(rows.first().map_or(0, |r| r.cnt))
    }

    // ── Graph edge helpers ────────────────────────────────────────────────────

    /// Create a `child` edge from a task node to its project's `knowledge_node`.
    /// Silently skips if no project `knowledge_node` exists yet.
    /// Find the project knowledge_node and set it as parent_id on the task node.
    async fn link_task_to_project(&self, task_id: &str, project_id: &str) -> Result<(), MemoryError> {
        #[derive(Deserialize)]
        struct Row { id: Thing }

        let mut res = self.db
            .query("SELECT id FROM knowledge_node WHERE project_id = $pid AND node_type = 'project' LIMIT 1")
            .bind(("pid", project_id.to_owned()))
            .await
            .map_err(|e| MemoryError::Storage(format!("find project node: {e}")))?;

        let rows: Vec<Row> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("find project node deser: {e}")))?;

        let Some(proj) = rows.into_iter().next() else { return Ok(()); };

        // Strip backticks that SurrealDB Id::String Display adds around UUIDs with hyphens.
        let raw_id = proj.id.id.to_string();
        let clean_id = raw_id.trim_matches('`');
        let proj_id_str = format!("knowledge_node:{}", clean_id);

        let task_clean = strip_prefix(task_id).trim_matches('`').to_owned();
        self.db
            .query("UPDATE type::thing('knowledge_node', $tid) SET parent_id = $pid, updated_at = time::now()")
            .bind(("tid", task_clean))
            .bind(("pid", proj_id_str))
            .await
            .map_err(|e| MemoryError::Storage(format!("task parent_id update: {e}")))?;

        Ok(())
    }

    /// Clear parent_id on the task node (called on delete and project reassignment).
    async fn unlink_task(&self, task_id: &str) -> Result<(), MemoryError> {
        let clean = strip_prefix(task_id).trim_matches('`').to_owned();
        self.db
            .query("UPDATE type::thing('knowledge_node', $id) SET parent_id = NONE, updated_at = time::now()")
            .bind(("id", clean))
            .await
            .map_err(|e| MemoryError::Storage(format!("task unlink: {e}")))?;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

fn parse_uuid(id: &str) -> Result<(), MemoryError> {
    Uuid::parse_str(id).map_err(|_| MemoryError::Storage(format!("invalid id: '{id}'")))?;
    Ok(())
}

/// Validates a user_id string that will be interpolated into SQL.
/// Accepts UUIDs and simple identifiers like "local-user".
/// Rejects any character that could enable SQL injection.
fn validate_user_id(user_id: &str) -> Result<(), MemoryError> {
    if user_id.is_empty() {
        return Err(MemoryError::Storage("user_id must not be empty".into()));
    }
    if !user_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(MemoryError::Storage(format!("invalid user_id: '{user_id}'")));
    }
    Ok(())
}

fn validate_title(title: &str) -> Result<(), MemoryError> {
    if title.trim().is_empty() {
        return Err(MemoryError::Storage("task title must not be empty".into()));
    }
    if title.len() > MAX_TASK_TITLE_LEN {
        return Err(MemoryError::Storage(format!(
            "task title too long: {} > {MAX_TASK_TITLE_LEN}", title.len()
        )));
    }
    Ok(())
}

fn validate_description(description: &str) -> Result<(), MemoryError> {
    if description.len() > MAX_DESCRIPTION_LEN {
        return Err(MemoryError::Storage(format!(
            "task description too long: {} > {MAX_DESCRIPTION_LEN}", description.len()
        )));
    }
    Ok(())
}

fn validate_task_status(status: &str) -> Result<(), MemoryError> {
    if !VALID_STATUSES.contains(&status) {
        return Err(MemoryError::Storage(format!(
            "invalid task_status '{status}'; must be one of: todo, doing, done"
        )));
    }
    Ok(())
}

fn validate_priority(priority: &str) -> Result<(), MemoryError> {
    if !VALID_PRIORITIES.contains(&priority) {
        return Err(MemoryError::Storage(format!(
            "invalid priority '{priority}'; must be one of: low, medium, high"
        )));
    }
    Ok(())
}

fn validate_due_date(date: &str) -> Result<(), MemoryError> {
    chrono::DateTime::parse_from_rfc3339(date)
        .map_err(|_| MemoryError::Storage(format!("invalid due_date '{date}'; expected RFC 3339")))?;
    Ok(())
}

fn validate_tags(tags: &[String]) -> Result<(), MemoryError> {
    if tags.len() > MAX_TAGS {
        return Err(MemoryError::Storage(format!(
            "too many tags: {} > {MAX_TAGS}", tags.len()
        )));
    }
    for tag in tags {
        if tag.len() > MAX_TAG_LEN {
            return Err(MemoryError::Storage(format!(
                "tag too long: '{}' ({} > {MAX_TAG_LEN})", tag, tag.len()
            )));
        }
        if tag.trim().is_empty() {
            return Err(MemoryError::Storage("tag must not be empty".into()));
        }
    }
    Ok(())
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;

    async fn make_store() -> TaskStore {
        let dir = tempfile::tempdir().expect("tempdir");
        let db  = open_surreal_connection(dir.into_path().as_path())
            .await
            .expect("open_surreal_connection");
        TaskStore::new(db)
    }

    const USER:  &str = "user-a";
    const OTHER: &str = "user-b";

    fn new_task(title: &str) -> NewKanbanTask {
        NewKanbanTask {
            user_id:         USER.into(),
            project_id:      None,
            title:           title.into(),
            description:     None,
            tags:            vec![],
            task_status:     None,
            priority:        None,
            due_date:        None,
            module_ids:      Vec::new(),
            author_id:       None,
            created_by:      None,
            created_by_name: None,
            agent_context:   None,
        }
    }

    // ── Validation ─────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_invalid_uuid_rejected() {
        let store = make_store().await;
        let err = store.get_task("not-a-uuid", USER).await;
        assert!(err.is_err());
        assert!(err.unwrap_err().to_string().contains("invalid id"));
    }

    #[tokio::test]
    async fn test_task_status_validation() {
        let store = make_store().await;
        let err = store.create_task(NewKanbanTask {
            task_status: Some("invalid".into()),
            ..new_task("T")
        }).await;
        assert!(err.is_err());
    }

    #[tokio::test]
    async fn test_priority_validation() {
        let store = make_store().await;
        let err = store.create_task(NewKanbanTask {
            priority: Some("critical".into()),
            ..new_task("T")
        }).await;
        assert!(err.is_err());
    }

    #[tokio::test]
    async fn test_due_date_validation() {
        let store = make_store().await;
        let err = store.create_task(NewKanbanTask {
            due_date: Some("not-a-date".into()),
            ..new_task("T")
        }).await;
        assert!(err.is_err());
    }

    #[tokio::test]
    async fn test_empty_title_rejected() {
        let store = make_store().await;
        let err = store.create_task(new_task("")).await;
        assert!(err.is_err());
    }

    // ── CRUD ───────────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_create_task_and_list() {
        let store = make_store().await;
        let t = store.create_task(new_task("First task")).await.unwrap();
        assert_eq!(t.title, "First task");
        assert_eq!(t.task_status, "todo");
        assert_eq!(t.position, 0);

        let tasks = store.list_tasks_filtered(USER, TaskFilter::default()).await.unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].id, t.id);
    }

    #[tokio::test]
    async fn test_create_task_increments_position() {
        let store = make_store().await;
        let t1 = store.create_task(new_task("T1")).await.unwrap();
        let t2 = store.create_task(new_task("T2")).await.unwrap();
        assert!(t2.position > t1.position);
    }

    #[tokio::test]
    async fn test_get_task() {
        let store = make_store().await;
        let t = store.create_task(new_task("Get me")).await.unwrap();
        let fetched = store.get_task(&t.id, USER).await.unwrap();
        assert!(fetched.is_some());
        assert_eq!(fetched.unwrap().title, "Get me");
    }

    #[tokio::test]
    async fn test_delete_task() {
        let store = make_store().await;
        let t = store.create_task(new_task("Delete me")).await.unwrap();
        let deleted = store.delete_task(&t.id, USER).await.unwrap();
        assert!(deleted);

        let gone = store.get_task(&t.id, USER).await.unwrap();
        assert!(gone.is_none());
    }

    // ── Status & move ──────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_move_task() {
        let store = make_store().await;
        let t = store.create_task(new_task("Move me")).await.unwrap();
        assert_eq!(t.task_status, "todo");

        let moved = store.move_task(&t.id, USER, "doing").await.unwrap();
        assert!(moved.is_some());
        assert_eq!(moved.unwrap().task_status, "doing");
    }

    #[tokio::test]
    async fn test_reorder_tasks() {
        let store = make_store().await;
        let t1 = store.create_task(new_task("T1")).await.unwrap();
        let t2 = store.create_task(new_task("T2")).await.unwrap();

        // Swap positions.
        store.reorder_tasks(USER, &[
            (t1.id.clone(), 1, "todo".into()),
            (t2.id.clone(), 0, "todo".into()),
        ]).await.unwrap();

        let tasks = store.list_tasks_filtered(USER, TaskFilter::default()).await.unwrap();
        let pos_t2 = tasks.iter().find(|t| t.id == t2.id).unwrap().position;
        let pos_t1 = tasks.iter().find(|t| t.id == t1.id).unwrap().position;
        assert!(pos_t2 < pos_t1);
    }

    // ── Tags ───────────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_list_tags() {
        let store = make_store().await;
        store.create_task(NewKanbanTask {
            tags: vec!["backend".into(), "urgent".into()],
            ..new_task("T1")
        }).await.unwrap();
        store.create_task(NewKanbanTask {
            tags: vec!["backend".into(), "design".into()],
            ..new_task("T2")
        }).await.unwrap();

        let tags = store.list_tags(USER).await.unwrap();
        assert_eq!(tags, vec!["backend", "design", "urgent"]);
    }

    #[tokio::test]
    async fn test_tags_filter() {
        let store = make_store().await;
        store.create_task(NewKanbanTask {
            tags: vec!["backend".into()],
            ..new_task("Backend task")
        }).await.unwrap();
        store.create_task(NewKanbanTask {
            tags: vec!["frontend".into()],
            ..new_task("Frontend task")
        }).await.unwrap();

        let backend = ["backend".to_string()];
        let filtered = store.list_tasks_filtered(
            USER,
            TaskFilter { tags: Some(&backend), ..Default::default() },
        ).await.unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].title, "Backend task");
    }

    // ── Count & next ───────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_count_by_status() {
        let store = make_store().await;
        store.create_task(new_task("Todo 1")).await.unwrap();
        store.create_task(new_task("Todo 2")).await.unwrap();
        let doing = store.create_task(new_task("Doing")).await.unwrap();
        store.move_task(&doing.id, USER, "doing").await.unwrap();

        let counts = store.count_by_status(USER, None).await.unwrap();
        assert_eq!(counts.todo,  2);
        assert_eq!(counts.doing, 1);
        assert_eq!(counts.done,  0);
    }

    #[tokio::test]
    async fn test_next_task() {
        let store = make_store().await;
        let t1 = store.create_task(new_task("Todo")).await.unwrap();
        let t2 = store.create_task(new_task("Doing")).await.unwrap();
        store.move_task(&t2.id, USER, "doing").await.unwrap();

        // "doing" has status "d..." which sorts before "t...", so t2 comes first.
        let next = store.next_task(USER, None).await.unwrap();
        assert!(next.is_some());
        assert_eq!(next.unwrap().id, t2.id);

        // After completing t2, next should be t1.
        store.move_task(&t2.id, USER, "done").await.unwrap();
        let next2 = store.next_task(USER, None).await.unwrap();
        assert!(next2.is_some());
        assert_eq!(next2.unwrap().id, t1.id);
    }

    // ── User isolation ─────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_user_isolation() {
        let store = make_store().await;
        let t = store.create_task(new_task("Private")).await.unwrap();

        // Other user cannot see the task.
        let other = store.get_task(&t.id, OTHER).await.unwrap();
        assert!(other.is_none());

        // Other user cannot delete the task.
        let del = store.delete_task(&t.id, OTHER).await.unwrap();
        assert!(!del);

        // Task still exists for original user.
        let still = store.get_task(&t.id, USER).await.unwrap();
        assert!(still.is_some());
    }
}
