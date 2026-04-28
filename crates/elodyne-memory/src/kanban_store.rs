use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;
use surrealdb::sql::Thing;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KanbanProject {
    pub id:          String,
    pub user_id:     String,
    pub name:        String,
    pub color:       String,
    pub description: Option<String>,
    pub path:        Option<String>,
    pub created_at:  String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewKanbanProject {
    pub user_id:     String,
    pub name:        String,
    pub color:       Option<String>,
    pub description: Option<String>,
    pub path:        Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PatchKanbanProject {
    pub name:        Option<String>,
    pub color:       Option<String>,
    pub description: Option<String>,
    /// None = don't change; Some(None) = clear; Some(Some(p)) = set to p
    pub path:        Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KanbanTask {
    pub id:            String,
    pub user_id:       String,
    pub project_id:    Option<String>,
    pub title:         String,
    pub description:   Option<String>,
    pub priority:      Option<String>,
    pub status:        String,
    pub due_date:      Option<String>,
    pub position:      i64,
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
    pub created_at:      String,
    pub updated_at:      String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewKanbanTask {
    pub user_id:         String,
    pub project_id:      Option<String>,
    pub title:           String,
    pub description:     Option<String>,
    pub priority:        Option<String>,
    pub status:          Option<String>,
    pub due_date:        Option<String>,
    pub created_by:      Option<String>,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PatchKanbanTask {
    pub title:       Option<String>,
    pub description: Option<Option<String>>,
    pub priority:    Option<Option<String>>,
    pub status:      Option<String>,
    pub due_date:    Option<Option<String>>,
    pub project_id:  Option<Option<String>>,
}

// ---------------------------------------------------------------------------
// Internal row shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ProjectRow {
    id:          Thing,
    user_id:     String,
    name:        String,
    color:       String,
    description: Option<String>,
    path:        Option<String>,
    created_at:  SurrealDatetime,
}

impl From<ProjectRow> for KanbanProject {
    fn from(r: ProjectRow) -> Self {
        Self {
            id:          r.id.id.to_string().trim_matches('`').to_string(),
            user_id:     r.user_id,
            name:        r.name,
            color:       r.color,
            description: r.description,
            path:        r.path,
            created_at:  r.created_at.0.to_rfc3339(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct TaskRow {
    id:            Thing,
    user_id:       String,
    project_id:    Option<String>,
    title:         String,
    description:   Option<String>,
    priority:      Option<String>,
    status:        String,
    due_date:      Option<String>,
    position:      i64,
    created_by:      Option<String>,
    #[serde(default)]
    created_by_name: Option<String>,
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
            description:     r.description,
            priority:        r.priority,
            status:          r.status,
            due_date:        r.due_date,
            position:        r.position,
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

pub struct KanbanStore {
    db: SurrealDb,
}

impl KanbanStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    // ── Projects ─────────────────────────────────────────────────────────────

    pub async fn list_projects(&self, user_id: &str) -> Result<Vec<KanbanProject>, MemoryError> {
        let uid = user_id.to_string();
        let mut res = self
            .db
            .query("SELECT * FROM kanban_projects WHERE user_id = $uid ORDER BY created_at ASC")
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_projects list failed: {e}")))?;

        let rows: Vec<ProjectRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_projects deserialize failed: {e}")))?;

        Ok(rows.into_iter().map(KanbanProject::from).collect())
    }

    pub async fn create_project(&self, input: NewKanbanProject) -> Result<KanbanProject, MemoryError> {
        let id    = new_id();
        let color = input.color.unwrap_or_else(|| "#6366f1".to_string());

        let mut res = self
            .db
            .query(
                "CREATE kanban_projects CONTENT {
                    id:          type::thing('kanban_projects', $id),
                    user_id:     $user_id,
                    name:        $name,
                    color:       $color,
                    description: $description,
                    path:        $path,
                    created_at:  time::now()
                } RETURN *",
            )
            .bind(("id",          id))
            .bind(("user_id",     input.user_id))
            .bind(("name",        input.name))
            .bind(("color",       color))
            .bind(("description", input.description))
            .bind(("path",        input.path))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_projects create failed: {e}")))?;

        let rows: Vec<ProjectRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_projects create deserialize failed: {e}")))?;

        rows.into_iter()
            .next()
            .map(KanbanProject::from)
            .ok_or_else(|| MemoryError::Storage("kanban_projects create returned no row".into()))
    }

    pub async fn update_project(&self, id: &str, patch: PatchKanbanProject) -> Result<(), MemoryError> {
        let mut sets: Vec<String> = Vec::new();
        let rid = id.to_string();

        if patch.name.is_some()        { sets.push("name = $name".to_string()); }
        if patch.color.is_some()       { sets.push("color = $color".to_string()); }
        if patch.description.is_some() { sets.push("description = $description".to_string()); }
        if patch.path.is_some()        { sets.push("path = $path".to_string()); }

        if sets.is_empty() { return Ok(()); }

        let sql = format!(
            "UPDATE type::thing('kanban_projects', $id) SET {}",
            sets.join(", ")
        );

        let mut q = self.db.query(sql).bind(("id", rid));
        if let Some(v) = patch.name        { q = q.bind(("name",        v)); }
        if let Some(v) = patch.color       { q = q.bind(("color",       v)); }
        if let Some(v) = patch.description { q = q.bind(("description", v)); }
        if let Some(v) = patch.path        { q = q.bind(("path",        v)); }

        q.await
            .map_err(|e| MemoryError::Storage(format!("kanban_projects update failed: {e}")))?;

        Ok(())
    }

    pub async fn delete_project(&self, id: &str) -> Result<(), MemoryError> {
        let rid = id.to_string();
        self.db
            .query("UPDATE kanban_tasks SET project_id = NONE WHERE project_id = $pid")
            .bind(("pid", rid.clone()))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks unlink failed: {e}")))?;

        self.db
            .query("DELETE type::thing('kanban_projects', $id)")
            .bind(("id", rid))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_projects delete failed: {e}")))?;

        Ok(())
    }

    // ── Tasks ─────────────────────────────────────────────────────────────────

    pub async fn list_tasks(&self, user_id: &str) -> Result<Vec<KanbanTask>, MemoryError> {
        let uid = user_id.to_string();
        let mut res = self
            .db
            .query("SELECT * FROM kanban_tasks WHERE user_id = $uid ORDER BY status, position ASC")
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks list failed: {e}")))?;

        let rows: Vec<TaskRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks deserialize failed: {e}")))?;

        Ok(rows.into_iter().map(KanbanTask::from).collect())
    }

    /// Filtered task listing used by MCP tools.
    pub async fn list_tasks_filtered(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
        status:     Option<&str>,
        priority:   Option<&str>,
        limit:      Option<usize>,
    ) -> Result<Vec<KanbanTask>, MemoryError> {
        let mut conditions = vec!["user_id = $uid".to_string()];

        if project_id.is_some() { conditions.push("project_id = $project_id".to_string()); }
        if status.is_some()     { conditions.push("status = $status".to_string()); }
        if priority.is_some()   { conditions.push("priority = $priority".to_string()); }

        let limit_clause = limit.map(|l| format!(" LIMIT {l}")).unwrap_or_default();
        let sql = format!(
            "SELECT * FROM kanban_tasks WHERE {} ORDER BY status, position ASC{}",
            conditions.join(" AND "),
            limit_clause
        );

        let mut q = self.db.query(sql).bind(("uid", user_id.to_string()));
        if let Some(v) = project_id { q = q.bind(("project_id", v.to_string())); }
        if let Some(v) = status     { q = q.bind(("status",     v.to_string())); }
        if let Some(v) = priority   { q = q.bind(("priority",   v.to_string())); }

        let mut res = q
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks filtered list failed: {e}")))?;

        let rows: Vec<TaskRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks filtered deserialize failed: {e}")))?;

        Ok(rows.into_iter().map(KanbanTask::from).collect())
    }

    pub async fn get_task(&self, id: &str, user_id: &str) -> Result<KanbanTask, MemoryError> {
        let rid = id.to_string();
        let uid = user_id.to_string();
        let mut res = self
            .db
            .query("SELECT * FROM type::thing('kanban_tasks', $id) WHERE user_id = $uid")
            .bind(("id",  rid))
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks get failed: {e}")))?;

        let rows: Vec<TaskRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks get deserialize failed: {e}")))?;

        rows.into_iter()
            .next()
            .map(KanbanTask::from)
            .ok_or_else(|| MemoryError::Storage(format!("task '{id}' not found")))
    }

    pub async fn create_task(&self, input: NewKanbanTask) -> Result<KanbanTask, MemoryError> {
        let id     = new_id();
        let status = input.status.unwrap_or_else(|| "todo".to_string());

        let pos_uid    = input.user_id.clone();
        let pos_status = status.clone();
        let mut pos_res = self
            .db
            .query("SELECT count() as cnt FROM kanban_tasks WHERE user_id = $uid AND status = $st GROUP ALL")
            .bind(("uid", pos_uid))
            .bind(("st",  pos_status))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks position query failed: {e}")))?;

        #[derive(Deserialize)]
        struct CountRow { cnt: i64 }
        let counts: Vec<CountRow> = pos_res.take(0).unwrap_or_default();
        let position = counts.first().map(|r| r.cnt).unwrap_or(0);

        let created_by = input.created_by.unwrap_or_else(|| "user".to_string());

        let mut res = self
            .db
            .query(
                "CREATE kanban_tasks CONTENT {
                    id:              type::thing('kanban_tasks', $id),
                    user_id:         $user_id,
                    project_id:      $project_id,
                    title:           $title,
                    description:     $description,
                    priority:        $priority,
                    status:          $status,
                    due_date:        $due_date,
                    position:        $position,
                    created_by:      $created_by,
                    created_by_name: $created_by_name,
                    agent_context:   $agent_context,
                    created_at:      time::now(),
                    updated_at:      time::now()
                } RETURN *",
            )
            .bind(("id",              id))
            .bind(("user_id",         input.user_id))
            .bind(("project_id",      input.project_id))
            .bind(("title",           input.title))
            .bind(("description",     input.description))
            .bind(("priority",        input.priority))
            .bind(("status",          status))
            .bind(("due_date",        input.due_date))
            .bind(("position",        position))
            .bind(("created_by",      created_by))
            .bind(("created_by_name", input.created_by_name))
            .bind(("agent_context",   input.agent_context))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks create failed: {e}")))?;

        let rows: Vec<TaskRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks create deserialize failed: {e}")))?;

        rows.into_iter()
            .next()
            .map(KanbanTask::from)
            .ok_or_else(|| MemoryError::Storage("kanban_tasks create returned no row".into()))
    }

    pub async fn update_task(&self, id: &str, patch: PatchKanbanTask) -> Result<KanbanTask, MemoryError> {
        let rid = id.to_string();
        let mut sets: Vec<String> = vec!["updated_at = time::now()".to_string()];

        if patch.title.is_some()       { sets.push("title = $title".to_string()); }
        if patch.description.is_some() { sets.push("description = $description".to_string()); }
        if patch.priority.is_some()    { sets.push("priority = $priority".to_string()); }
        if patch.status.is_some()      { sets.push("status = $status".to_string()); }
        if patch.due_date.is_some()    { sets.push("due_date = $due_date".to_string()); }
        if patch.project_id.is_some()  { sets.push("project_id = $project_id".to_string()); }

        let sql = format!(
            "UPDATE type::thing('kanban_tasks', $id) SET {} RETURN *",
            sets.join(", ")
        );

        let mut q = self.db.query(sql).bind(("id", rid));
        if let Some(v) = patch.title       { q = q.bind(("title",       v)); }
        if let Some(v) = patch.description { q = q.bind(("description", v)); }
        if let Some(v) = patch.priority    { q = q.bind(("priority",    v)); }
        if let Some(v) = patch.status      { q = q.bind(("status",      v)); }
        if let Some(v) = patch.due_date    { q = q.bind(("due_date",    v)); }
        if let Some(v) = patch.project_id  { q = q.bind(("project_id",  v)); }

        let mut res = q
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks update failed: {e}")))?;

        let rows: Vec<TaskRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks update deserialize failed: {e}")))?;

        rows.into_iter()
            .next()
            .map(KanbanTask::from)
            .ok_or_else(|| MemoryError::Storage("kanban_tasks update returned no row".into()))
    }

    pub async fn move_task(&self, id: &str, status: &str) -> Result<KanbanTask, MemoryError> {
        let rid = id.to_string();
        let st  = status.to_string();

        let mut uid_res = self
            .db
            .query("SELECT user_id FROM type::thing('kanban_tasks', $id)")
            .bind(("id", rid.clone()))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks move get user failed: {e}")))?;

        #[derive(Deserialize)]
        struct UidRow { user_id: String }
        let uid_rows: Vec<UidRow> = uid_res.take(0).unwrap_or_default();
        let user_id = uid_rows.into_iter().next()
            .ok_or_else(|| MemoryError::Storage("kanban_tasks move: task not found".into()))?
            .user_id;

        let mut pos_res = self
            .db
            .query("SELECT count() as cnt FROM kanban_tasks WHERE user_id = $uid AND status = $st GROUP ALL")
            .bind(("uid", user_id))
            .bind(("st",  st.clone()))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks move position query failed: {e}")))?;

        #[derive(Deserialize)]
        struct CountRow { cnt: i64 }
        let counts: Vec<CountRow> = pos_res.take(0).unwrap_or_default();
        let position = counts.first().map(|r| r.cnt).unwrap_or(0);

        let mut res = self
            .db
            .query("UPDATE type::thing('kanban_tasks', $id) SET status = $status, position = $position, updated_at = time::now() RETURN *")
            .bind(("id",       rid))
            .bind(("status",   st))
            .bind(("position", position))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks move failed: {e}")))?;

        let rows: Vec<TaskRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks move deserialize failed: {e}")))?;

        rows.into_iter()
            .next()
            .map(KanbanTask::from)
            .ok_or_else(|| MemoryError::Storage("kanban_tasks move returned no row".into()))
    }

    /// Set positions for a list of task IDs in a single transaction (avoids N+1 queries).
    ///
    /// `id` must be a valid UUID (hex digits + hyphens only).
    /// `status` must be one of "todo" / "doing" / "done".
    /// Both are validated before any SQL is constructed to prevent injection.
    pub async fn reorder_tasks(&self, items: &[(String, i64, String)]) -> Result<(), MemoryError> {
        if items.is_empty() { return Ok(()); }

        const VALID_STATUSES: &[&str] = &["todo", "doing", "done"];

        for (id, _position, status) in items {
            if !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
                return Err(MemoryError::Storage(format!("invalid task id: {id}")));
            }
            if !VALID_STATUSES.contains(&status.as_str()) {
                return Err(MemoryError::Storage(format!("invalid status value: {status}")));
            }
        }

        let mut sql = String::from("BEGIN TRANSACTION;\n");
        for (id, position, status) in items {
            // id: UUID chars only (validated above) — safe to interpolate
            // position: i64 — numeric, no injection possible
            // status: whitelisted enum value (validated above) — safe to interpolate
            sql.push_str(&format!(
                "UPDATE type::thing('kanban_tasks', '{id}') \
                 SET position = {position}, status = '{status}', updated_at = time::now();\n"
            ));
        }
        sql.push_str("COMMIT TRANSACTION;");

        self.db
            .query(sql)
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks reorder failed: {e}")))?;

        Ok(())
    }

    pub async fn delete_task(&self, id: &str) -> Result<(), MemoryError> {
        let rid = id.to_string();
        self.db
            .query("DELETE type::thing('kanban_tasks', $id)")
            .bind(("id", rid))
            .await
            .map_err(|e| MemoryError::Storage(format!("kanban_tasks delete failed: {e}")))?;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
