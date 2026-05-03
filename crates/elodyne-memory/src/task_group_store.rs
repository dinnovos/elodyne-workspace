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

#[derive(Debug, Serialize, Deserialize, Default)]
struct GroupProperties {
    #[serde(default)]
    position: i64,
    #[serde(default)]
    tasks:    Vec<Task>,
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

    async fn save_properties(&self, group_id: &str, props: &GroupProperties) -> Result<Option<TaskGroup>, MemoryError> {
        let props_val = serde_json::to_value(props)
            .map_err(|e| MemoryError::Storage(format!("serialize props: {e}")))?;

        let mut res = self.db
            .query(
                "UPDATE type::thing('knowledge_node', $id)
                 SET properties = $props, updated_at = time::now()
                 RETURN AFTER"
            )
            .bind(("id",    group_id.to_string()))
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
        let rows: Vec<GroupRow> = if let Some(pid) = project_id {
            let mut res = self.db
                .query(
                    "SELECT * FROM knowledge_node
                     WHERE user_id = $uid AND node_type = 'task_group' AND project_id = $pid
                     ORDER BY properties.position ASC"
                )
                .bind(("uid", user_id.to_string()))
                .bind(("pid", pid.to_string()))
                .await
                .map_err(|e| MemoryError::Storage(format!("task_group list failed: {e}")))?;
            res.take(0).map_err(|e| MemoryError::Storage(format!("task_group list deserialize: {e}")))?
        } else {
            let mut res = self.db
                .query(
                    "SELECT * FROM knowledge_node
                     WHERE user_id = $uid AND node_type = 'task_group'
                     ORDER BY properties.position ASC"
                )
                .bind(("uid", user_id.to_string()))
                .await
                .map_err(|e| MemoryError::Storage(format!("task_group list failed: {e}")))?;
            res.take(0).map_err(|e| MemoryError::Storage(format!("task_group list deserialize: {e}")))?
        };

        Ok(rows.into_iter().map(TaskGroup::from).collect())
    }

    pub async fn get_group(&self, group_id: &str, user_id: &str) -> Result<Option<TaskGroup>, MemoryError> {
        self.fetch_group(group_id, user_id).await
    }

    pub async fn create_group(&self, input: NewTaskGroup) -> Result<TaskGroup, MemoryError> {
        validate_group_title(&input.title)?;

        let id       = Uuid::new_v4().to_string();
        let position = input.position.unwrap_or(0);

        let props     = GroupProperties { position, tasks: vec![] };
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
        validate_task_title(&input.title)?;
        let status = input.status.as_deref().unwrap_or("todo");
        validate_status(status)?;
        if let Some(p) = input.priority.as_deref() { validate_priority(p)?; }
        if let Some(d) = &input.description {
            if d.len() > MAX_DESCRIPTION_LEN {
                return Err(MemoryError::Storage(format!("description exceeds {MAX_DESCRIPTION_LEN} characters")));
            }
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

        let props = GroupProperties { position: group.position, tasks };
        self.save_properties(group_id, &props).await?;

        Ok(task_clone)
    }

    pub async fn get_task(
        &self,
        group_id: &str,
        task_id:  &str,
        user_id:  &str,
    ) -> Result<Option<Task>, MemoryError> {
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
        let props = GroupProperties { position: group.position, tasks };
        self.save_properties(group_id, &props).await?;

        Ok(Some(updated))
    }

    pub async fn delete_task(
        &self,
        group_id: &str,
        task_id:  &str,
        user_id:  &str,
    ) -> Result<bool, MemoryError> {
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

        let props = GroupProperties { position: group.position, tasks };
        self.save_properties(group_id, &props).await?;
        Ok(true)
    }

    // ── Cross-group helpers (used by MCP) ─────────────────────────────────────

    /// List all tasks across groups, optionally filtered. Used by kanban_list_tasks.
    pub async fn list_tasks_flat(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
        status:     Option<&str>,
        priority:   Option<&str>,
        limit:      usize,
    ) -> Result<Vec<FlatTask>, MemoryError> {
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
        let groups = self.list_groups(user_id, None).await?;
        for group in &groups {
            if let Some(task) = group.tasks.iter().find(|t| t.id == task_id) {
                return Ok(Some(task_to_flat(task.clone(), group)));
            }
        }
        Ok(None)
    }

    /// Change the status of a task by its UUID across all groups. Used by kanban_move_task.
    pub async fn move_task_by_id(
        &self,
        task_id:    &str,
        new_status: &str,
        user_id:    &str,
    ) -> Result<Option<FlatTask>, MemoryError> {
        validate_status(new_status)?;

        let groups = self.list_groups(user_id, None).await?;
        for group in groups {
            if let Some(idx) = group.tasks.iter().position(|t| t.id == task_id) {
                let group_id = group.id.clone();
                let mut tasks = group.tasks.clone();
                tasks[idx].status     = new_status.to_string();
                tasks[idx].updated_at = now_iso();

                let updated = tasks[idx].clone();
                let props   = GroupProperties { position: group.position, tasks };
                self.save_properties(&group_id, &props).await?;

                return Ok(Some(task_to_flat(updated, &TaskGroup {
                    id: group_id, ..group
                })));
            }
        }
        Ok(None)
    }

    /// Update a task by its UUID across all groups. Used by kanban_update_task.
    pub async fn update_task_by_id(
        &self,
        task_id: &str,
        user_id: &str,
        patch:   PatchTask,
    ) -> Result<Option<FlatTask>, MemoryError> {
        if let Some(t) = &patch.title  { validate_task_title(t)?; }
        if let Some(s) = &patch.status { validate_status(s)?; }
        if let Some(Some(p)) = &patch.priority { validate_priority(p)?; }

        let groups = self.list_groups(user_id, None).await?;
        for group in groups {
            if let Some(idx) = group.tasks.iter().position(|t| t.id == task_id) {
                let group_id = group.id.clone();
                let mut tasks = group.tasks.clone();

                let task = &mut tasks[idx];
                if let Some(v) = patch.title       { task.title       = v.trim().to_string(); }
                if let Some(v) = patch.description { task.description = v; }
                if let Some(v) = patch.status      { task.status      = v; }
                if let Some(v) = patch.priority    { task.priority    = v; }
                if let Some(v) = patch.due_date    { task.due_date    = v; }
                task.updated_at = now_iso();

                let updated = tasks[idx].clone();
                let props   = GroupProperties { position: group.position, tasks };
                self.save_properties(&group_id, &props).await?;

                return Ok(Some(task_to_flat(updated, &TaskGroup {
                    id: group_id, ..group
                })));
            }
        }
        Ok(None)
    }

    /// Delete a task by its UUID across all groups. Used by kanban_delete_task.
    pub async fn delete_task_by_id(&self, task_id: &str, user_id: &str) -> Result<bool, MemoryError> {
        let groups = self.list_groups(user_id, None).await?;
        for group in groups {
            if group.tasks.iter().any(|t| t.id == task_id) {
                return self.delete_task(&group.id, task_id, user_id).await;
            }
        }
        Ok(false)
    }

    /// Return the first group for the project, or create a "Backlog" group if none exists.
    pub async fn ensure_default_group(
        &self,
        user_id:    &str,
        project_id: &str,
    ) -> Result<TaskGroup, MemoryError> {
        let groups = self.list_groups(user_id, Some(project_id)).await?;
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
}
