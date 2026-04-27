// Recovery subsystem for the span processor pipeline.
//
// Two tables in one SQLite database:
//
//   * `failed_spans` — retry queue for span processor JSON parse
//     failures. Entries are retried up to 3 times by the background
//     worker. After 3 failures they stay in the table for debugging
//     but are no longer retried.
//
//   * `recovery_journal` — crash recovery for partial writes. When the
//     span processor produces valid JSON, a journal entry is created
//     BEFORE any writes begin. Each write (buffer, profile, workflow)
//     flips a bit in `writes_completed`. On server startup, incomplete
//     journal entries are replayed to finish the writes.

use std::path::Path;

use chrono::Utc;
use uuid::Uuid;

use crate::db::{SqliteDb, map_sql};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS failed_spans (
        span_id         TEXT PRIMARY KEY,
        user_id         TEXT,
        raw_content     TEXT NOT NULL,
        llm_response    TEXT,
        retry_count     INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT NOT NULL,
        error_message   TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recovery_journal (
        entry_id          TEXT PRIMARY KEY,
        session_id        TEXT NOT NULL,
        user_id        TEXT,
        llm_json          TEXT NOT NULL,
        writes_completed  INTEGER NOT NULL DEFAULT 0,
        created_at        TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_failed_retry
        ON failed_spans(retry_count);

    CREATE INDEX IF NOT EXISTS idx_journal_incomplete
        ON recovery_journal(writes_completed);
";

// Bitmask flags for writes_completed.
pub const WRITE_BUFFER: i32 = 1;
pub const WRITE_FACTS: i32 = 2;
pub const WRITE_LEARNINGS: i32 = 4;
// WRITE_ENTITIES (8) is reserved for future use — entity linking now runs in
// the BackgroundWorker after fact activation, not in the span orchestrator.
pub const WRITE_ENTITIES: i32 = 8;
// WRITE_ALL covers the three writes made by the span orchestrator.
pub const WRITE_ALL: i32 = WRITE_BUFFER | WRITE_FACTS | WRITE_LEARNINGS;

const MAX_RETRIES: i32 = 3;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// A span that failed processing and is queued for retry.
#[derive(Debug, Clone)]
pub struct FailedSpan {
    pub span_id: String,
    pub user_id: Option<String>,
    pub raw_content: String,
    pub llm_response: Option<String>,
    pub retry_count: i32,
    pub last_attempt_at: String,
    pub error_message: String,
}

/// A journal entry tracking partial writes during span processing.
#[derive(Debug, Clone)]
pub struct JournalEntry {
    pub entry_id: String,
    pub session_id: String,
    pub user_id: Option<String>,
    pub llm_json: String,
    pub writes_completed: i32,
    pub created_at: String,
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/// SQLite-backed recovery store for the span processor pipeline.
#[derive(Debug, Clone)]
pub struct RecoveryStore {
    db: SqliteDb,
}

impl RecoveryStore {
    /// Open (or create) the recovery database.
    pub fn new(db_path: &Path) -> Result<Self, MemoryError> {
        let db = SqliteDb::open(db_path, SCHEMA_SQL)?;
        // Migrate existing DBs — ignore errors for columns that already exist.
        let conn = db.conn()?;
        let _ = conn.execute("ALTER TABLE failed_spans ADD COLUMN user_id TEXT", []);
        let _ = conn.execute("ALTER TABLE recovery_journal ADD COLUMN user_id TEXT", []);
        drop(conn);
        Ok(Self { db })
    }

    // -----------------------------------------------------------------------
    // Failed spans
    // -----------------------------------------------------------------------

    /// Record a span that failed processing.
    pub fn insert_failed(
        &self,
        user_id: Option<&str>,
        raw_content: &str,
        llm_response: Option<&str>,
        error_message: &str,
    ) -> Result<String, MemoryError> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "INSERT INTO failed_spans
                (span_id, user_id, raw_content, llm_response, retry_count, last_attempt_at, error_message)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)",
            rusqlite::params![id, user_id, raw_content, llm_response, now, error_message],
        )
        .map_err(map_sql)?;
        Ok(id)
    }

    /// Get all failed spans eligible for retry (retry_count < MAX).
    pub fn get_retryable(&self) -> Result<Vec<FailedSpan>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT span_id, user_id, raw_content, llm_response, retry_count,
                        last_attempt_at, error_message
                 FROM failed_spans WHERE retry_count < ?1
                 ORDER BY last_attempt_at ASC",
            )
            .map_err(map_sql)?;
        Self::collect_failed_spans(
            stmt.query_map([MAX_RETRIES], Self::map_failed_row)
                .map_err(map_sql)?,
        )
    }

    /// Get retryable failed spans for a specific user (up to `limit`).
    pub fn get_retryable_for_user(
        &self,
        user_id: &str,
        limit: usize,
    ) -> Result<Vec<FailedSpan>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT span_id, user_id, raw_content, llm_response, retry_count,
                        last_attempt_at, error_message
                 FROM failed_spans WHERE retry_count < ?1 AND user_id = ?2
                 ORDER BY last_attempt_at ASC LIMIT ?3",
            )
            .map_err(map_sql)?;
        Self::collect_failed_spans(
            stmt.query_map(
                rusqlite::params![MAX_RETRIES, user_id, limit as i64],
                Self::map_failed_row,
            )
            .map_err(map_sql)?,
        )
    }

    fn map_failed_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<FailedSpan> {
        Ok(FailedSpan {
            span_id: row.get(0)?,
            user_id: row.get(1)?,
            raw_content: row.get(2)?,
            llm_response: row.get(3)?,
            retry_count: row.get(4)?,
            last_attempt_at: row.get(5)?,
            error_message: row.get(6)?,
        })
    }

    fn collect_failed_spans(
        rows: rusqlite::MappedRows<
            '_,
            impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<FailedSpan>,
        >,
    ) -> Result<Vec<FailedSpan>, MemoryError> {
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Increment retry count and update the error message.
    pub fn increment_retry(&self, span_id: &str, new_error: &str) -> Result<(), MemoryError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE failed_spans
             SET retry_count = retry_count + 1,
                 last_attempt_at = ?1,
                 error_message = ?2
             WHERE span_id = ?3",
            rusqlite::params![now, new_error, span_id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Remove a failed span after successful retry.
    pub fn remove_failed(&self, span_id: &str) -> Result<(), MemoryError> {
        let conn = self.db.conn()?;
        conn.execute("DELETE FROM failed_spans WHERE span_id = ?1", [span_id])
            .map_err(map_sql)?;
        Ok(())
    }

    /// Count failed spans by retry status.
    pub fn failed_counts(&self) -> Result<(usize, usize), MemoryError> {
        let conn = self.db.conn()?;
        let retryable: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM failed_spans WHERE retry_count < ?1",
                [MAX_RETRIES],
                |row| row.get(0),
            )
            .map_err(map_sql)?;
        let exhausted: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM failed_spans WHERE retry_count >= ?1",
                [MAX_RETRIES],
                |row| row.get(0),
            )
            .map_err(map_sql)?;
        Ok((retryable as usize, exhausted as usize))
    }

    // -----------------------------------------------------------------------
    // Recovery journal
    // -----------------------------------------------------------------------

    /// Create a journal entry BEFORE writes begin. Returns the entry_id.
    pub fn begin_writes(
        &self,
        session_id: &str,
        user_id: Option<&str>,
        llm_json: &str,
    ) -> Result<String, MemoryError> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "INSERT INTO recovery_journal
                (entry_id, session_id, user_id, llm_json, writes_completed, created_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            rusqlite::params![id, session_id, user_id, llm_json, now],
        )
        .map_err(map_sql)?;
        Ok(id)
    }

    /// Mark a specific write as completed (OR the flag into writes_completed).
    pub fn mark_write_done(&self, entry_id: &str, flag: i32) -> Result<(), MemoryError> {
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE recovery_journal
             SET writes_completed = writes_completed | ?1
             WHERE entry_id = ?2",
            rusqlite::params![flag, entry_id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Delete a journal entry after all writes completed successfully.
    pub fn finish_writes(&self, entry_id: &str) -> Result<(), MemoryError> {
        let conn = self.db.conn()?;
        conn.execute(
            "DELETE FROM recovery_journal WHERE entry_id = ?1",
            [entry_id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Get all incomplete journal entries (for crash recovery on startup).
    pub fn get_incomplete(&self) -> Result<Vec<JournalEntry>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT entry_id, session_id, user_id, llm_json,
                        writes_completed, created_at
                 FROM recovery_journal
                 WHERE writes_completed < ?1
                 ORDER BY created_at ASC",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map([WRITE_ALL], |row| {
                Ok(JournalEntry {
                    entry_id: row.get(0)?,
                    session_id: row.get(1)?,
                    user_id: row.get(2)?,
                    llm_json: row.get(3)?,
                    writes_completed: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// List all failed spans (retryable + exhausted), sorted by last_attempt DESC.
    pub fn list_all_failed(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<FailedSpan>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT span_id, user_id, raw_content, llm_response, retry_count,
                        last_attempt_at, error_message
                 FROM failed_spans
                 ORDER BY last_attempt_at DESC
                 LIMIT ?1 OFFSET ?2",
            )
            .map_err(map_sql)?;
        Self::collect_failed_spans(
            stmt.query_map(
                rusqlite::params![limit as i64, offset as i64],
                Self::map_failed_row,
            )
            .map_err(map_sql)?,
        )
    }

    /// Count all failed spans (retryable + exhausted).
    pub fn count_all_failed(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM failed_spans", [], |r| r.get(0))
            .map_err(map_sql)?;
        Ok(count as usize)
    }

    /// Delete all failed spans. Admin operation.
    pub fn delete_all_failed(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let n = conn
            .execute("DELETE FROM failed_spans", [])
            .map_err(map_sql)?;
        Ok(n)
    }

    /// List incomplete recovery journal entries.
    pub fn list_journal(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<JournalEntry>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT entry_id, session_id, user_id, llm_json,
                        writes_completed, created_at
                 FROM recovery_journal
                 WHERE writes_completed < ?1
                 ORDER BY created_at ASC
                 LIMIT ?2 OFFSET ?3",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map(
                rusqlite::params![WRITE_ALL, limit as i64, offset as i64],
                |row| {
                    Ok(JournalEntry {
                        entry_id: row.get(0)?,
                        session_id: row.get(1)?,
                        user_id: row.get(2)?,
                        llm_json: row.get(3)?,
                        writes_completed: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Count incomplete journal entries.
    pub fn count_journal(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM recovery_journal WHERE writes_completed < ?1",
                [WRITE_ALL],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok(count as usize)
    }

    /// Check if a specific write flag is done.
    pub fn is_write_done(writes_completed: i32, flag: i32) -> bool {
        (writes_completed & flag) == flag
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup() -> (TempDir, RecoveryStore) {
        let dir = TempDir::new().unwrap();
        let store = RecoveryStore::new(&dir.path().join("recovery.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn failed_span_insert_and_retry() {
        let (_dir, store) = setup();
        let id = store
            .insert_failed(
                Some("user-1"),
                "span content",
                Some("bad json"),
                "parse error",
            )
            .unwrap();

        let retryable = store.get_retryable().unwrap();
        assert_eq!(retryable.len(), 1);
        assert_eq!(retryable[0].span_id, id);
        assert_eq!(retryable[0].retry_count, 0);

        store.increment_retry(&id, "still bad").unwrap();
        store.increment_retry(&id, "still bad").unwrap();
        store.increment_retry(&id, "still bad").unwrap();

        // After 3 retries, no longer retryable.
        let retryable = store.get_retryable().unwrap();
        assert!(retryable.is_empty());

        let (r, e) = store.failed_counts().unwrap();
        assert_eq!(r, 0);
        assert_eq!(e, 1);
    }

    #[test]
    fn failed_span_remove_after_success() {
        let (_dir, store) = setup();
        let id = store
            .insert_failed(Some("user-1"), "content", None, "error")
            .unwrap();
        store.remove_failed(&id).unwrap();
        assert!(store.get_retryable().unwrap().is_empty());
    }

    #[test]
    fn journal_lifecycle() {
        let (_dir, store) = setup();
        let eid = store
            .begin_writes("sess-1", Some("roberto"), "{\"topics\":[]}")
            .unwrap();

        // Initially incomplete.
        let incomplete = store.get_incomplete().unwrap();
        assert_eq!(incomplete.len(), 1);
        assert_eq!(incomplete[0].writes_completed, 0);

        // Mark buffer done.
        store.mark_write_done(&eid, WRITE_BUFFER).unwrap();
        let incomplete = store.get_incomplete().unwrap();
        assert_eq!(incomplete[0].writes_completed, WRITE_BUFFER);
        assert!(RecoveryStore::is_write_done(
            incomplete[0].writes_completed,
            WRITE_BUFFER
        ));
        assert!(!RecoveryStore::is_write_done(
            incomplete[0].writes_completed,
            WRITE_FACTS
        ));

        // Mark facts + learnings + entities done.
        store.mark_write_done(&eid, WRITE_FACTS).unwrap();
        store.mark_write_done(&eid, WRITE_LEARNINGS).unwrap();
        store.mark_write_done(&eid, WRITE_ENTITIES).unwrap();

        // Now all done — should not appear in incomplete.
        let incomplete = store.get_incomplete().unwrap();
        assert!(incomplete.is_empty());

        // Clean up.
        store.finish_writes(&eid).unwrap();
    }

    #[test]
    fn bitmask_flags_are_independent() {
        assert_eq!(WRITE_BUFFER & WRITE_FACTS, 0);
        assert_eq!(WRITE_BUFFER & WRITE_LEARNINGS, 0);
        assert_eq!(WRITE_BUFFER & WRITE_ENTITIES, 0);
        assert_eq!(WRITE_FACTS & WRITE_LEARNINGS, 0);
        assert_eq!(WRITE_FACTS & WRITE_ENTITIES, 0);
        assert_eq!(WRITE_LEARNINGS & WRITE_ENTITIES, 0);
        // WRITE_ALL = BUFFER|FACTS|LEARNINGS = 7 (ENTITIES is reserved, not in orchestrator)
        assert_eq!(WRITE_ALL, 7);
    }
}
