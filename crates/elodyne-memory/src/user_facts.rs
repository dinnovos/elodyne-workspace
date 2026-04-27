// User facts — per-subject factual memory classified by domain.
//
// Each fact is a single, discrete piece of information about a subject.
// Facts go through a lifecycle: pending (just extracted by span_process)
// → active (validated by consolidation job) → inactive (superseded or obsolete).
//
// SQLite-backed: frequent point updates, no embedding search at write time,
// LanceDB tombstones on every update would be wasteful.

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
    CREATE TABLE IF NOT EXISTS user_facts (
        id          TEXT PRIMARY KEY,
        user_id  TEXT NOT NULL,
        domain      TEXT NOT NULL,
        fact        TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'pending',
        updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_facts_subject
        ON user_facts(user_id);
    CREATE INDEX IF NOT EXISTS idx_facts_subject_status
        ON user_facts(user_id, status);
";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// A single fact about a subject.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserFact {
    pub id: String,
    pub user_id: String,
    pub domain: String,
    pub fact: String,
    /// "pending" | "active" | "inactive"
    pub status: String,
    pub updated_at: String,
}

fn row_to_fact(row: &rusqlite::Row<'_>) -> rusqlite::Result<UserFact> {
    Ok(UserFact {
        id: row.get(0)?,
        user_id: row.get(1)?,
        domain: row.get(2)?,
        fact: row.get(3)?,
        status: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/// SQLite-backed subject facts store.
#[derive(Debug, Clone)]
pub struct UserFactStore {
    db: SqliteDb,
}

impl UserFactStore {
    /// Open (or create) the facts database.
    pub fn new(db_path: &Path) -> Result<Self, MemoryError> {
        let db = SqliteDb::open(db_path, SCHEMA_SQL)?;
        Ok(Self { db })
    }

    /// Insert a new fact with status = pending. Returns the generated id.
    pub fn insert(&self, user_id: &str, domain: &str, fact: &str) -> Result<String, MemoryError> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "INSERT INTO user_facts (id, user_id, domain, fact, status, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'pending', ?5)",
            rusqlite::params![id, user_id, domain, fact, now],
        )
        .map_err(map_sql)?;
        Ok(id)
    }

    /// Get all active facts for a subject, ordered by domain then date.
    pub fn list_active(&self, user_id: &str) -> Result<Vec<UserFact>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, domain, fact, status, updated_at
                 FROM user_facts
                 WHERE user_id = ?1 AND status = 'active'
                 ORDER BY domain, updated_at DESC",
            )
            .map_err(map_sql)?;
        let rows = stmt.query_map([user_id], row_to_fact).map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Get all pending facts for a subject (input for consolidation).
    pub fn list_pending(&self, user_id: &str) -> Result<Vec<UserFact>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, domain, fact, status, updated_at
                 FROM user_facts
                 WHERE user_id = ?1 AND status = 'pending'
                 ORDER BY domain, updated_at ASC",
            )
            .map_err(map_sql)?;
        let rows = stmt.query_map([user_id], row_to_fact).map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// List all subjects that have at least one pending fact.
    /// Used by the consolidation job to skip inactive users.
    pub fn subjects_with_pending(&self) -> Result<Vec<String>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare("SELECT DISTINCT user_id FROM user_facts WHERE status = 'pending'")
            .map_err(map_sql)?;
        let rows = stmt.query_map([], |row| row.get(0)).map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Activate a pending fact (consolidation approved it).
    pub fn activate(&self, id: &str) -> Result<(), MemoryError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE user_facts SET status = 'active', updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Deactivate a fact (superseded by a newer one, or declared obsolete).
    pub fn deactivate(&self, id: &str) -> Result<(), MemoryError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE user_facts SET status = 'inactive', updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Get a single fact by id.
    pub fn get(&self, id: &str) -> Result<Option<UserFact>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, domain, fact, status, updated_at
                 FROM user_facts WHERE id = ?1",
            )
            .map_err(map_sql)?;
        let mut rows = stmt.query_map([id], row_to_fact).map_err(map_sql)?;
        match rows.next() {
            Some(Ok(f)) => Ok(Some(f)),
            Some(Err(e)) => Err(map_sql(e)),
            None => Ok(None),
        }
    }

    /// Delete all facts for a subject (right to be forgotten).
    pub fn delete_subject(&self, user_id: &str) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let n = conn
            .execute("DELETE FROM user_facts WHERE user_id = ?1", [user_id])
            .map_err(map_sql)?;
        Ok(n)
    }

    /// Count facts by status across all subjects. Returns (pending, active, inactive).
    pub fn count_by_status(&self) -> Result<(usize, usize, usize), MemoryError> {
        let conn = self.db.conn()?;
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_facts WHERE status = 'pending'",
                [],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        let active: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_facts WHERE status = 'active'",
                [],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        let inactive: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_facts WHERE status = 'inactive'",
                [],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok((pending as usize, active as usize, inactive as usize))
    }

    /// List all facts across all subjects with optional filters. Used by the stats explorer.
    pub fn list_all(
        &self,
        status_filter: Option<&str>,
        user_id_filter: Option<&str>,
        domain_filter: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<UserFact>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, domain, fact, status, updated_at
                 FROM user_facts
                 WHERE (?1 IS NULL OR status = ?1)
                   AND (?2 IS NULL OR user_id = ?2)
                   AND (?3 IS NULL OR domain = ?3)
                 ORDER BY updated_at DESC
                 LIMIT ?4 OFFSET ?5",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map(
                rusqlite::params![
                    status_filter,
                    user_id_filter,
                    domain_filter,
                    limit as i64,
                    offset as i64
                ],
                row_to_fact,
            )
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Count facts matching optional filters.
    pub fn count_filtered(
        &self,
        status_filter: Option<&str>,
        user_id_filter: Option<&str>,
        domain_filter: Option<&str>,
    ) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM user_facts
                 WHERE (?1 IS NULL OR status = ?1)
                   AND (?2 IS NULL OR user_id = ?2)
                   AND (?3 IS NULL OR domain = ?3)",
                rusqlite::params![status_filter, user_id_filter, domain_filter],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok(count as usize)
    }

    /// Delete all facts. Admin operation — requires explicit confirmation in caller.
    pub fn delete_all(&self) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM user_facts", [], |r| r.get(0))
            .map_err(map_sql)?;
        conn.execute("DELETE FROM user_facts", [])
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

    fn setup() -> (TempDir, UserFactStore) {
        let dir = TempDir::new().unwrap();
        let store = UserFactStore::new(&dir.path().join("facts.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn insert_creates_pending_fact() {
        let (_dir, store) = setup();
        let id = store.insert("user-1", "salud", "es médico").unwrap();
        let fact = store.get(&id).unwrap().unwrap();
        assert_eq!(fact.user_id, "user-1");
        assert_eq!(fact.domain, "salud");
        assert_eq!(fact.fact, "es médico");
        assert_eq!(fact.status, "pending");
    }

    #[test]
    fn list_active_only_returns_active() {
        let (_dir, store) = setup();
        let id1 = store.insert("user-1", "salud", "es médico").unwrap();
        store.insert("user-1", "salud", "tiene diabetes").unwrap();

        store.activate(&id1).unwrap();

        let active = store.list_active("user-1").unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].fact, "es médico");
    }

    #[test]
    fn list_pending_only_returns_pending() {
        let (_dir, store) = setup();
        let id1 = store.insert("user-1", "salud", "es médico").unwrap();
        store
            .insert("user-1", "trabajo", "trabaja en hospital")
            .unwrap();

        store.activate(&id1).unwrap();

        let pending = store.list_pending("user-1").unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].fact, "trabaja en hospital");
    }

    #[test]
    fn subjects_with_pending_returns_only_those_with_pending() {
        let (_dir, store) = setup();
        store.insert("user-1", "salud", "es médico").unwrap();
        let id2 = store.insert("user-2", "trabajo", "ingeniero").unwrap();

        store.activate(&id2).unwrap();

        let subjects = store.subjects_with_pending().unwrap();
        assert_eq!(subjects.len(), 1);
        assert!(subjects.contains(&"user-1".to_string()));
        assert!(!subjects.contains(&"user-2".to_string()));
    }

    #[test]
    fn deactivate_marks_as_inactive() {
        let (_dir, store) = setup();
        let id = store.insert("user-1", "salud", "es médico").unwrap();
        store.activate(&id).unwrap();
        store.deactivate(&id).unwrap();

        let fact = store.get(&id).unwrap().unwrap();
        assert_eq!(fact.status, "inactive");
    }

    #[test]
    fn delete_subject_removes_all_facts() {
        let (_dir, store) = setup();
        store.insert("user-1", "salud", "es médico").unwrap();
        store.insert("user-1", "trabajo", "cirujano").unwrap();
        store.insert("user-2", "salud", "tiene asma").unwrap();

        let deleted = store.delete_subject("user-1").unwrap();
        assert_eq!(deleted, 2);

        assert!(store.list_active("user-1").unwrap().is_empty());
        assert!(store.list_pending("user-1").unwrap().is_empty());
        // user-2 untouched
        assert_eq!(store.list_pending("user-2").unwrap().len(), 1);
    }

    #[test]
    fn count_by_status_correct() {
        let (_dir, store) = setup();
        let id1 = store.insert("user-1", "salud", "es médico").unwrap();
        let id2 = store.insert("user-1", "trabajo", "cirujano").unwrap();
        store.insert("user-2", "salud", "tiene asma").unwrap();

        store.activate(&id1).unwrap();
        store.activate(&id2).unwrap();
        store.deactivate(&id2).unwrap();

        let (pending, active, inactive) = store.count_by_status().unwrap();
        assert_eq!(pending, 1);
        assert_eq!(active, 1);
        assert_eq!(inactive, 1);
    }

    #[test]
    fn delete_all_removes_everything() {
        let (_dir, store) = setup();
        store.insert("user-1", "salud", "es médico").unwrap();
        store.insert("user-2", "trabajo", "ingeniero").unwrap();

        let deleted = store.delete_all().unwrap();
        assert_eq!(deleted, 2);

        let (p, a, i) = store.count_by_status().unwrap();
        assert_eq!(p + a + i, 0);
    }
}
