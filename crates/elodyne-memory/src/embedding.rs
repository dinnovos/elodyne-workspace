// Embedding provider abstraction.
//
// Only a local Ollama backend is implemented today. `EmbeddingProviderKind` + the
// `EmbeddingProvider` trait are the extension point for future backends (e.g. an
// OpenAI-compatible API): add an enum variant, implement the trait, and handle the new
// variant in `connect_provider`/`restore_provider` — the compiler flags every other match
// that needs updating. API keys for such backends must come from environment variables or
// the OS keychain, never from the database (see CLAUDE.md, "Adding an embedding provider").
//
// The trait is our own async-trait object rather than `rig::embeddings::EmbeddingModel`
// directly: that trait returns `impl Future` and carries an associated `Client` type, so it
// is not dyn-compatible. `AppState` needs one concrete type to hold regardless of which
// provider is configured, hence this wrapper.

use std::fmt;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use rig::client::EmbeddingsClient;
use rig::providers::ollama;
use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::traits::MemoryError;

pub const DEFAULT_OLLAMA_MODEL: &str = "nomic-embed-text";
pub const DEFAULT_OLLAMA_BASE_URL: &str = "http://localhost:11434";

/// A hung connection (an unresponsive local Ollama, a model still loading) must not block a
/// save or search indefinitely — `embed()` always returns within this window, as an error
/// handled the same way as any other provider failure (log + fall back).
const EMBED_TIMEOUT: Duration = Duration::from_secs(15);

/// Ollama runs on loopback, so a connection that isn't established almost immediately is
/// not coming — fail fast instead of eating the whole `EMBED_TIMEOUT`.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// Upper bound on the characters sent per embed call. Embedding models have a bounded
/// context window (nomic-embed-text: 8192 tokens); anything past it is either rejected or
/// silently truncated by the server, and a huge note would otherwise be uploaded in full on
/// every save. The head of a note carries most of its meaning, so truncating is acceptable.
const MAX_EMBED_INPUT_CHARS: usize = 8_000;

/// Text embedded once when a provider is activated, to verify it is reachable and to learn
/// the real output dimension of the configured model (which varies per model).
const PROBE_TEXT: &str = "elodyne embedding probe";

// ---------------------------------------------------------------------------
// Provider kind
// ---------------------------------------------------------------------------

/// Which embedding backend is configured. Persisted as its lowercase name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EmbeddingProviderKind {
    /// Semantic search disabled — full-text search only.
    #[default]
    None,
    /// Local Ollama server (no API key, nothing leaves the machine).
    Ollama,
}

impl EmbeddingProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Ollama => "ollama",
        }
    }

    /// Parses a persisted value. Unknown values — including the cloud providers supported
    /// by earlier versions ("openai", "gemini") — map to `None`, so a stale row can never
    /// keep semantic search pointed at a backend this build no longer implements.
    pub fn from_stored(value: &str) -> Self {
        match value {
            "ollama" => Self::Ollama,
            _ => Self::None,
        }
    }

    /// Model used when the settings don't name one explicitly.
    pub fn default_model(self) -> &'static str {
        match self {
            Self::None => "",
            Self::Ollama => DEFAULT_OLLAMA_MODEL,
        }
    }
}

impl fmt::Display for EmbeddingProviderKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

