// App settings — embedding provider configuration.
//
//   GET /api/v1/settings   current configuration + whether semantic search is active
//   PUT /api/v1/settings   update configuration; verifies and hot-swaps the provider
//
// Also owns embedding activation for the whole server (`restore_embeddings_on_boot`,
// `activate`), so boot and the settings API can't drift apart in how a provider is
// verified, how the vector index is (re)built, or when stored vectors are invalidated.

use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    AppSettings, AppSettingsPatch, EmbeddingProvider, EmbeddingProviderKind, MemoryError,
};

use crate::state::AppState;

fn error_response(status: StatusCode, msg: impl ToString) -> axum::response::Response {
    (status, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsRequest {
    pub embedding_provider: Option<EmbeddingProviderKind>,
    pub embedding_model: Option<String>,
    pub ollama_base_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SettingsResponse {
    pub embedding_provider: EmbeddingProviderKind,
    pub embedding_model: String,
    pub ollama_base_url: String,
    pub active_fingerprint: Option<String>,
    pub active_dimension: Option<usize>,
    /// Whether a provider is live in this process right now (configured AND verified).
    pub semantic_search_active: bool,
}

impl SettingsResponse {
    fn new(s: &AppSettings, semantic_search_active: bool) -> Self {
        Self {
            embedding_provider: s.embedding_provider,
            embedding_model: s.embedding_model.clone(),
            ollama_base_url: s.ollama_base_url.clone(),
            active_fingerprint: s.active_fingerprint.clone(),
            active_dimension: s.active_dimension,
            semantic_search_active,
        }
    }
}

async fn settings_response(state: &AppState) -> axum::response::Response {
    let active = state.embedding_provider.read().await.is_some();
    match state.app_settings.load(&state.user_id).await {
        Ok(settings) => (StatusCode::OK, Json(SettingsResponse::new(&settings, active))).into_response(),
        Err(e) => error_response(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// GET /api/v1/settings
pub async fn get_settings(State(state): State<AppState>) -> impl IntoResponse {
    settings_response(&state).await
}

/// PUT /api/v1/settings
///
/// Persists the requested settings, then verifies the configured provider end to end (a
/// probe embedding) before activating it. If verification fails — Ollama not running, model
/// not pulled — the settings stay saved but semantic search is DISABLED (never left running
/// on the previous provider, which would silently diverge from what the user configured)
/// and the error is returned. Stored vectors are only invalidated after a successful probe,
/// so a typo in the model name can't wipe them.
pub async fn put_settings(
    State(state): State<AppState>,
    Json(body): Json<SettingsRequest>,
) -> impl IntoResponse {
    if let Some(url) = body.ollama_base_url.as_deref().filter(|u| !u.trim().is_empty()) {
        if let Err(e) = elodyne_memory::validate_ollama_base_url(url) {
            return error_response(StatusCode::BAD_REQUEST, e);
        }
    }

    // Serializes the whole save -> verify -> activate sequence so two concurrent PUTs
    // can't leave the DB row and the in-memory provider reflecting different requests.
    let _write_guard = state.settings_write_lock.lock().await;

    let patch = AppSettingsPatch {
        embedding_provider: body.embedding_provider,
        embedding_model: body.embedding_model,
        ollama_base_url: body.ollama_base_url,
    };
    let settings = match state.app_settings.save(&state.user_id, patch).await {
        Ok(s) => s,
        Err(e) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    // Stop embedding with the old provider while the new one is verified.
    *state.embedding_provider.write().await = None;

    match activate(&state, &settings).await {
        Ok(provider) => {
            *state.embedding_provider.write().await = provider;
            settings_response(&state).await
        }
        Err(e) => {
            tracing::warn!(
                provider = %settings.embedding_provider,
                error = %e,
                "embedding provider activation failed — semantic search disabled"
            );
            error_response(
                StatusCode::BAD_GATEWAY,
                format!("settings saved, but semantic search could not be activated: {e}"),
            )
        }
    }
}

/// Verifies the configured provider with a probe embedding and prepares the vector index
/// for it. When the model (fingerprint) or its measured dimension differs from the one that
/// produced the stored vectors, every stored vector is cleared and the index rebuilt.
/// Returns the provider to make active (`None` when no provider is configured); does NOT
/// install it, so callers decide what happens on error.
async fn activate(
    state: &AppState,
    settings: &AppSettings,
) -> Result<Option<Arc<dyn EmbeddingProvider>>, MemoryError> {
    let Some(provider) = elodyne_memory::connect_provider(settings.embedding_config()).await? else {
        return Ok(None);
    };
    let fingerprint = provider.fingerprint();
    let dimension = provider.dimension();

    let vectors_still_valid = settings.active_fingerprint.as_deref() == Some(fingerprint.as_str())
        && settings.active_dimension == Some(dimension);
    if vectors_still_valid {
        state.entities.prepare_vector_index(dimension).await?;
    } else {
        let cleared = state.entities.reset_vector_index(dimension).await?;
        if cleared > 0 {
            tracing::warn!(
                cleared,
                fingerprint = %fingerprint,
                "embedding model changed — cleared stored vectors; notes regain semantic \
                 search when saved again"
            );
        }
        state
            .app_settings
            .update_active_embedding(&state.user_id, &fingerprint, dimension)
            .await?;
    }

    tracing::info!(fingerprint = %fingerprint, dimension, "embedding provider active");
    Ok(Some(provider))
}

/// Restores the configured embedding provider at startup. Never fails boot: any problem
/// leaves semantic search disabled (full-text search keeps working) and is logged, since
/// the only way to fix the configuration — this same settings API — needs the server up.
///
/// A configuration already verified in a previous run (its fingerprint and dimension
/// match the stored vectors) is restored without any network call, so boot doesn't depend
/// on Ollama having started first. Anything else is reconciled through `activate`.
pub async fn restore_embeddings_on_boot(state: &AppState) {
    // Runs concurrently with the HTTP server: a PUT arriving meanwhile must wait for it.
    let _write_guard = state.settings_write_lock.lock().await;
    let settings = match state.app_settings.load(&state.user_id).await {
        Ok(s) => s,
        Err(e) => {
            tracing::error!(error = %e, "failed to load app_settings — semantic search disabled");
            return;
        }
    };
    let config = settings.embedding_config();
    let Some(fingerprint) = config.fingerprint() else {
        tracing::info!("no embedding provider configured — full-text search only");
        return;
    };

    let result = match (settings.active_fingerprint.as_deref(), settings.active_dimension) {
        (Some(active), Some(dim)) if active == fingerprint => {
            match elodyne_memory::restore_provider(config, dim) {
                Ok(provider) => state.entities.prepare_vector_index(dim).await.map(|()| provider),
                Err(e) => Err(e),
            }
        }
        _ => activate(state, &settings).await,
    };

    match result {
        Ok(provider) => *state.embedding_provider.write().await = provider,
        Err(e) => tracing::error!(
            provider = %settings.embedding_provider,
            error = %e,
            "could not activate the configured embedding provider — semantic search \
             disabled; fix it from the Settings widget (PUT /api/v1/settings)"
        ),
    }
}
