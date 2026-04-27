use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

pub struct TasksDb(pub Mutex<Connection>);

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub color: String,
    pub description: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub project_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub priority: String,
    pub status: String,
    pub due_date: Option<String>,
    pub position: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    pub color: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectInput {
    pub name: Option<String>,
    pub color: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub project_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub priority: Option<String>,
    pub status: Option<String>,
    pub due_date: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskInput {
    pub title: Option<String>,
    pub description: Option<String>,
    pub priority: Option<String>,
    pub status: Option<String>,
    pub due_date: Option<String>,
    pub project_id: Option<serde_json::Value>, // null = unassign, string = assign
}

// ---------------------------------------------------------------------------
// DB init
// ---------------------------------------------------------------------------

const INIT_SQL: &str = "
CREATE TABLE IF NOT EXISTS projects (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    color       TEXT NOT NULL DEFAULT '#6366f1',
    description TEXT,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id          TEXT PRIMARY KEY,
    project_id  TEXT REFERENCES projects(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    description TEXT,
    priority    TEXT NOT NULL DEFAULT 'low',
    status      TEXT NOT NULL DEFAULT 'pending',
    due_date    TEXT,
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status  ON tasks(status);
";

pub fn open(path: &std::path::Path) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(path)?;
    conn.execute_batch(INIT_SQL)?;
    Ok(conn)
}

// ---------------------------------------------------------------------------
// Tauri commands — Projects
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_projects(db: tauri::State<TasksDb>) -> Result<Vec<Project>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, color, description, created_at FROM projects ORDER BY created_at ASC")
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                description: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(rows)
}

#[tauri::command]
pub fn create_project(
    db: tauri::State<TasksDb>,
    input: CreateProjectInput,
) -> Result<Project, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono_now();
    let color = input.color.unwrap_or_else(|| "#6366f1".into());

    conn.execute(
        "INSERT INTO projects (id, name, color, description, created_at) VALUES (?1,?2,?3,?4,?5)",
        params![id, input.name, color, input.description, now],
    )
    .map_err(|e| e.to_string())?;

    Ok(Project {
        id,
        name: input.name,
        color,
        description: input.description,
        created_at: now,
    })
}

#[tauri::command]
pub fn update_project(
    db: tauri::State<TasksDb>,
    id: String,
    input: UpdateProjectInput,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;

    if let Some(name) = input.name {
        conn.execute("UPDATE projects SET name=?1 WHERE id=?2", params![name, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(color) = input.color {
        conn.execute("UPDATE projects SET color=?1 WHERE id=?2", params![color, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(desc) = input.description {
        let val: Option<String> = if desc.is_empty() { None } else { Some(desc) };
        conn.execute("UPDATE projects SET description=?1 WHERE id=?2", params![val, id])
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub fn delete_project(db: tauri::State<TasksDb>, id: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM projects WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri commands — Tasks
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_tasks(
    db: tauri::State<TasksDb>,
    project_id: Option<String>,
) -> Result<Vec<Task>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;

    let sql = match &project_id {
        Some(_) => "SELECT id,project_id,title,description,priority,status,due_date,position,created_at,updated_at FROM tasks WHERE project_id=?1 ORDER BY position ASC, created_at ASC",
        None    => "SELECT id,project_id,title,description,priority,status,due_date,position,created_at,updated_at FROM tasks ORDER BY position ASC, created_at ASC",
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;

    let rows = match &project_id {
        Some(pid) => stmt.query_map(params![pid], task_from_row),
        None      => stmt.query_map([], task_from_row),
    }
    .map_err(|e| e.to_string())?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| e.to_string())?;

    Ok(rows)
}

#[tauri::command]
pub fn list_unassigned_tasks(db: tauri::State<TasksDb>) -> Result<Vec<Task>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id,project_id,title,description,priority,status,due_date,position,created_at,updated_at FROM tasks WHERE project_id IS NULL ORDER BY position ASC, created_at ASC")
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], task_from_row)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(rows)
}

#[tauri::command]
pub fn create_task(
    db: tauri::State<TasksDb>,
    input: CreateTaskInput,
) -> Result<Task, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono_now();
    let priority = input.priority.unwrap_or_else(|| "low".into());
    let status = input.status.unwrap_or_else(|| "pending".into());

    let position: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position),0)+1 FROM tasks WHERE status=?1",
            params![status],
            |row| row.get(0),
        )
        .unwrap_or(1);

    conn.execute(
        "INSERT INTO tasks (id,project_id,title,description,priority,status,due_date,position,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
        params![id, input.project_id, input.title, input.description, priority, status, input.due_date, position, now],
    )
    .map_err(|e| e.to_string())?;

    Ok(Task {
        id,
        project_id: input.project_id,
        title: input.title,
        description: input.description,
        priority,
        status,
        due_date: input.due_date,
        position,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub fn update_task(
    db: tauri::State<TasksDb>,
    id: String,
    input: UpdateTaskInput,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let now = chrono_now();

    if let Some(title) = input.title {
        conn.execute("UPDATE tasks SET title=?1, updated_at=?2 WHERE id=?3", params![title, now, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(desc) = input.description {
        let val: Option<String> = if desc.is_empty() { None } else { Some(desc) };
        conn.execute("UPDATE tasks SET description=?1, updated_at=?2 WHERE id=?3", params![val, now, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(priority) = input.priority {
        conn.execute("UPDATE tasks SET priority=?1, updated_at=?2 WHERE id=?3", params![priority, now, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(status) = input.status {
        conn.execute("UPDATE tasks SET status=?1, updated_at=?2 WHERE id=?3", params![status, now, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(due) = input.due_date {
        let val: Option<String> = if due.is_empty() { None } else { Some(due) };
        conn.execute("UPDATE tasks SET due_date=?1, updated_at=?2 WHERE id=?3", params![val, now, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(proj) = input.project_id {
        let val: Option<String> = match proj {
            serde_json::Value::Null => None,
            serde_json::Value::String(s) => Some(s),
            _ => None,
        };
        conn.execute("UPDATE tasks SET project_id=?1, updated_at=?2 WHERE id=?3", params![val, now, id])
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub fn move_task(
    db: tauri::State<TasksDb>,
    id: String,
    status: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let now = chrono_now();

    let position: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position),0)+1 FROM tasks WHERE status=?1",
            params![status],
            |row| row.get(0),
        )
        .unwrap_or(1);

    conn.execute(
        "UPDATE tasks SET status=?1, position=?2, updated_at=?3 WHERE id=?4",
        params![status, position, now, id],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub fn delete_task(db: tauri::State<TasksDb>, id: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tasks WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn task_from_row(row: &rusqlite::Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        priority: row.get(4)?,
        status: row.get(5)?,
        due_date: row.get(6)?,
        position: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn chrono_now() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| {
            let secs = d.as_secs();
            let ms = d.subsec_millis();
            format!("{}.{:03}", secs, ms)
        })
        .unwrap_or_else(|_| "0".into())
}