/// Validates an Ollama base URL: `http`/`https` only, no credentials, query or fragment,
/// and a loopback host (`localhost`, `127.0.0.0/8`, `::1`).
///
/// Loopback-only is deliberate: every note's title and content is sent to this URL, and the
/// local API has no authentication, so accepting any other host would let a malicious page
/// (or a stale row) redirect all notes to a machine the user does not control. Parsing with
/// a real URL parser (rather than string splitting) is what makes inputs such as
/// `http://localhost:1@evil.example` resolve to their true host.
pub fn validate_ollama_base_url(raw: &str) -> Result<Url, MemoryError> {
    let invalid = |reason: &str| MemoryError::Embedding(format!("invalid ollama_base_url: {reason}"));

    let url = Url::parse(raw.trim()).map_err(|e| invalid(&e.to_string()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(invalid("scheme must be http or https"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("credentials are not allowed"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(invalid("query strings and fragments are not allowed"));
    }
    let is_loopback = match url.host() {
        Some(Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
        Some(Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        None => false,
    };
    if !is_loopback {
        return Err(invalid("host must be localhost, 127.0.0.1 or [::1]"));
    }
    Ok(url)
}

// ---------------------------------------------------------------------------
// Provider trait
// ---------------------------------------------------------------------------

/// A configured embedding backend, independent of which provider is active.
#[async_trait::async_trait]
pub trait EmbeddingProvider: Send + Sync {
    async fn embed(&self, text: &str) -> Result<Vec<f32>, MemoryError>;
    /// Length of every vector `embed` returns (measured when the provider was activated).
    fn dimension(&self) -> usize;
    /// Identifies the provider+model combination so callers can detect a configuration
    /// change (vectors from two different models are not comparable, even at equal length).
    fn fingerprint(&self) -> String;
}

/// Truncates `text` to at most `MAX_EMBED_INPUT_CHARS` characters, on a char boundary.
fn truncate_for_embedding(text: &str) -> &str {
    match text.char_indices().nth(MAX_EMBED_INPUT_CHARS) {
        Some((byte_idx, _)) => &text[..byte_idx],
        None => text,
    }
}

/// Shared embed call: applies input truncation and the timeout in one place instead of
/// duplicating both across each `EmbeddingProvider` impl.
async fn embed_text<M: rig::embeddings::EmbeddingModel>(
    model: &M,
    text: &str,
    provider_label: &str,
) -> Result<Vec<f32>, MemoryError> {
    let text = truncate_for_embedding(text);
    let embedding = tokio::time::timeout(EMBED_TIMEOUT, model.embed_text(text))
        .await
        .map_err(|_| {
            MemoryError::Embedding(format!("{provider_label} embed timed out after {EMBED_TIMEOUT:?}"))
        })?
        .map_err(|e| MemoryError::Embedding(format!("{provider_label} embed failed: {e}")))?;
    // rig-core's embeddings are f64; cosine similarity doesn't need that precision, and
    // storing f32 halves the size of every vector in the HNSW index.
    #[allow(clippy::cast_possible_truncation)]
    let vec = embedding.vec.into_iter().map(|v| v as f32).collect();
    Ok(vec)
}

// ---------------------------------------------------------------------------
// Ollama
// ---------------------------------------------------------------------------

pub struct OllamaEmbeddingProvider {
    model: ollama::EmbeddingModel,
    model_name: String,
    dim: usize,
}

// `model` (the rig-core client) intentionally omitted: it doesn't implement `Debug` in a
// way that would be meaningful to print, and it embeds no state beyond what `model_name`
// and `dim` already summarize.
#[allow(clippy::missing_fields_in_debug)]
impl fmt::Debug for OllamaEmbeddingProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OllamaEmbeddingProvider")
            .field("model_name", &self.model_name)
            .field("dim", &self.dim)
            .finish()
    }
}

impl OllamaEmbeddingProvider {
    fn build(base_url: &str, model_name: &str, dim: usize) -> Result<Self, MemoryError> {
        let base_url = validate_ollama_base_url(base_url)?;
        // Redirects are disabled so a validated loopback URL can't bounce the request (and
        // the note text in its body) to another host; proxies are bypassed because a
        // loopback target must never be routed through a system-wide proxy.
        let http_client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .map_err(|e| MemoryError::Embedding(format!("ollama http client build failed: {e}")))?;
        let client = ollama::Client::builder()
            .api_key(rig::client::Nothing)
            // `Url` normalizes an empty path to "/", and rig appends "/api/embed" itself.
            .base_url(base_url.as_str().trim_end_matches('/'))
            .http_client(http_client)
            .build()
            .map_err(|e| MemoryError::Embedding(format!("ollama client build failed: {e}")))?;
        // rig only uses `ndims` as metadata (Ollama decides the real output length).
        let model = client.embedding_model_with_ndims(model_name, dim);
        Ok(Self { model, model_name: model_name.to_string(), dim })
    }
}

#[async_trait::async_trait]
impl EmbeddingProvider for OllamaEmbeddingProvider {
    async fn embed(&self, text: &str) -> Result<Vec<f32>, MemoryError> {
        let vec = embed_text(&self.model, text, "ollama").await?;
        if vec.len() != self.dim {
            return Err(MemoryError::Embedding(format!(
                "ollama returned a {}-dim vector, expected {} (model changed outside Elodyne?)",
                vec.len(),
                self.dim
            )));
        }
        Ok(vec)
    }

    fn dimension(&self) -> usize {
        self.dim
    }

    fn fingerprint(&self) -> String {
        format!("ollama:{}", self.model_name)
    }
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

/// User-facing embedding configuration, as resolved from settings.
#[derive(Debug, Clone, Copy)]
pub struct EmbeddingConfig<'a> {
    pub kind: EmbeddingProviderKind,
    pub model: &'a str,
    pub ollama_base_url: &'a str,
}

impl EmbeddingConfig<'_> {
    /// Fingerprint the provider built from this config will report, without building it.
    pub fn fingerprint(&self) -> Option<String> {
        match self.kind {
            EmbeddingProviderKind::None => None,
            EmbeddingProviderKind::Ollama => Some(format!("ollama:{}", self.model)),
        }
    }
}

/// Builds the configured provider AND verifies it end to end with a probe embedding, which
/// also measures the model's real output dimension. Use when activating a configuration
/// that has not been verified before. `Ok(None)` means no provider is configured.
pub async fn connect_provider(
    config: EmbeddingConfig<'_>,
) -> Result<Option<Arc<dyn EmbeddingProvider>>, MemoryError> {
    match config.kind {
        EmbeddingProviderKind::None => Ok(None),
        EmbeddingProviderKind::Ollama => {
            // The dimension isn't known until the probe answers; `0` is a placeholder that
            // is never observed outside this function.
            let probe = OllamaEmbeddingProvider::build(config.ollama_base_url, config.model, 0)?;
            let measured_dim = embed_text(&probe.model, PROBE_TEXT, "ollama").await?.len();
            if measured_dim == 0 {
                return Err(MemoryError::Embedding("ollama returned an empty embedding".into()));
            }
            let provider =
                OllamaEmbeddingProvider::build(config.ollama_base_url, config.model, measured_dim)?;
            Ok(Some(Arc::new(provider)))
        }
    }
}

/// Rebuilds a provider whose configuration was already verified (fingerprint and dimension
/// recorded by an earlier `connect_provider`), without any network call — so boot never
/// depends on Ollama being up yet. `Ok(None)` means no provider is configured.
pub fn restore_provider(
    config: EmbeddingConfig<'_>,
    dim: usize,
) -> Result<Option<Arc<dyn EmbeddingProvider>>, MemoryError> {
    match config.kind {
        EmbeddingProviderKind::None => Ok(None),
        EmbeddingProviderKind::Ollama => Ok(Some(Arc::new(OllamaEmbeddingProvider::build(
            config.ollama_base_url,
            config.model,
            dim,
        )?))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_loopback_urls() {
        for url in [
            "http://localhost:11434",
            "http://LOCALHOST:11434/",
            "http://127.0.0.1:11434",
            "http://127.1.2.3:11434",
            "http://[::1]:11434",
            "https://localhost",
        ] {
            assert!(validate_ollama_base_url(url).is_ok(), "{url} should be accepted");
        }
    }

    #[test]
    fn rejects_non_loopback_and_smuggled_hosts() {
        for url in [
            // Userinfo trick: the real host is evil.example, not localhost.
            "http://localhost:1@evil.example",
            "http://user:pass@localhost:11434",
            "http://evil.example:11434",
            "http://192.168.1.10:11434",
            "http://10.0.0.5:11434",
            "http://169.254.169.254",
            "http://0.0.0.0:11434",
            "http://localhost.evil.example",
            "file:///etc/passwd",
            "ftp://localhost",
            "http://localhost:11434/?x=1",
            "http://localhost:11434/#frag",
            "localhost:11434",
            "",
        ] {
            assert!(validate_ollama_base_url(url).is_err(), "{url} should be rejected");
        }
    }

    #[test]
    fn provider_kind_maps_legacy_cloud_values_to_none() {
        assert_eq!(EmbeddingProviderKind::from_stored("ollama"), EmbeddingProviderKind::Ollama);
        assert_eq!(EmbeddingProviderKind::from_stored("none"), EmbeddingProviderKind::None);
        assert_eq!(EmbeddingProviderKind::from_stored("openai"), EmbeddingProviderKind::None);
        assert_eq!(EmbeddingProviderKind::from_stored("gemini"), EmbeddingProviderKind::None);
        assert_eq!(EmbeddingProviderKind::from_stored(""), EmbeddingProviderKind::None);
    }

    #[test]
    fn provider_kind_round_trips_through_serde() {
        let json = serde_json::to_string(&EmbeddingProviderKind::Ollama).unwrap();
        assert_eq!(json, "\"ollama\"");
        let parsed: EmbeddingProviderKind = serde_json::from_str("\"none\"").unwrap();
        assert_eq!(parsed, EmbeddingProviderKind::None);
        assert!(serde_json::from_str::<EmbeddingProviderKind>("\"openai\"").is_err());
    }

    #[test]
    fn truncation_respects_char_boundaries() {
        let long: String = "ñ".repeat(MAX_EMBED_INPUT_CHARS + 10);
        let truncated = truncate_for_embedding(&long);
        assert_eq!(truncated.chars().count(), MAX_EMBED_INPUT_CHARS);
        assert_eq!(truncate_for_embedding("short"), "short");
    }

    #[test]
    fn config_fingerprint_matches_provider_fingerprint_format() {
        let config = EmbeddingConfig {
            kind: EmbeddingProviderKind::Ollama,
            model: "nomic-embed-text",
            ollama_base_url: DEFAULT_OLLAMA_BASE_URL,
        };
        let provider = restore_provider(config, 768).unwrap().unwrap();
        assert_eq!(config.fingerprint().as_deref(), Some(provider.fingerprint().as_str()));
        assert_eq!(provider.dimension(), 768);
    }
}
