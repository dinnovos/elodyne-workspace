// Shared SQLite utilities for memory modules.
//
// Provides common helpers for connection management, error mapping,
// and timestamp parsing used by both ConversationHistory and StagingContainer.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::{DateTime, Utc};
use rusqlite::Connection;

use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------

/// Convert a `rusqlite::Error` into a `MemoryError::Storage`.
#[allow(clippy::needless_pass_by_value)]
pub fn map_sql(e: rusqlite::Error) -> MemoryError {
    MemoryError::Storage(e.to_string())
}

// ---------------------------------------------------------------------------
// Timestamp helpers
// ---------------------------------------------------------------------------

/// Parse an RFC 3339 timestamp string into `DateTime<Utc>`.
/// Returns `MemoryError::Storage` if the string is malformed.
pub fn parse_timestamp(s: &str) -> Result<DateTime<Utc>, MemoryError> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|e| MemoryError::Storage(format!("invalid timestamp '{s}': {e}")))
}

// ---------------------------------------------------------------------------
// SqliteDb — shared connection wrapper
// ---------------------------------------------------------------------------

/// Thread-safe `SQLite` connection wrapper with WAL mode.
///
/// Shared by all `SQLite`-backed memory modules to avoid duplicating
/// connection management and pragma setup.
#[derive(Debug, Clone)]
pub struct SqliteDb {
    conn: Arc<Mutex<Connection>>,
}

impl SqliteDb {
    /// Open (or create) the `SQLite` database at `db_path` with WAL mode
    /// and `NORMAL` synchronous setting. Then run `init_sql` to create
    /// module-specific schema (tables, indexes).
    pub fn open(db_path: &Path, init_sql: &str) -> Result<Self, MemoryError> {
        let conn = Connection::open(db_path).map_err(map_sql)?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;",
        )
        .map_err(map_sql)?;

        conn.execute_batch(init_sql).map_err(map_sql)?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Acquire the database connection lock.
    pub fn conn(&self) -> Result<MutexGuard<'_, Connection>, MemoryError> {
        self.conn
            .lock()
            .map_err(|e| MemoryError::Storage(format!("connection lock poisoned: {e}")))
    }
}

// ---------------------------------------------------------------------------
// SQL helpers (moved from lance_schema.rs)
// ---------------------------------------------------------------------------

/// Escape single quotes in a SQL string literal.
pub fn escape_sql_literal(s: &str) -> String {
    s.replace('\'', "''")
}
