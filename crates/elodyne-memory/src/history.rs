// Conversation history backed by `SQLite` (Layer 1: Working Memory).
//
// Stores all conversation messages per session with full text content,
// token counts, and optional tool invocation metadata. Uses WAL mode
// for safe concurrent access.

use std::path::Path;

use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{SqliteDb, map_sql, parse_timestamp};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// Maximum number of characters kept in a session preview.
const PREVIEW_MAX_CHARS: usize = 100;

/// Allowed values for the `role` field in a conversation message.
const VALID_ROLES: [&str; 3] = ["user", "assistant", "tool"];

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

/// A single conversation message stored in `SQLite`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    /// Unique identifier (UUID v4).
    pub id: String,

    /// Session this message belongs to.
    pub session_id: String,

    /// Message sender: `"user"`, `"assistant"`, or `"tool"`.
    pub role: String,

    /// Full text content of the message.
    pub content: String,

    /// Tool name, if this message represents a tool invocation.
    pub tool_name: Option<String>,

    /// Serialized tool arguments (JSON), if applicable.
    pub tool_args: Option<String>,

    /// Token count for this message (prompt + completion).
    pub tokens: u32,

    /// When this message was created.
    pub created_at: DateTime<Utc>,

    /// ID of the span that processed this message. NULL = unprocessed.
    pub span_id: Option<String>,

    /// User identity associated with this message's session.
    pub user_id: Option<String>,
}

/// A session that has messages not yet processed by the span orchestrator.
/// Used to recover pending spans after a server restart.
#[derive(Debug, Clone)]
pub struct UnprocessedSession {
    pub session_id: String,
    pub user_id: Option<String>,
    pub messages: Vec<Message>,
}

/// Optional tool invocation metadata attached to a message.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolInfo {
    /// Name of the tool invoked.
    pub name: String,

    /// Arbitrary JSON arguments passed to the tool.
    pub args: serde_json::Value,
}

/// Aggregated metadata for a conversation session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    /// Session identifier.
    pub session_id: String,

    /// Total number of messages in the session.
    pub message_count: usize,

    /// Approximate turn count: `(message_count - 1) / 2`.
    pub turn_count: usize,

    /// Timestamp of the most recent message.
    pub last_message_at: DateTime<Utc>,

    /// First [`PREVIEW_MAX_CHARS`] characters of the last message's content.
    pub last_message_preview: String,

    /// Sum of all token counts in the session.
    pub total_tokens: u32,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Truncate a string to at most [`PREVIEW_MAX_CHARS`] characters.
/// Safe for multi-byte UTF-8 content.
fn truncate_preview(s: &str) -> String {
    s.chars().take(PREVIEW_MAX_CHARS).collect()
}

// ---------------------------------------------------------------------------
// ConversationHistory
// ---------------------------------------------------------------------------

