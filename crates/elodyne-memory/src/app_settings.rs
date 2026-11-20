// AppSettingsStore — persists app-wide configuration (currently: embedding provider).
//
// Stores one row per user_id (upsert pattern), same shape as canvas_settings.rs.
// Holds no secrets: the only implemented provider (local Ollama) needs no API key, and any
// future API-key provider must read its key from the environment or the OS keychain, never
// from this table (see CLAUDE.md, "Adding an embedding provider").

use serde::Deserialize;
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::embedding::{DEFAULT_OLLAMA_BASE_URL, EmbeddingConfig, EmbeddingProviderKind};
use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AppSettings {
    pub user_id: String,
    pub embedding_provider: EmbeddingProviderKind,
    pub embedding_model: String,
    pub ollama_base_url: String,
    /// Fingerprint of the provider that produced the vectors currently stored, if any.
    pub active_fingerprint: Option<String>,
    /// Dimension of the vectors currently stored (and of the HNSW index), if any.
    pub active_dimension: Option<usize>,
    pub updated_at: String,
}

impl AppSettings {
    fn defaults(user_id: &str) -> Self {
        Self {
            user_id: user_id.to_string(),
            embedding_provider: EmbeddingProviderKind::None,
            embedding_model: String::new(),
            ollama_base_url: DEFAULT_OLLAMA_BASE_URL.to_string(),
            active_fingerprint: None,
            active_dimension: None,
            updated_at: String::new(),
        }
    }

    /// The embedding configuration these settings describe.
    pub fn embedding_config(&self) -> EmbeddingConfig<'_> {
        EmbeddingConfig {
            kind: self.embedding_provider,
            model: &self.embedding_model,
            ollama_base_url: &self.ollama_base_url,
        }
    }
}

/// Partial update for `AppSettings`. Absent (`None`) or empty fields keep the stored value.
#[derive(Debug, Clone, Default)]
pub struct AppSettingsPatch {
    pub embedding_provider: Option<EmbeddingProviderKind>,
    pub embedding_model: Option<String>,
    pub ollama_base_url: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal SurrealDB row shape
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct SettingsRow {
    user_id: String,
    embedding_provider: String,
    embedding_model: String,
    ollama_base_url: String,
    #[serde(default)]
    active_fingerprint: Option<String>,
    #[serde(default)]
    active_dimension: Option<i64>,
    updated_at: SurrealDatetime,
}

impl From<SettingsRow> for AppSettings {
    fn from(r: SettingsRow) -> Self {
        Self {
            user_id: r.user_id,
            embedding_provider: EmbeddingProviderKind::from_stored(&r.embedding_provider),
            embedding_model: r.embedding_model,
            ollama_base_url: r.ollama_base_url,
            active_fingerprint: r.active_fingerprint,
            active_dimension: r.active_dimension.and_then(|d| usize::try_from(d).ok()),
            updated_at: r.updated_at.to_string(),
        }
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct AppSettingsStore {
    db: SurrealDb,
}

impl AppSettingsStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    /// Load settings for a user, or sensible defaults (provider `None`) if never saved.
    pub async fn load(&self, user_id: &str) -> Result<AppSettings, MemoryError> {
        let uid = user_id.to_string();
        let mut res = self
            .db
            .query("SELECT * FROM app_settings WHERE user_id = $uid LIMIT 1")
            .bind(("uid", uid))
            .await
            .map_err(|e| MemoryError::Storage(format!("app_settings load failed: {e}")))?;

        let rows: Vec<SettingsRow> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("app_settings deserialize failed: {e}")))?;

        Ok(rows
            .into_iter()
            .next()
            .map_or_else(|| AppSettings::defaults(user_id), AppSettings::from))
    }

    /// Merge `patch` onto the currently stored settings (or defaults) and upsert.
    /// Does not touch `active_fingerprint`/`active_dimension` — call
    /// `update_active_embedding` after successfully activating the provider.
    pub async fn save(&self, user_id: &str, patch: AppSettingsPatch) -> Result<AppSettings, MemoryError> {
        let existing = self.load(user_id).await?;

        let ollama_base_url = patch
            .ollama_base_url
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or(existing.ollama_base_url);
        let embedding_provider = patch.embedding_provider.unwrap_or(existing.embedding_provider);
        let embedding_model = patch
            .embedding_model
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty())
            .unwrap_or(existing.embedding_model);
        let embedding_model = if embedding_model.is_empty() {
            embedding_provider.default_model().to_string()
        } else {
            embedding_model
        };

