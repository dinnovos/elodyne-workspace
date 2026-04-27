// Span audit log — records every closed span for observability and debugging.
//
// Each row captures why the span closed (close_reason matches the YAML config
// key that triggered it), timing, and when it was fully processed.

use std::path::Path;

use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::db::{SqliteDb, map_sql, parse_timestamp};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS spans (
        id           TEXT PRIMARY KEY,
        session_id   TEXT NOT NULL,
        user_id      TEXT,
        close_reason TEXT NOT NULL,
        started_at   TEXT NOT NULL,
        closed_at    TEXT NOT NULL,
        turns_count  INTEGER NOT NULL,
        processed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_spans_session_id
        ON spans(session_id);
    CREATE INDEX IF NOT EXISTS idx_spans_close_reason
        ON spans(close_reason);
    CREATE INDEX IF NOT EXISTS idx_spans_closed_at
        ON spans(closed_at);
";

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpanAuditRow {
    pub id: String,
    pub session_id: String,
    pub user_id: Option<String>,
    pub close_reason: String,
    pub started_at: DateTime<Utc>,
    pub closed_at: DateTime<Utc>,
    pub turns_count: usize,
    pub processed_at: Option<DateTime<Utc>>,
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct SpanAuditStore {
    db: SqliteDb,
}

impl SpanAuditStore {
    pub fn new(db_path: &Path) -> Result<Self, MemoryError> {
        let db = SqliteDb::open(db_path, SCHEMA_SQL)?;
        Ok(Self { db })
    }

    /// Insert a new span record at close time. `processed_at` is NULL until
    /// the orchestrator finishes processing it.
    pub fn insert(
        &self,
        span_id: &str,
        session_id: &str,
        user_id: Option<&str>,
        close_reason: &str,
        started_at: DateTime<Utc>,
        closed_at: DateTime<Utc>,
        turns_count: usize,
    ) -> Result<(), MemoryError> {
        let conn = self.db.conn()?;
        conn.execute(
            "INSERT INTO spans (id, session_id, user_id, close_reason, started_at, closed_at, turns_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                span_id,
                session_id,
                user_id,
                close_reason,
                started_at.to_rfc3339(),
                closed_at.to_rfc3339(),
                i64::try_from(turns_count).unwrap_or(i64::MAX),
            ],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Mark a span as fully processed by the orchestrator.
    pub fn mark_processed(&self, span_id: &str) -> Result<(), MemoryError> {
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE spans SET processed_at = ?1 WHERE id = ?2",
            params![Utc::now().to_rfc3339(), span_id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// List recent spans, most recent first.
    pub fn list_recent(&self, limit: usize) -> Result<Vec<SpanAuditRow>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn.prepare_cached(
            "SELECT id, session_id, user_id, close_reason, started_at, closed_at, turns_count, processed_at
             FROM spans ORDER BY closed_at DESC LIMIT ?1",
        ).map_err(map_sql)?;

        let rows = stmt
            .query_map(params![i64::try_from(limit).unwrap_or(i64::MAX)], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, Option<String>>(7)?,
                ))
            })
            .map_err(map_sql)?;

        let mut result = Vec::new();
        for row in rows {
            let (
                id,
                session_id,
                user_id,
                close_reason,
                started_str,
                closed_str,
                turns,
                processed_str,
            ) = row.map_err(map_sql)?;
            result.push(SpanAuditRow {
                id,
                session_id,
                user_id,
                close_reason,
                started_at: parse_timestamp(&started_str)?,
                closed_at: parse_timestamp(&closed_str)?,
                turns_count: usize::try_from(turns).unwrap_or(0),
                processed_at: processed_str.map(|s| parse_timestamp(&s)).transpose()?,
            });
        }
        Ok(result)
    }

    /// Paginated list of all spans ordered by closed_at DESC. Returns (rows, total).
    pub fn list_paginated(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<(Vec<SpanAuditRow>, usize), MemoryError> {
        let conn = self.db.conn()?;

        let total: usize = conn
            .query_row("SELECT COUNT(*) FROM spans", [], |r| r.get(0))
            .map_err(map_sql)?;

        let mut stmt = conn.prepare_cached(
            "SELECT id, session_id, user_id, close_reason, started_at, closed_at, turns_count, processed_at
             FROM spans ORDER BY closed_at DESC LIMIT ?1 OFFSET ?2",
        ).map_err(map_sql)?;

        let rows = stmt
            .query_map(
                params![
                    i64::try_from(limit).unwrap_or(100),
                    i64::try_from(offset).unwrap_or(0)
                ],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, Option<String>>(7)?,
                    ))
                },
            )
            .map_err(map_sql)?;

        let mut result = Vec::new();
        for row in rows {
            let (
                id,
                session_id,
                user_id,
                close_reason,
                started_str,
                closed_str,
                turns,
                processed_str,
            ) = row.map_err(map_sql)?;
            result.push(SpanAuditRow {
                id,
                session_id,
                user_id,
                close_reason,
                started_at: parse_timestamp(&started_str)?,
                closed_at: parse_timestamp(&closed_str)?,
                turns_count: usize::try_from(turns).unwrap_or(0),
                processed_at: processed_str.map(|s| parse_timestamp(&s)).transpose()?,
            });
        }
        Ok((result, total))
    }

    pub fn delete_all(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count = conn.execute("DELETE FROM spans", []).map_err(map_sql)?;
        Ok(count)
    }

    /// List unprocessed spans (processed_at IS NULL).
    pub fn list_unprocessed(&self) -> Result<Vec<SpanAuditRow>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn.prepare_cached(
            "SELECT id, session_id, user_id, close_reason, started_at, closed_at, turns_count, processed_at
             FROM spans WHERE processed_at IS NULL ORDER BY closed_at ASC",
        ).map_err(map_sql)?;

        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, Option<String>>(7)?,
                ))
            })
            .map_err(map_sql)?;

        let mut result = Vec::new();
        for row in rows {
            let (
                id,
                session_id,
                user_id,
                close_reason,
                started_str,
                closed_str,
                turns,
                processed_str,
            ) = row.map_err(map_sql)?;
            result.push(SpanAuditRow {
                id,
                session_id,
                user_id,
                close_reason,
                started_at: parse_timestamp(&started_str)?,
                closed_at: parse_timestamp(&closed_str)?,
                turns_count: usize::try_from(turns).unwrap_or(0),
                processed_at: processed_str.map(|s| parse_timestamp(&s)).transpose()?,
            });
        }
        Ok(result)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn make_store() -> (tempfile::TempDir, SpanAuditStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = SpanAuditStore::new(&dir.path().join("spans.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn insert_and_list() {
        let (_dir, store) = make_store();
        let now = Utc::now();

        store
            .insert(
                "span-1",
                "sess-1",
                Some("user-1"),
                "waiting_time_with_tools",
                now,
                now,
                4,
            )
            .unwrap();
        store
            .insert("span-2", "sess-2", None, "context_pressure", now, now, 10)
            .unwrap();

        let rows = store.list_recent(10).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].close_reason, "context_pressure");
        assert!(rows[0].processed_at.is_none());
    }

    #[test]
    fn mark_processed() {
        let (_dir, store) = make_store();
        let now = Utc::now();

        store
            .insert("span-1", "sess-1", None, "session_close", now, now, 2)
            .unwrap();
        store.mark_processed("span-1").unwrap();

        let unprocessed = store.list_unprocessed().unwrap();
        assert!(unprocessed.is_empty());

        let all = store.list_recent(10).unwrap();
        assert!(all[0].processed_at.is_some());
    }

    #[test]
    fn list_unprocessed_only_returns_pending() {
        let (_dir, store) = make_store();
        let now = Utc::now();

        store
            .insert(
                "span-1",
                "sess-1",
                None,
                "waiting_time_without_tools",
                now,
                now,
                3,
            )
            .unwrap();
        store
            .insert(
                "span-2",
                "sess-2",
                None,
                "waiting_time_with_tools",
                now,
                now,
                5,
            )
            .unwrap();
        store.mark_processed("span-1").unwrap();

        let unprocessed = store.list_unprocessed().unwrap();
        assert_eq!(unprocessed.len(), 1);
        assert_eq!(unprocessed[0].id, "span-2");
    }
}
