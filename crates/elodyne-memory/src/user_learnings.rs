// User learnings — per-subject interaction preferences extracted from spans.
//
// Learnings are short phrases describing HOW to interact with a subject:
//   "no le gustan demasiados detalles"
//   "prefiere respuestas directas"
//   "le gustó que fui educado"
//
// distinct from user_facts (WHAT the subject is/has/wants).
// Distinct from span_buffer (WHAT happened in conversations).
//
// Lifecycle: pending (just extracted) → active (validated by consolidation)
// → inactive (superseded or obsolete).

use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{SqliteDb, map_sql};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS user_learnings (
        id          TEXT PRIMARY KEY,
        user_id  TEXT NOT NULL,
        learning    TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'pending',
        updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_learnings_subject
        ON user_learnings(user_id);
    CREATE INDEX IF NOT EXISTS idx_learnings_subject_status
        ON user_learnings(user_id, status);
";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// A single interaction preference for a subject.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserLearning {
    pub id: String,
    pub user_id: String,
    pub learning: String,
    /// "pending" | "active" | "inactive"
    pub status: String,
    pub updated_at: String,
}

fn row_to_learning(row: &rusqlite::Row<'_>) -> rusqlite::Result<UserLearning> {
    Ok(UserLearning {
        id: row.get(0)?,
        user_id: row.get(1)?,
        learning: row.get(2)?,
        status: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/// SQLite-backed subject learnings store.
#[derive(Debug, Clone)]
pub struct UserLearningStore {
    db: SqliteDb,
}

impl UserLearningStore {
    /// Open (or create) the learnings database.
    pub fn new(db_path: &Path) -> Result<Self, MemoryError> {
        let db = SqliteDb::open(db_path, SCHEMA_SQL)?;
        Ok(Self { db })
    }

    /// Insert a new learning with status = pending. Returns the generated id.
    pub fn insert(&self, user_id: &str, learning: &str) -> Result<String, MemoryError> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "INSERT INTO user_learnings (id, user_id, learning, status, updated_at)
             VALUES (?1, ?2, ?3, 'pending', ?4)",
            rusqlite::params![id, user_id, learning, now],
        )
        .map_err(map_sql)?;
        Ok(id)
    }

    /// Get all active learnings for a subject, newest first.
    pub fn list_active(&self, user_id: &str) -> Result<Vec<UserLearning>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, learning, status, updated_at
                 FROM user_learnings
                 WHERE user_id = ?1 AND status = 'active'
                 ORDER BY updated_at DESC",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map([user_id], row_to_learning)
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Get all pending learnings for a subject (input for consolidation).
    pub fn list_pending(&self, user_id: &str) -> Result<Vec<UserLearning>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, learning, status, updated_at
                 FROM user_learnings
                 WHERE user_id = ?1 AND status = 'pending'
                 ORDER BY updated_at ASC",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map([user_id], row_to_learning)
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// List all subjects that have at least one pending learning.
    /// Used by the consolidation job to skip inactive users.
    pub fn subjects_with_pending(&self) -> Result<Vec<String>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare("SELECT DISTINCT user_id FROM user_learnings WHERE status = 'pending'")
            .map_err(map_sql)?;
        let rows = stmt.query_map([], |row| row.get(0)).map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Activate a pending learning (consolidation approved it).
    pub fn activate(&self, id: &str) -> Result<(), MemoryError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE user_learnings SET status = 'active', updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Deactivate a learning (superseded by a consolidated version, or obsolete).
    pub fn deactivate(&self, id: &str) -> Result<(), MemoryError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE user_learnings SET status = 'inactive', updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Get a single learning by id.
    pub fn get(&self, id: &str) -> Result<Option<UserLearning>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, learning, status, updated_at
                 FROM user_learnings WHERE id = ?1",
            )
            .map_err(map_sql)?;
        let mut rows = stmt.query_map([id], row_to_learning).map_err(map_sql)?;
        match rows.next() {
            Some(Ok(l)) => Ok(Some(l)),
            Some(Err(e)) => Err(map_sql(e)),
            None => Ok(None),
        }
    }

    /// Delete all learnings for a subject (right to be forgotten).
    pub fn delete_subject(&self, user_id: &str) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let n = conn
            .execute("DELETE FROM user_learnings WHERE user_id = ?1", [user_id])
            .map_err(map_sql)?;
        Ok(n)
    }

    /// Count learnings by status across all subjects. Returns (pending, active, inactive).
    pub fn count_by_status(&self) -> Result<(usize, usize, usize), MemoryError> {
        let conn = self.db.conn()?;
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_learnings WHERE status = 'pending'",
                [],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        let active: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_learnings WHERE status = 'active'",
                [],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        let inactive: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_learnings WHERE status = 'inactive'",
                [],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok((pending as usize, active as usize, inactive as usize))
    }

    /// List all learnings across all subjects with optional filters. Used by the stats explorer.
    pub fn list_all(
        &self,
        status_filter: Option<&str>,
        user_id_filter: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<UserLearning>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, learning, status, updated_at
                 FROM user_learnings
                 WHERE (?1 IS NULL OR status = ?1)
                   AND (?2 IS NULL OR user_id = ?2)
                 ORDER BY updated_at DESC
                 LIMIT ?3 OFFSET ?4",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map(
                rusqlite::params![status_filter, user_id_filter, limit as i64, offset as i64],
                row_to_learning,
            )
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Count learnings matching optional filters.
    pub fn count_filtered(
        &self,
        status_filter: Option<&str>,
        user_id_filter: Option<&str>,
    ) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_learnings
                 WHERE (?1 IS NULL OR status = ?1)
                   AND (?2 IS NULL OR user_id = ?2)",
                rusqlite::params![status_filter, user_id_filter],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok(count as usize)
    }

    /// Delete all learnings. Admin operation.
    pub fn delete_all(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM user_learnings", [], |r| r.get(0))
            .map_err(map_sql)?;
        conn.execute("DELETE FROM user_learnings", [])
            .map_err(map_sql)?;
        Ok(count as usize)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup() -> (TempDir, UserLearningStore) {
        let dir = TempDir::new().unwrap();
        let store = UserLearningStore::new(&dir.path().join("learnings.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn insert_creates_pending_learning() {
        let (_dir, store) = setup();
        let id = store
            .insert("user-1", "no le gustan demasiados detalles")
            .unwrap();
        let l = store.get(&id).unwrap().unwrap();
        assert_eq!(l.user_id, "user-1");
        assert_eq!(l.learning, "no le gustan demasiados detalles");
        assert_eq!(l.status, "pending");
    }

    #[test]
    fn list_active_only_returns_active() {
        let (_dir, store) = setup();
        let id1 = store
            .insert("user-1", "no le gustan demasiados detalles")
            .unwrap();
        store
            .insert("user-1", "prefiere respuestas directas")
            .unwrap();

        store.activate(&id1).unwrap();

        let active = store.list_active("user-1").unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].learning, "no le gustan demasiados detalles");
    }

    #[test]
    fn subjects_with_pending_skips_fully_active_users() {
        let (_dir, store) = setup();
        store.insert("user-1", "aprendizaje A").unwrap();
        let id2 = store.insert("user-2", "aprendizaje B").unwrap();

        store.activate(&id2).unwrap();

        let subjects = store.subjects_with_pending().unwrap();
        assert_eq!(subjects.len(), 1);
        assert!(subjects.contains(&"user-1".to_string()));
    }

    #[test]
    fn deactivate_marks_as_inactive() {
        let (_dir, store) = setup();
        let id = store.insert("user-1", "aprendizaje A").unwrap();
        store.activate(&id).unwrap();
        store.deactivate(&id).unwrap();

        let l = store.get(&id).unwrap().unwrap();
        assert_eq!(l.status, "inactive");
    }

    #[test]
    fn delete_subject_removes_only_that_subject() {
        let (_dir, store) = setup();
        store.insert("user-1", "aprendizaje A").unwrap();
        store.insert("user-1", "aprendizaje B").unwrap();
        store.insert("user-2", "aprendizaje C").unwrap();

        let deleted = store.delete_subject("user-1").unwrap();
        assert_eq!(deleted, 2);
        assert!(store.list_pending("user-1").unwrap().is_empty());
        assert_eq!(store.list_pending("user-2").unwrap().len(), 1);
    }

    #[test]
    fn count_by_status_correct() {
        let (_dir, store) = setup();
        let id1 = store.insert("user-1", "aprendizaje A").unwrap();
        let id2 = store.insert("user-1", "aprendizaje B").unwrap();
        store.insert("user-2", "aprendizaje C").unwrap();

        store.activate(&id1).unwrap();
        store.activate(&id2).unwrap();
        store.deactivate(&id2).unwrap();

        let (pending, active, inactive) = store.count_by_status().unwrap();
        assert_eq!(pending, 1);
        assert_eq!(active, 1);
        assert_eq!(inactive, 1);
    }
}