        self.db
            .query(
                "INSERT INTO app_settings
                     (user_id, embedding_provider, embedding_model, ollama_base_url, updated_at)
                 VALUES
                     ($user_id, $embedding_provider, $embedding_model, $ollama_base_url, time::now())
                 ON DUPLICATE KEY UPDATE
                     embedding_provider = $embedding_provider,
                     embedding_model    = $embedding_model,
                     ollama_base_url    = $ollama_base_url,
                     updated_at         = time::now()",
            )
            .bind(("user_id", user_id.to_string()))
            .bind(("embedding_provider", embedding_provider.as_str()))
            .bind(("embedding_model", embedding_model))
            .bind(("ollama_base_url", ollama_base_url))
            .await
            .map_err(|e| MemoryError::Storage(format!("app_settings save failed: {e}")))?;

        self.load(user_id).await
    }

    /// Records the fingerprint/dimension of the vectors now stored, after a provider was
    /// successfully activated. Kept separate from `save` because it reflects observed
    /// state, not user input.
    pub async fn update_active_embedding(
        &self,
        user_id: &str,
        fingerprint: &str,
        dimension: usize,
    ) -> Result<(), MemoryError> {
        self.db
            .query(
                "UPDATE app_settings SET
                     active_fingerprint = $fingerprint,
                     active_dimension   = $dimension
                 WHERE user_id = $uid",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("fingerprint", fingerprint.to_string()))
            // Dimension is bounded by HNSW_MAX_DIM (4096, see surreal_db.rs), far below i64::MAX.
            .bind(("dimension", i64::try_from(dimension).unwrap_or(i64::MAX)))
            .await
            .map_err(|e| MemoryError::Storage(format!("app_settings update_active_embedding failed: {e}")))?;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    async fn make_store(dir: &TempDir) -> AppSettingsStore {
        let db = open_surreal_connection(dir.path()).await.unwrap();
        AppSettingsStore::new(db)
    }

    #[tokio::test]
    async fn load_returns_defaults_when_never_saved() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        let settings = store.load("alice").await.unwrap();
        assert_eq!(settings.embedding_provider, EmbeddingProviderKind::None);
        assert_eq!(settings.ollama_base_url, DEFAULT_OLLAMA_BASE_URL);
    }

    #[tokio::test]
    async fn save_is_idempotent_upsert_and_keeps_absent_fields() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        store
            .save(
                "alice",
                AppSettingsPatch {
                    embedding_provider: Some(EmbeddingProviderKind::Ollama),
                    ollama_base_url: Some("http://127.0.0.1:11434".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();

        let settings = store
            .save(
                "alice",
                AppSettingsPatch {
                    embedding_model: Some("mxbai-embed-large".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();

        assert_eq!(settings.embedding_provider, EmbeddingProviderKind::Ollama);
        assert_eq!(settings.embedding_model, "mxbai-embed-large");
        assert_eq!(settings.ollama_base_url, "http://127.0.0.1:11434");
    }

    #[tokio::test]
    async fn selecting_a_provider_without_a_model_uses_its_default_model() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        let settings = store
            .save(
                "alice",
                AppSettingsPatch {
                    embedding_provider: Some(EmbeddingProviderKind::Ollama),
                    embedding_model: Some("   ".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();

        assert_eq!(settings.embedding_model, crate::embedding::DEFAULT_OLLAMA_MODEL);
    }

    #[tokio::test]
    async fn legacy_cloud_provider_rows_load_as_none() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;

        store
            .db
            .query(
                "CREATE app_settings CONTENT {
                     user_id: 'alice', embedding_provider: 'openai',
                     embedding_model: 'text-embedding-3-small',
                     ollama_base_url: 'http://localhost:11434', updated_at: time::now()
                 }",
            )
            .await
            .unwrap();

        let settings = store.load("alice").await.unwrap();
        assert_eq!(settings.embedding_provider, EmbeddingProviderKind::None);
    }

    #[tokio::test]
    async fn update_active_embedding_is_persisted() {
        let dir = TempDir::new().unwrap();
        let store = make_store(&dir).await;
        store
            .save("alice", AppSettingsPatch { embedding_provider: Some(EmbeddingProviderKind::Ollama), ..Default::default() })
            .await
            .unwrap();

        store.update_active_embedding("alice", "ollama:nomic-embed-text", 768).await.unwrap();

        let settings = store.load("alice").await.unwrap();
        assert_eq!(settings.active_fingerprint.as_deref(), Some("ollama:nomic-embed-text"));
        assert_eq!(settings.active_dimension, Some(768));
    }
}