/// Schema SQL for the conversations table and its indexes.
const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS conversations (
        id          TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL,
        role        TEXT NOT NULL,
        content     TEXT NOT NULL,
        tool_name   TEXT,
        tool_args   TEXT,
        tokens      INTEGER NOT NULL,
        created_at  TEXT NOT NULL,
        span_id     TEXT,
        user_id     TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_conversation_session_created
        ON conversations(session_id, created_at);
";

/// `SQLite`-backed conversation history for Layer 1 (Working Memory).
///
/// Thread-safe via `Arc<Mutex<Connection>>`. Uses WAL journal mode for
/// concurrent read/write safety. All SQL queries use parameterized
/// statements to prevent injection.
#[derive(Debug, Clone)]
pub struct ConversationHistory {
    db: SqliteDb,
}

impl ConversationHistory {
    /// Open (or create) the `SQLite` database at `db_path` and initialize
    /// the schema. Enables WAL mode for safe concurrent access.
    ///
    /// Returns `MemoryError::Storage` if the path is invalid or
    /// permissions are denied.
    pub fn new(db_path: &Path) -> Result<Self, MemoryError> {
        let db = SqliteDb::open(db_path, SCHEMA_SQL)?;
        // Migrate existing DBs — ignore errors for columns that already exist.
        let conn = db.conn()?;
        let _ = conn.execute("ALTER TABLE conversations ADD COLUMN span_id TEXT", []);
        let _ = conn.execute("ALTER TABLE conversations ADD COLUMN user_id TEXT", []);
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_conversation_span_id ON conversations(span_id)",
            [],
        );
        drop(conn);
        Ok(Self { db })
    }

    /// Save a message to the conversation history.
    ///
    /// Generates a UUID v4 for the message ID and records the current
    /// UTC timestamp. Returns the generated ID.
    ///
    /// `role` must be one of `"user"`, `"assistant"`, or `"tool"`.
    pub fn save_message(
        &self,
        session_id: &str,
        user_id: Option<&str>,
        role: &str,
        content: &str,
        tool_info: Option<&ToolInfo>,
        tokens: u32,
    ) -> Result<String, MemoryError> {
        if !VALID_ROLES.contains(&role) {
            return Err(MemoryError::Storage(format!(
                "invalid role '{role}': must be user, assistant, or tool"
            )));
        }

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();

        let tool_name = tool_info.map(|t| t.name.clone());
        let tool_args = tool_info
            .map(|t| serde_json::to_string(&t.args))
            .transpose()
            .map_err(|e| MemoryError::Storage(e.to_string()))?;

        let conn = self.db.conn()?;

        conn.execute(
            "INSERT INTO conversations (id, session_id, role, content, tool_name, tool_args, tokens, created_at, user_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![id, session_id, role, content, tool_name, tool_args, tokens, now, user_id],
        )
        .map_err(map_sql)?;

        Ok(id)
    }

    /// Mark all unprocessed messages in a session as processed by `span_id`.
    pub fn mark_span_processed(
        &self,
        session_id: &str,
        span_id: &str,
    ) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count = conn
            .execute(
                "UPDATE conversations SET span_id = ?1 WHERE session_id = ?2 AND span_id IS NULL",
                params![span_id, session_id],
            )
            .map_err(map_sql)?;
        Ok(count)
    }

    /// Return all sessions that have messages not yet assigned to a span.
    /// Used at startup to recover spans that were pending when the server crashed.
    pub fn load_unprocessed_sessions(&self) -> Result<Vec<UnprocessedSession>, MemoryError> {
        let conn = self.db.conn()?;

        let mut stmt = conn
            .prepare_cached(
                "SELECT DISTINCT session_id, MAX(user_id) as user_id
             FROM conversations WHERE span_id IS NULL
             GROUP BY session_id",
            )
            .map_err(map_sql)?;

        let pairs: Vec<(String, Option<String>)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(map_sql)?
            .filter_map(|r| r.ok())
            .collect();

        drop(stmt);
        drop(conn);

        let mut result = Vec::new();
        for (session_id, user_id) in pairs {
            let messages = self.load_unprocessed_messages(&session_id)?;
            if !messages.is_empty() {
                result.push(UnprocessedSession {
                    session_id,
                    user_id,
                    messages,
                });
            }
        }
        Ok(result)
    }

    fn load_unprocessed_messages(&self, session_id: &str) -> Result<Vec<Message>, MemoryError> {
        let conn = self.db.conn()?;

        let mut stmt = conn.prepare_cached(
            "SELECT id, session_id, role, content, tool_name, tool_args, tokens, created_at, span_id, user_id
             FROM conversations WHERE session_id = ?1 AND span_id IS NULL
             ORDER BY created_at ASC",
        ).map_err(map_sql)?;

        let rows = stmt
            .query_map(params![session_id], |row| {
                let created_str: String = row.get(7)?;
                Ok((
                    Message {
                        id: row.get(0)?,
                        session_id: row.get(1)?,
                        role: row.get(2)?,
                        content: row.get(3)?,
                        tool_name: row.get(4)?,
                        tool_args: row.get(5)?,
                        tokens: row.get(6)?,
                        created_at: Utc::now(),
                        span_id: row.get(8)?,
                        user_id: row.get(9)?,
                    },
                    created_str,
                ))
            })
            .map_err(map_sql)?;

        let mut messages = Vec::new();
        for row in rows {
            let (mut msg, ts_str) = row.map_err(map_sql)?;
            msg.created_at = parse_timestamp(&ts_str)?;
            messages.push(msg);
        }
        Ok(messages)
    }

    /// Load conversation messages for a session, ordered by `created_at`
    /// ascending (oldest first). Returns at most `limit` messages.
    ///
    /// Returns an empty `Vec` if the session does not exist.
    pub fn load_history(
        &self,
        session_id: &str,
        limit: usize,
    ) -> Result<Vec<Message>, MemoryError> {
        let conn = self.db.conn()?;

        let mut stmt = conn
            .prepare_cached(
                "SELECT id, session_id, role, content, tool_name, tool_args, tokens, created_at, span_id, user_id
                 FROM conversations
                 WHERE session_id = ?1
                 ORDER BY created_at ASC
                 LIMIT ?2",
            )
            .map_err(map_sql)?;

        let rows = stmt
            .query_map(
                params![session_id, i64::try_from(limit).unwrap_or(i64::MAX)],
                |row| {
                    let created_str: String = row.get(7)?;
                    Ok((
                        Message {
                            id: row.get(0)?,
                            session_id: row.get(1)?,
                            role: row.get(2)?,
                            content: row.get(3)?,
                            tool_name: row.get(4)?,
                            tool_args: row.get(5)?,
                            tokens: row.get(6)?,
                            created_at: Utc::now(),
                            span_id: row.get(8)?,
                            user_id: row.get(9)?,
                        },
                        created_str,
                    ))
                },
            )
            .map_err(map_sql)?;

        let mut messages = Vec::with_capacity(limit.min(64));
        for row in rows {
            let (mut msg, ts_str) = row.map_err(map_sql)?;
            msg.created_at = parse_timestamp(&ts_str)?;
            messages.push(msg);
        }

        Ok(messages)
    }

    /// Delete all messages belonging to a session.
    ///
    /// Returns the number of deleted rows. Returns 0 for nonexistent
    /// sessions (not an error).
    pub fn delete_all(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count = conn
            .execute("DELETE FROM conversations", [])
            .map_err(map_sql)?;
        Ok(count)
    }

    pub fn delete_session(&self, session_id: &str) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;

        let count = conn
            .execute(
                "DELETE FROM conversations WHERE session_id = ?1",
                params![session_id],
            )
            .map_err(map_sql)?;

        Ok(count)
    }

    /// List all sessions with aggregated metadata, ordered by most
    /// recent activity first.
    /// Return recent messages across all sessions, ordered by creation time descending.
    pub fn list_recent_messages(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<(Vec<Message>, usize), MemoryError> {
        let conn = self.db.conn()?;

        let total: usize = conn
            .query_row("SELECT COUNT(*) FROM conversations", [], |r| r.get(0))
            .map_err(map_sql)?;

        let mut stmt = conn
            .prepare_cached(
                "SELECT id, session_id, role, content, tool_name, tool_args, tokens, created_at, span_id, user_id
                 FROM conversations
                 ORDER BY created_at DESC
                 LIMIT ?1 OFFSET ?2",
            )
            .map_err(map_sql)?;

        let rows = stmt
            .query_map(
                params![
                    i64::try_from(limit).unwrap_or(100),
                    i64::try_from(offset).unwrap_or(0)
                ],
                |row| {
                    let created_str: String = row.get(7)?;
                    Ok((
                        Message {
                            id: row.get(0)?,
                            session_id: row.get(1)?,
                            role: row.get(2)?,
                            content: row.get(3)?,
                            tool_name: row.get(4)?,
                            tool_args: row.get(5)?,
                            tokens: row.get(6)?,
                            created_at: Utc::now(),
                            span_id: row.get(8)?,
                            user_id: row.get(9)?,
                        },
                        created_str,
                    ))
                },
            )
            .map_err(map_sql)?;

        let mut messages = Vec::with_capacity(limit.min(100));
        for row in rows {
            let (mut msg, ts_str) = row.map_err(map_sql)?;
            msg.created_at = parse_timestamp(&ts_str)?;
            messages.push(msg);
        }

        Ok((messages, total))
    }

    pub fn list_sessions(&self) -> Result<Vec<SessionInfo>, MemoryError> {
        let conn = self.db.conn()?;

        let mut stmt = conn
            .prepare_cached(
                "WITH last_msg AS (
                    SELECT session_id, content,
                           ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC) AS rn
                    FROM conversations
                )
                SELECT
                    c.session_id,
                    COUNT(*) AS message_count,
                    MAX(c.created_at) AS last_message_at,
                    SUM(c.tokens) AS total_tokens,
                    lm.content AS last_content
                FROM conversations c
                JOIN last_msg lm ON lm.session_id = c.session_id AND lm.rn = 1
                GROUP BY c.session_id
                ORDER BY last_message_at DESC",
            )
            .map_err(map_sql)?;

        let rows = stmt
            .query_map([], |row| {
                let message_count: usize = row.get(1)?;
                let last_str: String = row.get(2)?;
                let total_tokens: u32 = row.get(3)?;
                let last_content: String = row.get(4)?;

                Ok((
                    message_count,
                    last_str,
                    total_tokens,
                    last_content,
                    row.get::<_, String>(0)?,
                ))
            })
            .map_err(map_sql)?;

        let mut sessions = Vec::new();
        for row in rows {
            let (message_count, ts_str, total_tokens, last_content, session_id) =
                row.map_err(map_sql)?;
            let last_message_at = parse_timestamp(&ts_str)?;
            let turn_count = message_count.saturating_sub(1) / 2;

            sessions.push(SessionInfo {
                session_id,
                message_count,
                turn_count,
                last_message_at,
                last_message_preview: truncate_preview(&last_content),
                total_tokens,
            });
        }

        Ok(sessions)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    fn make_db() -> (tempfile::TempDir, ConversationHistory) {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        let history = ConversationHistory::new(&db_path).unwrap();
        (dir, history)
    }

    #[test]
    fn save_and_load_roundtrip() {
        let (_dir, db) = make_db();

        let id1 = db
            .save_message("sess-1", None, "user", "Hola", None, 5)
            .unwrap();
        let id2 = db
            .save_message("sess-1", None, "assistant", "Respuesta", None, 10)
            .unwrap();

        assert!(!id1.is_empty());
        assert!(!id2.is_empty());
        assert_ne!(id1, id2);

        let msgs = db.load_history("sess-1", 10).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].role, "user");
        assert_eq!(msgs[0].content, "Hola");
        assert_eq!(msgs[0].tokens, 5);
        assert_eq!(msgs[1].role, "assistant");
        assert_eq!(msgs[1].content, "Respuesta");
        assert_eq!(msgs[1].tokens, 10);
    }

    #[test]
    fn load_respects_limit() {
        let (_dir, db) = make_db();

        for i in 0..10 {
            db.save_message("sess-1", None, "user", &format!("msg {i}"), None, 1)
                .unwrap();
        }

        let msgs = db.load_history("sess-1", 5).unwrap();
        assert_eq!(msgs.len(), 5);
    }

    #[test]
    fn load_orders_by_created_at_ascending() {
        let (_dir, db) = make_db();

        for i in 0..5 {
            db.save_message("sess-1", None, "user", &format!("msg {i}"), None, 1)
                .unwrap();
        }

        let msgs = db.load_history("sess-1", 10).unwrap();
        for window in msgs.windows(2) {
            assert!(
                window[0].created_at <= window[1].created_at,
                "messages should be ordered by created_at ascending"
            );
        }
    }

    #[test]
    fn delete_session_removes_all_messages() {
        let (_dir, db) = make_db();

        for i in 0..5 {
            db.save_message("sess-1", None, "user", &format!("a{i}"), None, 1)
                .unwrap();
            db.save_message("sess-2", None, "user", &format!("b{i}"), None, 1)
                .unwrap();
        }

        let deleted = db.delete_session("sess-1").unwrap();
        assert_eq!(deleted, 5);

        let remaining_1 = db.load_history("sess-1", 100).unwrap();
        assert!(remaining_1.is_empty());

        let remaining_2 = db.load_history("sess-2", 100).unwrap();
        assert_eq!(remaining_2.len(), 5);
    }

    #[test]
    fn list_sessions_metadata_is_correct() {
        let (_dir, db) = make_db();

        db.save_message("sess-1", None, "user", "Pregunta", None, 10)
            .unwrap();
        db.save_message("sess-1", None, "assistant", "Respuesta larga", None, 20)
            .unwrap();
        db.save_message("sess-1", None, "user", "Otra pregunta", None, 8)
            .unwrap();

        let sessions = db.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);

        let s = &sessions[0];
        assert_eq!(s.session_id, "sess-1");
        assert_eq!(s.message_count, 3);
        assert_eq!(s.turn_count, 1); // (3-1)/2 = 1
        assert_eq!(s.total_tokens, 38); // 10+20+8
        assert_eq!(s.last_message_preview, "Otra pregunta");
    }

    #[test]
    fn concurrent_writes_no_corruption() {
        let (_dir, db) = make_db();

        let handles: Vec<_> = (0..4)
            .map(|thread_id| {
                let db_clone = db.clone();
                thread::spawn(move || {
                    for i in 0..25 {
                        db_clone
                            .save_message(
                                &format!("sess-{thread_id}"),
                                None,
                                "user",
                                &format!("msg {i} from thread {thread_id}"),
                                None,
                                1,
                            )
                            .unwrap();
                    }
                })
            })
            .collect();

        for h in handles {
            h.join().unwrap();
        }

        // Verify all messages are present.
        for thread_id in 0..4 {
            let msgs = db.load_history(&format!("sess-{thread_id}"), 100).unwrap();
            assert_eq!(msgs.len(), 25, "thread {thread_id} should have 25 messages");
        }
    }

    #[test]
    fn empty_session_returns_empty_vec() {
        let (_dir, db) = make_db();
        let msgs = db.load_history("nonexistent-session", 10).unwrap();
        assert!(msgs.is_empty());
    }

    #[test]
    fn tool_info_serialized_correctly() {
        let (_dir, db) = make_db();

        let tool = ToolInfo {
            name: "web_search".into(),
            args: serde_json::json!({"query": "rust async", "limit": 5}),
        };

        db.save_message("sess-1", None, "tool", "search results", Some(&tool), 15)
            .unwrap();

        let msgs = db.load_history("sess-1", 10).unwrap();
        assert_eq!(msgs.len(), 1);

        let msg = &msgs[0];
        assert_eq!(msg.role, "tool");
        assert_eq!(msg.tool_name.as_deref(), Some("web_search"));

        // Verify args roundtrip.
        let args: serde_json::Value =
            serde_json::from_str(msg.tool_args.as_ref().unwrap()).unwrap();
        assert_eq!(args["query"], "rust async");
        assert_eq!(args["limit"], 5);
    }

    #[test]
    fn delete_nonexistent_session_returns_zero() {
        let (_dir, db) = make_db();
        let deleted = db.delete_session("ghost-session").unwrap();
        assert_eq!(deleted, 0);
    }

    #[test]
    fn list_sessions_preview_truncates_at_100_chars() {
        let (_dir, db) = make_db();

        let long_content = "A".repeat(200);
        db.save_message("sess-1", None, "user", &long_content, None, 50)
            .unwrap();

        let sessions = db.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(
            sessions[0].last_message_preview.chars().count(),
            PREVIEW_MAX_CHARS
        );
    }

    #[test]
    fn list_sessions_preview_safe_with_multibyte_utf8() {
        let (_dir, db) = make_db();

        // Each char is 2 bytes in UTF-8; 200 chars = 400 bytes.
        let multibyte_content = "á".repeat(200);
        db.save_message("sess-1", None, "user", &multibyte_content, None, 50)
            .unwrap();

        let sessions = db.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);

        let preview = &sessions[0].last_message_preview;
        assert_eq!(preview.chars().count(), PREVIEW_MAX_CHARS);
        // Verify the preview is valid UTF-8 and contains only 'á' chars.
        assert!(preview.chars().all(|c| c == 'á'));
    }

    #[test]
    fn multiple_sessions_ordered_by_most_recent() {
        let (_dir, db) = make_db();

        db.save_message("old-sess", None, "user", "old message", None, 1)
            .unwrap();
        // Small delay to ensure different timestamps.
        std::thread::sleep(std::time::Duration::from_millis(10));
        db.save_message("new-sess", None, "user", "new message", None, 1)
            .unwrap();

        let sessions = db.list_sessions().unwrap();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, "new-sess");
        assert_eq!(sessions[1].session_id, "old-sess");
    }

    #[test]
    fn invalid_role_returns_error() {
        let (_dir, db) = make_db();

        let result = db.save_message("sess-1", None, "system", "bad role", None, 1);
        assert!(result.is_err());

        let err = result.unwrap_err().to_string();
        assert!(
            err.contains("invalid role"),
            "error should mention invalid role, got: {err}"
        );
    }
}
