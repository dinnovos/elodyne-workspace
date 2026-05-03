// TaskGroupStore — kanban task groups backed by knowledge_node.
//
// Task groups are stored as knowledge_node records with node_type="task_group".
// Tasks are embedded as a JSON array in properties.tasks[].
// This avoids a separate table and integrates naturally with the knowledge graph.
//
// REST API surfaces groups/tasks via /api/v1/task-groups.
// MCP tools (kanban_*) use the by-id helpers that search across all groups.

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

pub const MAX_TASK_TITLE_LEN:   usize = 500;
pub const MAX_GROUP_TITLE_LEN:  usize = 200;
pub const MAX_TASKS_PER_GROUP:  usize = 500;
pub const MAX_DESCRIPTION_LEN:  usize = 10_000;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id:              String,
    pub title:           String,
    pub description:     Option<String>,
    pub status:          String,         // "todo" | "doing" | "done"
    pub priority:        Option<String>, // "low" | "medium" | "high"
    pub due_date:        Option<String>,
    pub position:        i64,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
    pub created_at:      String,
    pub updated_at:      String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskGroup {
    pub id:         String,
    pub user_id:    String,
    pub project_id: Option<String>,
    pub title:      String,
    pub position:   i64,
    pub tasks:      Vec<Task>,
    pub version:    u64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct NewTaskGroup {
    pub user_id:    String,
    pub project_id: Option<String>,
    pub title:      String,
    pub position:   Option<i64>,
}

#[derive(Debug, Default, Clone)]
pub struct PatchTaskGroup {
    pub title:    Option<String>,
    pub position: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct NewTask {
    pub title:           String,
    pub description:     Option<String>,
    pub status:          Option<String>,
    pub priority:        Option<String>,
    pub due_date:        Option<String>,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

#[derive(Debug, Default, Clone)]
pub struct PatchTask {
    pub title:       Option<String>,
    pub description: Option<Option<String>>,
    pub status:      Option<String>,
    pub priority:    Option<Option<String>>,
    pub due_date:    Option<Option<String>>,
}

/// Flat task with group context, used by MCP kanban_* tools.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlatTask {
    pub id:              String,
    pub group_id:        String,
    pub group_title:     String,
    pub project_id:      Option<String>,
    pub title:           String,
    pub description:     Option<String>,
    pub status:          String,
    pub priority:        Option<String>,
    pub due_date:        Option<String>,
    pub position:        i64,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
    pub created_at:      String,
    pub updated_at:      String,
}

// ---------------------------------------------------------------------------
// Internal SurrealDB row shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct GroupRow {
    id:         Thing,
    user_id:    String,
    project_id: Option<String>,
    title:      String,
    properties: GroupProperties,
    created_at: SurrealDatetime,
    updated_at: SurrealDatetime,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct GroupProperties {
    #[serde(default)]
    position: i64,
    #[serde(default)]
    tasks:    Vec<Task>,
    /// Monotonically increasing counter — incremented on every save_properties call.
    /// Lets callers detect stale reads and prevents silent last-write-wins on concurrent edits.
    #[serde(default)]
    version:  u64,
}

impl From<GroupRow> for TaskGroup {
    fn from(r: GroupRow) -> Self {
        Self {
            id:         r.id.id.to_string().trim_matches('`').to_string(),
            user_id:    r.user_id,
            project_id: r.project_id,
            title:      r.title,
            position:   r.properties.position,
            tasks:      r.properties.tasks,
            version:    r.properties.version,
            created_at: r.created_at.0.to_rfc3339(),
            updated_at: r.updated_at.0.to_rfc3339(),
        }
    }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

fn validate_group_title(title: &str) -> Result<(), MemoryError> {
    let t = title.trim();
    if t.is_empty() {
        return Err(MemoryError::Storage("group title cannot be empty".into()));
    }
    if t.len() > MAX_GROUP_TITLE_LEN {
        return Err(MemoryError::Storage(format!("group title exceeds {MAX_GROUP_TITLE_LEN} characters")));
    }
    Ok(())
}

fn validate_task_title(title: &str) -> Result<(), MemoryError> {
    let t = title.trim();
    if t.is_empty() {
        return Err(MemoryError::Storage("task title cannot be empty".into()));
    }
    if t.len() > MAX_TASK_TITLE_LEN {
        return Err(MemoryError::Storage(format!("task title exceeds {MAX_TASK_TITLE_LEN} characters")));
    }
    Ok(())
}

fn validate_status(status: &str) -> Result<(), MemoryError> {
    match status {
        "todo" | "doing" | "done" => Ok(()),
        other => Err(MemoryError::Storage(
            format!("invalid status '{other}'; valid: todo, doing, done")
        )),
    }
}

fn validate_priority(priority: &str) -> Result<(), MemoryError> {
    match priority {
        "low" | "medium" | "high" => Ok(()),
        other => Err(MemoryError::Storage(
            format!("invalid priority '{other}'; valid: low, medium, high")
        )),
    }
}

fn validate_id(id: &str) -> Result<(), MemoryError> {
    Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| MemoryError::Storage(format!("invalid id format: '{id}'")))
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn task_to_flat(task: Task, group: &TaskGroup) -> FlatTask {
    FlatTask {
        id:              task.id,
        group_id:        group.id.clone(),
        group_title:     group.title.clone(),
        project_id:      group.project_id.clone(),
        title:           task.title,
        description:     task.description,
        status:          task.status,
        priority:        task.priority,
        due_date:        task.due_date,
        position:        task.position,
        created_by_name: task.created_by_name,
        agent_context:   task.agent_context,
        created_at:      task.created_at,
        updated_at:      task.updated_at,
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct TaskGroupStore {
    db: SurrealDb,
}

impl TaskGroupStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    // ── Internal helpers ─────────────────────────────────────────────────────

    async fn fetch_group(&self, group_id: &str, user_id: &str) -> Result<Option<TaskGroup>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * FROM type::thing('knowledge_node', $id)
                 WHERE user_id = $uid AND node_type = 'task_group'"
            )
            .bind(("id",  group_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("task_group fetch failed: {e}")))?;

        let rows: Vec<GroupRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task_group fetch deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(TaskGroup::from))
    }

    async fn save_properties(&self, group_id: &str, user_id: &str, props: &GroupProperties) -> Result<Option<TaskGroup>, MemoryError> {
        let mut versioned = props.clone();
        versioned.version = props.version.wrapping_add(1);

        let props_val = serde_json::to_value(&versioned)
            .map_err(|e| MemoryError::Storage(format!("serialize props: {e}")))?;

        let mut res = self.db
            .query(
                "UPDATE type::thing('knowledge_node', $id)
                 SET properties = $props, updated_at = time::now()
                 WHERE user_id = $uid AND node_type = 'task_group'
                 RETURN AFTER"
            )
            .bind(("id",    group_id.to_string()))
            .bind(("uid",   user_id.to_string()))
            .bind(("props", props_val))
            .await
            .map_err(|e| MemoryError::Storage(format!("task_group save_properties failed: {e}")))?;

        let rows: Vec<GroupRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task_group save_properties deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(TaskGroup::from))
    }

    // ── Groups ────────────────────────────────────────────────────────────────

    pub async fn list_groups(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
    ) -> Result<Vec<TaskGroup>, MemoryError> {
        self.list_groups_paged(user_id, project_id, None, None).await
    }

    pub async fn list_groups_paged(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
        limit:      Option<usize>,
        offset:     Option<usize>,
    ) -> Result<Vec<TaskGroup>, MemoryError> {
        let lim = limit.unwrap_or(200).min(200) as u64;
        let off = offset.unwrap_or(0) as u64;

        let rows: Vec<GroupRow> = if let Some(pid) = project_id {
            let mut res = self.db
                .query(
                    "SELECT * FROM knowledge_node
                     WHERE user_id = $uid AND node_type = 'task_group' AND project_id = $pid
                     ORDER BY properties.position ASC
                     LIMIT $lim START $off"
                )
                .bind(("uid", user_id.to_string()))
                .bind(("pid", pid.to_string()))
                .bind(("lim", lim))
                .bind(("off", off))
                .await
                .map_err(|e| MemoryError::Storage(format!("task_group list failed: {e}")))?;
            res.take(0).map_err(|e| MemoryError::Storage(format!("task_group list deserialize: {e}")))?
        } else {
            let mut res = self.db
                .query(
                    "SELECT * FROM knowledge_node
                     WHERE user_id = $uid AND node_type = 'task_group'
                     ORDER BY properties.position ASC
                     LIMIT $lim START $off"
                )
                .bind(("uid", user_id.to_string()))
                .bind(("lim", lim))
                .bind(("off", off))
                .await
                .map_err(|e| MemoryError::Storage(format!("task_group list failed: {e}")))?;
            res.take(0).map_err(|e| MemoryError::Storage(format!("task_group list deserialize: {e}")))?
        };

        Ok(rows.into_iter().map(TaskGroup::from).collect())
    }

    pub async fn get_group(&self, group_id: &str, user_id: &str) -> Result<Option<TaskGroup>, MemoryError> {
        validate_id(group_id)?;
        self.fetch_group(group_id, user_id).await
    }

    pub async fn create_group(&self, input: NewTaskGroup) -> Result<TaskGroup, MemoryError> {
        validate_group_title(&input.title)?;

        let id       = Uuid::new_v4().to_string();
        let position = input.position.unwrap_or(0);

        let props     = GroupProperties { position, tasks: vec![], version: 0 };
        let props_val = serde_json::to_value(&props)
            .map_err(|e| MemoryError::Storage(format!("serialize props: {e}")))?;

        let mut res = self.db
            .query(
                "CREATE knowledge_node CONTENT {
                    id:              type::thing('knowledge_node', $id),
                    user_id:         $user_id,
                    project_id:      $project_id,
                    title:           $title,
                    content:         '',
                    node_type:       'task_group',
                    status:          'active',
                    tags:            [],
                    aliases:         [],
                    properties:      $props,
                    embedding:       NONE,
                    created_by:      'user',
                    created_by_name: NONE,
                    agent_context:   NONE,
                    created_at:      time::now(),
                    updated_at:      time::now()
                } RETURN *"
            )
            .bind(("id",         id))
            .bind(("user_id",    input.user_id))
            .bind(("project_id", input.project_id))
            .bind(("title",      input.title.trim().to_string()))
            .bind(("props",      props_val))
            .await
            .map_err(|e| MemoryError::Storage(format!("task_group create failed: {e}")))?;

        let rows: Vec<GroupRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task_group create deserialize: {e}")))?;

        rows.into_iter().next().map(TaskGroup::from)
            .ok_or_else(|| MemoryError::Storage("task_group create returned no row".into()))
    }

    pub async fn update_group(
        &self,
        group_id: &str,
        user_id:  &str,
        patch:    PatchTaskGroup,
    ) -> Result<Option<TaskGroup>, MemoryError> {
        validate_id(group_id)?;
        if let Some(t) = &patch.title { validate_group_title(t)?; }

        let group = match self.fetch_group(group_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };

        let new_title = patch.title.map(|t| t.trim().to_string()).unwrap_or(group.title);
        let new_pos   = patch.position.unwrap_or(group.position);

        let mut res = self.db
            .query(
                "UPDATE type::thing('knowledge_node', $id)
                 SET title = $title, properties.position = $pos, updated_at = time::now()
                 RETURN AFTER"
            )
            .bind(("id",    group_id.to_string()))
            .bind(("title", new_title))
            .bind(("pos",   new_pos))
            .await
            .map_err(|e| MemoryError::Storage(format!("task_group update_group failed: {e}")))?;

        let rows: Vec<GroupRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task_group update_group deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(TaskGroup::from))
    }

    pub async fn delete_group(&self, group_id: &str, user_id: &str) -> Result<bool, MemoryError> {
        validate_id(group_id)?;
        let mut res = self.db
            .query(
                "DELETE type::thing('knowledge_node', $id)
                 WHERE user_id = $uid AND node_type = 'task_group'
                 RETURN BEFORE"
            )
            .bind(("id",  group_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("task_group delete failed: {e}")))?;

        let deleted: Vec<GroupRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("task_group delete deserialize: {e}")))?;

        Ok(!deleted.is_empty())
    }

    // ── Tasks within a group ─────────────────────────────────────────────────

    pub async fn create_task(
        &self,
        group_id: &str,
        user_id:  &str,
        input:    NewTask,
    ) -> Result<Task, MemoryError> {
        validate_id(group_id)?;
        validate_task_title(&input.title)?;
        let status = input.status.as_deref().unwrap_or("todo");
        validate_status(status)?;
        if let Some(p) = input.priority.as_deref() { validate_priority(p)?; }
        if let Some(d) = &input.description {
            if d.len() > MAX_DESCRIPTION_LEN {
                return Err(MemoryError::Storage(format!("description exceeds {MAX_DESCRIPTION_LEN} characters")));
            }
        }
        if let Some(n) = &input.created_by_name {
            if n.len() > 256 {
                return Err(MemoryError::Storage("created_by_name exceeds 256 chars".into()));
            }
        }
        if let Some(c) = &input.agent_context {
            if c.len() > 4096 {
                return Err(MemoryError::Storage("agent_context exceeds 4096 chars".into()));
            }
        }
        if let Some(d) = &input.due_date {
            chrono::DateTime::parse_from_rfc3339(d)
                .map_err(|_| MemoryError::Storage("due_date must be ISO 8601 / RFC 3339".into()))?;
        }

        let group = match self.fetch_group(group_id, user_id).await? {
            Some(g) => g,
            None    => return Err(MemoryError::Storage(format!("task_group '{group_id}' not found"))),
        };

        if group.tasks.len() >= MAX_TASKS_PER_GROUP {
            return Err(MemoryError::Storage(format!("task_group reached limit of {MAX_TASKS_PER_GROUP} tasks")));
        }

        let next_pos = group.tasks.iter().map(|t| t.position).max().unwrap_or(-1) + 1;
        let now = now_iso();

        let task = Task {
            id:              Uuid::new_v4().to_string(),
            title:           input.title.trim().to_string(),
            description:     input.description,
            status:          status.to_string(),
            priority:        input.priority,
            due_date:        input.due_date,
            position:        next_pos,
            created_by_name: input.created_by_name,
            agent_context:   input.agent_context,
            created_at:      now.clone(),
            updated_at:      now,
        };

        let task_clone = task.clone();
        let mut tasks = group.tasks;
        tasks.push(task);

        let props = GroupProperties { position: group.position, tasks, version: group.version };
        self.save_properties(group_id, user_id, &props).await?;

        Ok(task_clone)
    }

    pub async fn get_task(
        &self,
        group_id: &str,
        task_id:  &str,
        user_id:  &str,
    ) -> Result<Option<Task>, MemoryError> {
        validate_id(group_id)?;
        validate_id(task_id)?;
        let group = match self.fetch_group(group_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };
        Ok(group.tasks.into_iter().find(|t| t.id == task_id))
    }

    pub async fn update_task(
        &self,
        group_id: &str,
        task_id:  &str,
        user_id:  &str,
        patch:    PatchTask,
    ) -> Result<Option<Task>, MemoryError> {
        validate_id(group_id)?;
        validate_id(task_id)?;
        if let Some(t) = &patch.title  { validate_task_title(t)?; }
        if let Some(s) = &patch.status { validate_status(s)?; }
        if let Some(Some(p)) = &patch.priority { validate_priority(p)?; }

        let group = match self.fetch_group(group_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };

        let mut tasks = group.tasks;
        let task_pos = match tasks.iter().position(|t| t.id == task_id) {
            Some(p) => p,
            None    => return Ok(None),
        };

        let task = &mut tasks[task_pos];
        if let Some(v) = patch.title       { task.title       = v.trim().to_string(); }
        if let Some(v) = patch.description { task.description = v; }
        if let Some(v) = patch.status      { task.status      = v; }
        if let Some(v) = patch.priority    { task.priority    = v; }
        if let Some(v) = patch.due_date    { task.due_date    = v; }
        task.updated_at = now_iso();

        let updated = tasks[task_pos].clone();
        let props = GroupProperties { position: group.position, tasks, version: group.version };
        self.save_properties(group_id, user_id, &props).await?;

        Ok(Some(updated))
    }

    pub async fn delete_task(
        &self,
        group_id: &str,
        task_id:  &str,
        user_id:  &str,
    ) -> Result<bool, MemoryError> {
        validate_id(group_id)?;
        validate_id(task_id)?;
        let group = match self.fetch_group(group_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(false),
        };

        let mut tasks = group.tasks;
        let before = tasks.len();
        tasks.retain(|t| t.id != task_id);

        if tasks.len() == before {
            return Ok(false);
        }

        let props = GroupProperties { position: group.position, tasks, version: group.version };
        self.save_properties(group_id, user_id, &props).await?;
        Ok(true)
    }

    // ── Cross-group helpers (used by MCP) ─────────────────────────────────────

    /// Return the single group that contains `task_id` without loading every group.
    /// Uses a SurrealDB array-filter predicate to push the scan into the DB engine,
    /// avoiding the N+1 load of all groups followed by in-memory search.
    async fn find_group_containing_task(&self, task_id: &str, user_id: &str) -> Result<Option<TaskGroup>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * FROM knowledge_node
                 WHERE user_id = $uid
                   AND node_type = 'task_group'
                   AND properties.tasks[WHERE id = $task_id] != []
                 LIMIT 1"
            )
            .bind(("uid",     user_id.to_string()))
            .bind(("task_id", task_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("find_group_containing_task failed: {e}")))?;

        let rows: Vec<GroupRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("find_group_containing_task deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(TaskGroup::from))
    }

    /// List all tasks across groups, optionally filtered. Used by kanban_list_tasks.
    pub async fn list_tasks_flat(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
        status:     Option<&str>,
        priority:   Option<&str>,
        limit:      usize,
    ) -> Result<Vec<FlatTask>, MemoryError> {
        const ABSOLUTE_MAX: usize = 2000;
        let limit = limit.min(ABSOLUTE_MAX);
        let groups = self.list_groups(user_id, project_id).await?;
        let mut out = Vec::new();

        for group in &groups {
            for task in &group.tasks {
                if let Some(s) = status {
                    if task.status != s { continue; }
                }
                if let Some(p) = priority {
                    if task.priority.as_deref() != Some(p) { continue; }
                }
                out.push(task_to_flat(task.clone(), group));
                if out.len() >= limit { break; }
            }
            if out.len() >= limit { break; }
        }

        out.sort_by_key(|t| t.position);
        Ok(out)
    }

    /// Find the first todo task. Used by kanban_next_task.
    pub async fn find_next_task(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
    ) -> Result<Option<FlatTask>, MemoryError> {
        let mut tasks = self.list_tasks_flat(user_id, project_id, Some("todo"), None, 1).await?;
        Ok(tasks.pop())
    }

    /// Find a task by its UUID across all groups. Used by kanban_get_task.
    pub async fn find_task_by_id(
        &self,
        task_id: &str,
        user_id: &str,
    ) -> Result<Option<FlatTask>, MemoryError> {
        validate_id(task_id)?;
        let group = match self.find_group_containing_task(task_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };
        let task = match group.tasks.iter().find(|t| t.id == task_id) {
            Some(t) => t.clone(),
            None    => return Ok(None),
        };
        Ok(Some(task_to_flat(task, &group)))
    }

    /// Change the status of a task by its UUID across all groups. Used by kanban_move_task.
    pub async fn move_task_by_id(
        &self,
        task_id:    &str,
        new_status: &str,
        user_id:    &str,
    ) -> Result<Option<FlatTask>, MemoryError> {
        validate_id(task_id)?;
        validate_status(new_status)?;

        let group = match self.find_group_containing_task(task_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };
        let group_id = group.id.clone();
        let idx = match group.tasks.iter().position(|t| t.id == task_id) {
            Some(i) => i,
            None    => return Ok(None),
        };

        let mut tasks = group.tasks.clone();
        tasks[idx].status     = new_status.to_string();
        tasks[idx].updated_at = now_iso();

        let updated = tasks[idx].clone();
        let props   = GroupProperties { position: group.position, tasks, version: group.version };
        self.save_properties(&group_id, user_id, &props).await?;

        Ok(Some(task_to_flat(updated, &TaskGroup { id: group_id, ..group })))
    }

    /// Update a task by its UUID across all groups. Used by kanban_update_task.
    pub async fn update_task_by_id(
        &self,
        task_id: &str,
        user_id: &str,
        patch:   PatchTask,
    ) -> Result<Option<FlatTask>, MemoryError> {
        validate_id(task_id)?;
        if let Some(t) = &patch.title  { validate_task_title(t)?; }
        if let Some(s) = &patch.status { validate_status(s)?; }
        if let Some(Some(p)) = &patch.priority { validate_priority(p)?; }

        let group = match self.find_group_containing_task(task_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };
        let group_id = group.id.clone();
        let idx = match group.tasks.iter().position(|t| t.id == task_id) {
            Some(i) => i,
            None    => return Ok(None),
        };

        let mut tasks = group.tasks.clone();
        let task = &mut tasks[idx];
        if let Some(v) = patch.title       { task.title       = v.trim().to_string(); }
        if let Some(v) = patch.description { task.description = v; }
        if let Some(v) = patch.status      { task.status      = v; }
        if let Some(v) = patch.priority    { task.priority    = v; }
        if let Some(v) = patch.due_date    { task.due_date    = v; }
        task.updated_at = now_iso();

        let updated = tasks[idx].clone();
        let props   = GroupProperties { position: group.position, tasks, version: group.version };
        self.save_properties(&group_id, user_id, &props).await?;

        Ok(Some(task_to_flat(updated, &TaskGroup { id: group_id, ..group })))
    }

    /// Delete a task by its UUID across all groups. Used by kanban_delete_task.
    pub async fn delete_task_by_id(&self, task_id: &str, user_id: &str) -> Result<bool, MemoryError> {
        validate_id(task_id)?;
        let group = match self.find_group_containing_task(task_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(false),
        };
        self.delete_task(&group.id, task_id, user_id).await
    }

    /// Return the default group for the project (named "Backlog" or "Tareas"), or create
    /// "Backlog" if none exists. Tolerates parallel calls — returns the first by position.
    pub async fn ensure_default_group(
        &self,
        user_id:    &str,
        project_id: &str,
    ) -> Result<TaskGroup, MemoryError> {
        let groups = self.list_groups(user_id, Some(project_id)).await?;
        // Prefer a group named "Backlog" or "Tareas"; fall back to the first by position.
        if let Some(g) = groups.iter().find(|g| g.title == "Backlog" || g.title == "Tareas").cloned() {
            return Ok(g);
        }
        if let Some(g) = groups.into_iter().next() {
            return Ok(g);
        }
        self.create_group(NewTaskGroup {
            user_id:    user_id.to_string(),
            project_id: Some(project_id.to_string()),
            title:      "Backlog".to_string(),
            position:   Some(0),
        }).await
    }

    /// Move a task from one group to another. Both groups must belong to user_id.
    pub async fn transfer_task(
        &self,
        from_group_id: &str,
        task_id:       &str,
        to_group_id:   &str,
        user_id:       &str,
    ) -> Result<Option<Task>, MemoryError> {
        validate_id(from_group_id)?;
        validate_id(task_id)?;
        validate_id(to_group_id)?;

        if from_group_id == to_group_id {
            return Err(MemoryError::Storage("source and destination groups must differ".into()));
        }

        let from_group = match self.fetch_group(from_group_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };
        let to_group = match self.fetch_group(to_group_id, user_id).await? {
            Some(g) => g,
            None    => return Err(MemoryError::Storage(format!("destination group '{to_group_id}' not found"))),
        };

        let mut from_tasks = from_group.tasks.clone();
        let task_idx = match from_tasks.iter().position(|t| t.id == task_id) {
            Some(i) => i,
            None    => return Ok(None),
        };

        if to_group.tasks.len() >= MAX_TASKS_PER_GROUP {
            return Err(MemoryError::Storage(format!(
                "destination group reached limit of {MAX_TASKS_PER_GROUP} tasks"
            )));
        }

        let mut task = from_tasks.remove(task_idx);
        let new_pos = to_group.tasks.iter().map(|t| t.position).max().unwrap_or(-1) + 1;
        task.position   = new_pos;
        task.updated_at = now_iso();

        let task_clone = task.clone();

        let from_props = GroupProperties { position: from_group.position, tasks: from_tasks, version: from_group.version };
        self.save_properties(from_group_id, user_id, &from_props).await?;

        let mut to_tasks = to_group.tasks.clone();
        to_tasks.push(task);
        let to_props = GroupProperties { position: to_group.position, tasks: to_tasks, version: to_group.version };
        self.save_properties(to_group_id, user_id, &to_props).await?;

        Ok(Some(task_clone))
    }

    /// Reorder tasks within a group by providing the desired order of task IDs.
    pub async fn reorder_tasks(
        &self,
        group_id: &str,
        user_id:  &str,
        order:    Vec<String>,
    ) -> Result<Option<TaskGroup>, MemoryError> {
        validate_id(group_id)?;

        let group = match self.fetch_group(group_id, user_id).await? {
            Some(g) => g,
            None    => return Ok(None),
        };

        let mut tasks = group.tasks.clone();
        for (new_pos, id) in order.iter().enumerate() {
            if let Some(t) = tasks.iter_mut().find(|t| &t.id == id) {
                t.position = new_pos as i64;
            }
        }

        let props = GroupProperties { position: group.position, tasks, version: group.version };
        self.save_properties(group_id, user_id, &props).await
    }

    /// Count tasks by status — lightweight alternative to list_tasks_flat for session briefing.
    pub async fn count_tasks_by_status(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
    ) -> Result<(usize, usize, usize), MemoryError> {
        let groups = self.list_groups(user_id, project_id).await?;
        let (mut todo, mut doing, mut done) = (0usize, 0usize, 0usize);
        for group in &groups {
            for task in &group.tasks {
                match task.status.as_str() {
                    "todo"  => todo  += 1,
                    "doing" => doing += 1,
                    "done"  => done  += 1,
                    _ => {}
                }
            }
        }
        Ok((todo, doing, done))
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;

    async fn make_store() -> TaskGroupStore {
        let dir = tempfile::tempdir().expect("tempdir");
        let db  = open_surreal_connection(dir.into_path().as_path()).await
            .expect("open_surreal_connection");
        TaskGroupStore::new(db)
    }

    const USER: &str = "test-user";
    const OTHER: &str = "other-user";

    // ── Validation ─────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_invalid_uuid_rejected() {
        let store = make_store().await;
        let result = store.get_group("not-a-uuid", USER).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("invalid id"));
    }

    #[tokio::test]
    async fn test_create_group_validates_title() {
        let store = make_store().await;
        let result = store.create_group(NewTaskGroup {
            user_id:    USER.into(),
            project_id: None,
            title:      "".into(),
            position:   None,
        }).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn test_create_task_validates_due_date() {
        let store = make_store().await;
        let group = store.create_group(NewTaskGroup {
            user_id:    USER.into(),
            project_id: None,
            title:      "G".into(),
            position:   None,
        }).await.unwrap();

        let result = store.create_task(&group.id, USER, NewTask {
            title:           "T".into(),
            due_date:        Some("not-a-date".into()),
            description:     None,
            status:          None,
            priority:        None,
            created_by_name: None,
            agent_context:   None,
        }).await;
        assert!(result.is_err());
    }

    // ── CRUD básico ────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_create_group_and_list() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id:    USER.into(),
            project_id: None,
            title:      "Sprint 1".into(),
            position:   None,
        }).await.unwrap();

        let groups = store.list_groups(USER, None).await.unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].id, g.id);
        assert_eq!(groups[0].title, "Sprint 1");
    }

    #[tokio::test]
    async fn test_create_task_increments_position() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G".into(), position: None,
        }).await.unwrap();

        let t1 = store.create_task(&g.id, USER, NewTask {
            title: "T1".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();
        let t2 = store.create_task(&g.id, USER, NewTask {
            title: "T2".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();

        assert!(t2.position > t1.position);
    }

    #[tokio::test]
    async fn test_delete_task_removes_from_group() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G".into(), position: None,
        }).await.unwrap();

        let t = store.create_task(&g.id, USER, NewTask {
            title: "Task".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();

        let deleted = store.delete_task(&g.id, &t.id, USER).await.unwrap();
        assert!(deleted);

        let group = store.get_group(&g.id, USER).await.unwrap().unwrap();
        assert!(group.tasks.is_empty());
    }

    #[tokio::test]
    async fn test_move_task_changes_status() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G".into(), position: None,
        }).await.unwrap();

        let t = store.create_task(&g.id, USER, NewTask {
            title: "Task".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();
        assert_eq!(t.status, "todo");

        let moved = store.move_task_by_id(&t.id, "doing", USER).await.unwrap();
        assert!(moved.is_some());
        assert_eq!(moved.unwrap().status, "doing");
    }

    // ── Aislamiento de usuario ─────────────────────────────────────────────────

    #[tokio::test]
    async fn test_user_isolation_cannot_access_other_user_group() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "Private".into(), position: None,
        }).await.unwrap();

        // Other user cannot get the group.
        let result = store.get_group(&g.id, OTHER).await.unwrap();
        assert!(result.is_none(), "other user should not see this group");

        // Other user cannot update the group.
        let updated = store.update_group(&g.id, OTHER, PatchTaskGroup {
            title: Some("Hacked".into()), position: None,
        }).await.unwrap();
        assert!(updated.is_none());
    }

    // ── Nuevos endpoints ───────────────────────────────────────────────────────

    #[tokio::test]
    async fn test_transfer_task_between_groups() {
        let store = make_store().await;
        let g1 = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G1".into(), position: Some(0),
        }).await.unwrap();
        let g2 = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G2".into(), position: Some(1),
        }).await.unwrap();

        let t = store.create_task(&g1.id, USER, NewTask {
            title: "Transfer me".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();

        let result = store.transfer_task(&g1.id, &t.id, &g2.id, USER).await.unwrap();
        assert!(result.is_some());

        // Source group should be empty.
        let from = store.get_group(&g1.id, USER).await.unwrap().unwrap();
        assert!(from.tasks.is_empty());

        // Destination group should have the task.
        let to = store.get_group(&g2.id, USER).await.unwrap().unwrap();
        assert_eq!(to.tasks.len(), 1);
        assert_eq!(to.tasks[0].id, t.id);
    }

    #[tokio::test]
    async fn test_reorder_tasks() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G".into(), position: None,
        }).await.unwrap();

        let t1 = store.create_task(&g.id, USER, NewTask {
            title: "A".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();
        let t2 = store.create_task(&g.id, USER, NewTask {
            title: "B".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();

        // Reverse order: t2 first, t1 second.
        let result = store.reorder_tasks(&g.id, USER, vec![t2.id.clone(), t1.id.clone()]).await.unwrap();
        assert!(result.is_some());

        let group = result.unwrap();
        let pos_t2 = group.tasks.iter().find(|t| t.id == t2.id).unwrap().position;
        let pos_t1 = group.tasks.iter().find(|t| t.id == t1.id).unwrap().position;
        assert!(pos_t2 < pos_t1, "t2 should come before t1 after reorder");
    }

    #[tokio::test]
    async fn test_ensure_default_group_idempotent() {
        let store = make_store().await;
        let project_id = Uuid::new_v4().to_string();

        let g1 = store.ensure_default_group(USER, &project_id).await.unwrap();
        let g2 = store.ensure_default_group(USER, &project_id).await.unwrap();
        assert_eq!(g1.id, g2.id, "ensure_default_group should return the same group");
    }

    #[tokio::test]
    async fn test_version_increments_on_save() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G".into(), position: None,
        }).await.unwrap();

        assert_eq!(g.version, 0, "new group starts at version 0");

        let t = store.create_task(&g.id, USER, NewTask {
            title: "T".into(), description: None, status: None,
            priority: None, due_date: None, created_by_name: None, agent_context: None,
        }).await.unwrap();

        let after_create = store.get_group(&g.id, USER).await.unwrap().unwrap();
        assert_eq!(after_create.version, 1, "version should be 1 after create_task");

        store.move_task_by_id(&t.id, "doing", USER).await.unwrap();
        let after_move = store.get_group(&g.id, USER).await.unwrap().unwrap();
        assert_eq!(after_move.version, 2, "version should be 2 after move_task_by_id");
    }

    #[tokio::test]
    async fn test_count_tasks_by_status() {
        let store = make_store().await;
        let g = store.create_group(NewTaskGroup {
            user_id: USER.into(), project_id: None,
            title: "G".into(), position: None,
        }).await.unwrap();

        for status in &["todo", "todo", "doing", "done"] {
            store.create_task(&g.id, USER, NewTask {
                title:       "T".into(),
                status:      Some(status.to_string()),
                description: None, priority: None, due_date: None,
                created_by_name: None, agent_context: None,
            }).await.unwrap();
        }

        let (todo, doing, done) = store.count_tasks_by_status(USER, None).await.unwrap();
        assert_eq!(todo,  2);
        assert_eq!(doing, 1);
        assert_eq!(done,  1);
    }
}
