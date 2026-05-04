// UserStore — single-user profile and onboarding state.
//
// Record ID is always `users:local` (single-user app).
// Fields: name, root_node_id, onboarding_completed, created_at, updated_at.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

const MAX_NAME_LEN: usize = 200;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub name:                 String,
    pub root_node_id:         Option<String>,
    pub onboarding_completed: bool,
    pub created_at:           String,
    pub updated_at:           String,
}

#[derive(Debug, Deserialize)]
pub struct PatchUser {
    pub name:                 Option<String>,
    pub root_node_id:         Option<String>,
    pub onboarding_completed: Option<bool>,
}

// ---------------------------------------------------------------------------
// Internal SurrealDB row shape
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct UserRow {
    name:                 String,
    root_node_id:         Option<String>,
    onboarding_completed: bool,
    created_at:           SurrealDatetime,
    updated_at:           SurrealDatetime,
}

impl From<UserRow> for User {
    fn from(r: UserRow) -> Self {
        Self {
            name:                 r.name,
            root_node_id:         r.root_node_id,
            onboarding_completed: r.onboarding_completed,
            created_at:           r.created_at.to_string(),
            updated_at:           r.updated_at.to_string(),
        }
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct UserStore {
    db: SurrealDb,
}

impl UserStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    pub async fn get(&self) -> Result<Option<User>, MemoryError> {
        let mut res = self
            .db
            .query("SELECT * FROM users:local")
            .await
            .map_err(|e| MemoryError::Storage(format!("user get failed: {e}")))?;

        let rows: Vec<UserRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("user deserialize failed: {e}")))?;

        Ok(rows.into_iter().next().map(User::from))
    }

    pub async fn create(&self, name: &str) -> Result<User, MemoryError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(MemoryError::Storage("name is required".into()));
        }
        if name.len() > MAX_NAME_LEN {
            return Err(MemoryError::Storage(format!("name exceeds {MAX_NAME_LEN} characters")));
        }

        // Idempotent: return existing user if already created
        if let Some(existing) = self.get().await? {
            return Ok(existing);
        }

        let mut res = self
            .db
            .query(
                "CREATE users:local SET
                    name                 = $name,
                    root_node_id         = NONE,
                    onboarding_completed = false,
                    created_at           = time::now(),
                    updated_at           = time::now()",
            )
            .bind(("name", name.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("user create failed: {e}")))?;

        let rows: Vec<UserRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("user create deserialize failed: {e}")))?;

        rows.into_iter()
            .next()
            .map(User::from)
            .ok_or_else(|| MemoryError::Storage("user create returned no row".into()))
    }

    pub async fn update(&self, patch: PatchUser) -> Result<Option<User>, MemoryError> {
        let name_val = patch.name.map(|n| n.trim().to_string());
        let root_val = patch.root_node_id;
        let completed_val = patch.onboarding_completed;

        // Validate name length
        if let Some(ref n) = name_val {
            if n.is_empty() {
                return Err(MemoryError::Storage("name cannot be empty".into()));
            }
            if n.len() > MAX_NAME_LEN {
                return Err(MemoryError::Storage(format!("name exceeds {MAX_NAME_LEN} characters")));
            }
        }

        // Validate root_node_id is non-empty when provided
        if let Some(ref r) = root_val {
            if r.trim().is_empty() {
                return Err(MemoryError::Storage("root_node_id cannot be empty".into()));
            }
        }

        let mut sets = vec!["updated_at = time::now()".to_string()];

        if name_val.is_some() {
            sets.push("name = $name".to_string());
        }
        if root_val.is_some() {
            sets.push("root_node_id = $root_node_id".to_string());
        }
        if completed_val.is_some() {
            sets.push("onboarding_completed = $onboarding_completed".to_string());
        }

        let sql = format!("UPDATE users:local SET {}", sets.join(", "));

        let mut q = self.db.query(sql);
        if let Some(name) = name_val {
            q = q.bind(("name", name));
        }
        if let Some(root) = root_val {
            q = q.bind(("root_node_id", root));
        }
        if let Some(completed) = completed_val {
            q = q.bind(("onboarding_completed", completed));
        }

        let mut res = q
            .await
            .map_err(|e| MemoryError::Storage(format!("user update failed: {e}")))?;

        let rows: Vec<UserRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("user update deserialize failed: {e}")))?;

        Ok(rows.into_iter().next().map(User::from))
    }
}
