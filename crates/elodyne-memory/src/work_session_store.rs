// WorkSessionStore — agent work sessions with tool call logs.
//
// Two levels:
//   WorkSession     — the whole session (SessionStart → SessionEnd/TTL)
//   WorkSessionLog  — one per tool call (PostToolUse, filtered to Edit/Write/Bash/mcp)

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkSession {
    pub id:               String,
    pub user_id:          String,
    pub project_id:       Option<String>,
    pub agent_name:       String,
    /// External session_id sent by the hook (Claude Code, Gemini, Cursor).
    pub agent_session_id: Option<String>,
    /// Exact model identifier, e.g. "claude-sonnet-4-6" (sent by the agent hook).
    pub agent_model:      Option<String>,
    /// "in_progress" | "completed" | "timed_out"
    pub status:           String,
    /// Optional final summary written by the agent via session_save.
    pub summary:          Option<String>,
    pub created_at:       String,
    pub last_activity_at: String,
    pub completed_at:     Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewWorkSession {
    pub user_id:          String,
    pub project_id:       Option<String>,
    pub agent_name:       String,
    pub agent_session_id: Option<String>,
    /// Exact model identifier, e.g. "claude-sonnet-4-6". Optional — not all agents send it.
    pub agent_model:      Option<String>,
    /// Optional initial summary (kept for compatibility with manual session creation).
    pub summary:          Option<String>,
}

#[derive(Debug, Default, Clone)]
pub struct SessionFilter {
    pub project_id: Option<String>,
    pub status:     Option<String>,
    pub limit:      Option<usize>,
}

/// One tool call event within a session (filtered: Edit, Write, Bash, mcp_*).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkSessionLog {
    pub id:            String,
    pub session_id:    String,
    pub user_id:       String,
    pub tool_name:     String,
    pub file_path:     Option<String>,
    pub command:       Option<String>,
    /// Consecutive edits to the same file are collapsed — count reflects how many.
    pub count:         i64,
    /// Shell exit code (Bash/run_shell_command). 0 = success, non-zero = failure.
    pub exit_code:     Option<i32>,
    /// How long the tool took in milliseconds (sent by hook runtimes that expose it).
    pub duration_ms:   Option<i64>,
    /// Error message extracted from tool_response when the tool failed.
    pub error_message: Option<String>,
    pub created_at:    String,
}

#[derive(Debug, Clone)]
pub struct NewWorkSessionLog {
    pub session_id:    String,
    pub user_id:       String,
    pub tool_name:     String,
    pub file_path:     Option<String>,
    pub command:       Option<String>,
    /// Shell exit code, if available.
    pub exit_code:     Option<i32>,
    /// Execution time in milliseconds, if sent by the hook runtime.
    pub duration_ms:   Option<i64>,
    /// Error description when the tool response indicates failure.
    pub error_message: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal row shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct SessionRow {
    id:               Thing,
    user_id:          String,
    project_id:       Option<String>,
    agent_name:       String,
    agent_session_id: Option<String>,
    agent_model:      Option<String>,
    status:           String,
    summary:          Option<String>,
    created_at:       SurrealDatetime,
    last_activity_at: SurrealDatetime,
    completed_at:     Option<SurrealDatetime>,
}

impl From<SessionRow> for WorkSession {
    fn from(r: SessionRow) -> Self {
        Self {
            id:               r.id.id.to_string().trim_matches('`').to_string(),
            user_id:          r.user_id,
            project_id:       r.project_id,
            agent_name:       r.agent_name,
            agent_session_id: r.agent_session_id,
            agent_model:      r.agent_model,
            status:           r.status,
            summary:          r.summary,
            created_at:       r.created_at.0.to_rfc3339(),
            last_activity_at: r.last_activity_at.0.to_rfc3339(),
            completed_at:     r.completed_at.map(|d| d.0.to_rfc3339()),
        }
    }
}

#[derive(Debug, Deserialize)]
struct LogRow {
    id:            Thing,
    session_id:    String,
    user_id:       String,
    tool_name:     String,
    file_path:     Option<String>,
    command:       Option<String>,
    count:         i64,
    exit_code:     Option<i64>,   // SurrealDB int deserializes as i64
    duration_ms:   Option<i64>,
    error_message: Option<String>,
    created_at:    SurrealDatetime,
}

impl From<LogRow> for WorkSessionLog {
    fn from(r: LogRow) -> Self {
        Self {
            id:            r.id.id.to_string().trim_matches('`').to_string(),
            session_id:    r.session_id,
            user_id:       r.user_id,
            tool_name:     r.tool_name,
            file_path:     r.file_path,
            command:       r.command,
            count:         r.count,
            exit_code:     r.exit_code.map(|v| v as i32),
            duration_ms:   r.duration_ms,
            error_message: r.error_message,
            created_at:    r.created_at.0.to_rfc3339(),
        }
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct WorkSessionStore {
    db: SurrealDb,
}

impl WorkSessionStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    // ── WorkSession ──────────────────────────────────────────────────────────

    pub async fn create(&self, input: NewWorkSession) -> Result<WorkSession, MemoryError> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut res = self.db
            .query(
                "CREATE work_sessions CONTENT {
                    id:               type::thing('work_sessions', $id),
                    user_id:          $user_id,
                    project_id:       $project_id,
                    agent_name:       $agent_name,
                    agent_session_id: $agent_session_id,
                    agent_model:      $agent_model,
                    status:           'in_progress',
                    summary:          $summary,
                    created_at:       time::now(),
                    last_activity_at: time::now()
                } RETURN *",
            )
            .bind(("id",               id))
            .bind(("user_id",          input.user_id))
            .bind(("project_id",       input.project_id))
            .bind(("agent_name",       input.agent_name))
            .bind(("agent_session_id", input.agent_session_id))
            .bind(("agent_model",      input.agent_model))
            .bind(("summary",          input.summary))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_sessions create failed: {e}")))?;

