// UserStore — single-user profile and onboarding state.
//
// Record ID is always `users:local` (single-user app).
// Fields: name, root_node_id, onboarding_completed, created_at, updated_at.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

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
        let mut sets = vec!["updated_at = time::now()".to_string()];
        let name_val    = patch.name;
        let root_val    = patch.root_node_id;

        if name_val.is_some() {
            sets.push("name = $name".to_string());
        }
        if root_val.is_some() {
            sets.push("root_node_id = $root_node_id".to_string());
        }
        if let Some(completed) = patch.onboarding_completed {
            sets.push(format!("onboarding_completed = {completed}"));
        }

        let sql = format!("UPDATE users:local SET {}", sets.join(", "));

        let mut q = self.db.query(sql);
        if let Some(name) = name_val {
            q = q.bind(("name", name));
        }
        if let Some(root) = root_val {
            q = q.bind(("root_node_id", root));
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
