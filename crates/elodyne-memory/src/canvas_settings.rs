// CanvasSettingsStore — persists the user's canvas configuration.
//
// Stores one row per user_id (upsert pattern):
//   - theme      : "dark" | "light" | "jarvis"
//   - background : "none" | "aurora" | "jarvis" | "nebula" | "orb" | "fire-orb"
//   - layout     : full canvas snapshot (widgets, viewport) as a JSON object
//
// Used by elodyne-core to restore the canvas on server restart and to
// persist changes received from the frontend via WebSocket.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasSettings {
    pub user_id:    String,
    pub theme:      String,
    pub background: String,
    pub layout:     Value,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewCanvasSettings {
    pub user_id:    String,
    pub theme:      String,
    pub background: String,
    pub layout:     Value,
}

// ---------------------------------------------------------------------------
// Internal SurrealDB row shape
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct SettingsRow {
    user_id:    String,
    theme:      String,
    background: String,
    layout:     Value,
    updated_at: SurrealDatetime,
}

impl From<SettingsRow> for CanvasSettings {
    fn from(r: SettingsRow) -> Self {
        Self {
            user_id:    r.user_id,
            theme:      r.theme,
            background: r.background,
            layout:     r.layout,
            updated_at: r.updated_at.to_string(),
        }
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct CanvasSettingsStore {
    db: SurrealDb,
}

impl CanvasSettingsStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    /// Load canvas settings for a user. Returns `None` if not yet saved.
    pub async fn load(&self, user_id: &str) -> Result<Option<CanvasSettings>, MemoryError> {
        let uid = user_id.to_string();
        let mut res = self
            .db
            .query("SELECT * FROM canvas_settings WHERE user_id = $uid LIMIT 1")
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("canvas_settings load failed: {e}")))?;

        let rows: Vec<SettingsRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("canvas_settings deserialize failed: {e}")))?;

        Ok(rows.into_iter().next().map(CanvasSettings::from))
    }

    /// Upsert canvas settings for a user (insert or replace).
    pub async fn save(&self, settings: NewCanvasSettings) -> Result<(), MemoryError> {
        self.db
            .query(
                "INSERT INTO canvas_settings (user_id, theme, background, layout, updated_at)
                 VALUES ($user_id, $theme, $background, $layout, time::now())
                 ON DUPLICATE KEY UPDATE
                     theme      = $theme,
                     background = $background,
                     layout     = $layout,
                     updated_at = time::now()",
            )
            .bind(("user_id",    settings.user_id))
            .bind(("theme",      settings.theme))
            .bind(("background", settings.background))
            .bind(("layout",     settings.layout))
            .await
            .map_err(|e| MemoryError::Storage(format!("canvas_settings save failed: {e}")))?;

        Ok(())
    }
}