        let rows: Vec<SessionRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("work_sessions create deserialize: {e}")))?;

        rows.into_iter().next().map(WorkSession::from)
            .ok_or_else(|| MemoryError::Storage("work_sessions create returned no row".into()))
    }

    pub async fn get(&self, id: &str, user_id: &str) -> Result<Option<WorkSession>, MemoryError> {
        let mut res = self.db
            .query("SELECT * FROM type::thing('work_sessions', $id) WHERE user_id = $uid")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_sessions get failed: {e}")))?;

        let rows: Vec<SessionRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("work_sessions get deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(WorkSession::from))
    }

    /// Find the active in_progress session for a given external agent session_id.
    pub async fn get_by_agent_session_id(
        &self,
        agent_session_id: &str,
        user_id: &str,
    ) -> Result<Option<WorkSession>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * FROM work_sessions
                 WHERE agent_session_id = $sid AND user_id = $uid AND status = 'in_progress'
                 ORDER BY created_at DESC LIMIT 1",
            )
            .bind(("sid", agent_session_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_sessions get_by_agent_session_id failed: {e}")))?;

        let rows: Vec<SessionRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("work_sessions get_by_agent_session_id deserialize: {e}")))?;

        Ok(rows.into_iter().next().map(WorkSession::from))
    }

    pub async fn list(&self, user_id: &str, filter: SessionFilter) -> Result<Vec<WorkSession>, MemoryError> {
        let mut conditions = vec!["user_id = $uid".to_string()];
        if filter.project_id.is_some() {
            conditions.push("project_id = $project_id".to_string());
        }
        if filter.status.is_some() {
            conditions.push("status = $status".to_string());
        }
        let limit = filter.limit.map(|l| l.min(1000)).unwrap_or(100);
        let sql = format!(
            "SELECT * FROM work_sessions WHERE {} ORDER BY created_at DESC LIMIT {}",
            conditions.join(" AND "),
            limit
        );

        let mut q = self.db.query(sql).bind(("uid", user_id.to_string()));
        if let Some(pid) = filter.project_id {
            q = q.bind(("project_id", pid));
        }
        if let Some(st) = filter.status {
            q = q.bind(("status", st));
        }

        let mut res = q.await
            .map_err(|e| MemoryError::Storage(format!("work_sessions list failed: {e}")))?;

        let rows: Vec<SessionRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("work_sessions list deserialize: {e}")))?;

        Ok(rows.into_iter().map(WorkSession::from).collect())
    }

    /// Update last_activity_at to prevent TTL expiry.
    /// Debounced: only writes to DB if the last activity was more than 30s ago.
    pub async fn touch(&self, id: &str, user_id: &str) -> Result<(), MemoryError> {
        self.db
            .query(
                "UPDATE type::thing('work_sessions', $id)
                 SET last_activity_at = time::now()
                 WHERE user_id = $uid AND last_activity_at < time::now() - 30s",
            )
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_sessions touch failed: {e}")))?;
        Ok(())
    }

    /// Close a session with a final status and optional summary.
    pub async fn complete(
        &self,
        id: &str,
        user_id: &str,
        status: &str,
        summary: Option<&str>,
    ) -> Result<(), MemoryError> {
        let sql = if summary.is_some() {
            "UPDATE type::thing('work_sessions', $id)
             SET status = $status, completed_at = time::now(), summary = $summary
             WHERE user_id = $uid"
        } else {
            "UPDATE type::thing('work_sessions', $id)
             SET status = $status, completed_at = time::now()
             WHERE user_id = $uid"
        };
        let mut q = self.db.query(sql)
            .bind(("id",     id.to_string()))
            .bind(("uid",    user_id.to_string()))
            .bind(("status", status.to_string()));
        if let Some(s) = summary {
            q = q.bind(("summary", s.to_string()));
        }
        q.await.map_err(|e| MemoryError::Storage(format!("work_sessions complete failed: {e}")))?;
        Ok(())
    }

    /// Close all sessions inactive for more than `inactivity_minutes`.
    /// Runs globally (all users) — intended for the background TTL job.
    pub async fn expire_inactive(&self, inactivity_minutes: u32) -> Result<usize, MemoryError> {
        // inactivity_minutes is u32, so "{n}m" can only produce digits + 'm' — safe to inline.
        // SurrealDB duration literals: 30m, 1h, etc.
        let duration = format!("{inactivity_minutes}m");
        let sql = format!(
            "UPDATE work_sessions
             SET status = 'timed_out', completed_at = time::now()
             WHERE status = 'in_progress'
               AND last_activity_at < time::now() - {duration}
             RETURN BEFORE"
        );
        let mut res = self.db
            .query(sql)
            .await
            .map_err(|e| MemoryError::Storage(format!("work_sessions expire_inactive failed: {e}")))?;

        let rows: Vec<serde_json::Value> = res.take(0).unwrap_or_default();
        Ok(rows.len())
    }

    pub async fn delete(&self, id: &str, user_id: &str) -> Result<bool, MemoryError> {
        let mut res = self.db
            .query("DELETE type::thing('work_sessions', $id) WHERE user_id = $uid RETURN BEFORE")
            .bind(("id",  id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_sessions delete failed: {e}")))?;
        let rows: Vec<SessionRow> = res.take(0).unwrap_or_default();
        Ok(!rows.is_empty())
    }

    // ── WorkSessionLog ───────────────────────────────────────────────────────

    /// Add a tool call log entry. Consecutive edits to the same file within
    /// the last 60 seconds are collapsed into a single entry (count incremented).
    pub async fn add_log(&self, input: NewWorkSessionLog) -> Result<(), MemoryError> {
        if matches!(input.tool_name.as_str(), "Edit" | "Write") {
            if let Some(fp) = &input.file_path {
                let grouped = self
                    .try_increment_log(&input.session_id, &input.user_id, &input.tool_name, fp)
                    .await?;
                if grouped {
                    return Ok(());
                }
            }
        }

        let id = uuid::Uuid::new_v4().to_string();
        self.db
            .query(
                "CREATE work_session_logs CONTENT {
                    id:            type::thing('work_session_logs', $id),
                    session_id:    $session_id,
                    user_id:       $user_id,
                    tool_name:     $tool_name,
                    file_path:     $file_path,
                    command:       $command,
                    count:         1,
                    exit_code:     $exit_code,
                    duration_ms:   $duration_ms,
                    error_message: $error_message,
                    created_at:    time::now()
                } RETURN *",
            )
            .bind(("id",            id))
            .bind(("session_id",    input.session_id))
            .bind(("user_id",       input.user_id))
            .bind(("tool_name",     input.tool_name))
            .bind(("file_path",     input.file_path))
            .bind(("command",       input.command))
            .bind(("exit_code",     input.exit_code))
            .bind(("duration_ms",   input.duration_ms))
            .bind(("error_message", input.error_message))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_session_logs add failed: {e}")))?;

        Ok(())
    }

    async fn try_increment_log(
        &self,
        session_id: &str,
        user_id: &str,
        tool_name: &str,
        file_path: &str,
    ) -> Result<bool, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT id FROM work_session_logs
                 WHERE session_id = $sid AND user_id = $uid
                   AND tool_name = $tool AND file_path = $fp
                   AND created_at > time::now() - 60s
                 ORDER BY created_at DESC LIMIT 1",
            )
            .bind(("sid",  session_id.to_string()))
            .bind(("uid",  user_id.to_string()))
            .bind(("tool", tool_name.to_string()))
            .bind(("fp",   file_path.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_session_logs try_increment check failed: {e}")))?;

        #[derive(Deserialize)]
        struct IdRow { id: Thing }
        let rows: Vec<IdRow> = res.take(0).unwrap_or_default();

        if let Some(row) = rows.into_iter().next() {
            let log_id = row.id.id.to_string().trim_matches('`').to_string();
            self.db
                .query("UPDATE type::thing('work_session_logs', $id) SET count += 1")
                .bind(("id", log_id))
                .await
                .map_err(|e| MemoryError::Storage(format!("work_session_logs increment failed: {e}")))?;
            return Ok(true);
        }

        Ok(false)
    }

    pub async fn list_logs(
        &self,
        session_id: &str,
        user_id: &str,
    ) -> Result<Vec<WorkSessionLog>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * FROM work_session_logs
                 WHERE session_id = $sid AND user_id = $uid
                 ORDER BY created_at ASC
                 LIMIT 1000",
            )
            .bind(("sid", session_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_session_logs list failed: {e}")))?;

        let rows: Vec<LogRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("work_session_logs list deserialize: {e}")))?;

        Ok(rows.into_iter().map(WorkSessionLog::from).collect())
    }

    /// Delete all work_session_logs for sessions belonging to a project.
    /// Called by ProjectStore::delete() before deleting the work_sessions themselves.
    pub async fn delete_logs_by_project(&self, project_id: &str) -> Result<(), MemoryError> {
        self.db
            .query(
                "DELETE FROM work_session_logs
                 WHERE session_id IN (
                     SELECT VALUE meta::id(id) FROM work_sessions WHERE project_id = $pid
                 )",
            )
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("work_session_logs delete_by_project failed: {e}")))?;
        Ok(())
    }
}
