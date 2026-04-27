// Shared test utilities for the elodyne-memory crate.
//
// Provides a deterministic mock embedding model and common helpers
// reused across test modules.

use chrono::Utc;
use rig::embeddings::{Embedding, EmbeddingError, EmbeddingModel};

use crate::traits::{MemoryCategory, MemoryEntry, MemoryMetadata, MemoryScope};

// ---------------------------------------------------------------------------
// Mock embedding model
// ---------------------------------------------------------------------------

/// Dimension of the mock embedding model's output vector.
/// Kept in sync with `MockEmbeddingModel::ndims` and `text_to_embedding`.
pub const MOCK_EMBEDDING_DIM: usize = 3;

/// Deterministic embedding model for testing.
/// Produces fixed-dimension vectors based on text content,
/// enabling predictable similarity scores.
#[derive(Clone)]
pub struct MockEmbeddingModel;

impl EmbeddingModel for MockEmbeddingModel {
    const MAX_DOCUMENTS: usize = 100;
    type Client = ();

    fn make(_client: &(), _model: impl Into<String>, _dims: Option<usize>) -> Self {
        Self
    }

    fn ndims(&self) -> usize {
        3
    }

    async fn embed_texts(
        &self,
        texts: impl IntoIterator<Item = String> + Send,
    ) -> Result<Vec<Embedding>, EmbeddingError> {
        Ok(texts.into_iter().map(|t| text_to_embedding(&t)).collect())
    }

    async fn embed_text(&self, text: &str) -> Result<Embedding, EmbeddingError> {
        Ok(text_to_embedding(text))
    }
}

/// Convert text to a simple deterministic embedding.
/// Uses character-based hashing for rough similarity:
/// texts with overlapping characters will have closer vectors.
pub fn text_to_embedding(text: &str) -> Embedding {
    let bytes = text.as_bytes();
    let sum: f64 = bytes.iter().map(|&b| f64::from(b)).sum();
    let len = bytes.len().max(1) as f64;

    // Create a 3D vector from text statistics.
    let v = vec![sum / len / 128.0, len / 100.0, (sum % 97.0) / 97.0];

    Embedding {
        document: text.to_string(),
        vec: v,
    }
}

// ---------------------------------------------------------------------------
// Entry builder
// ---------------------------------------------------------------------------

/// Create a test `MemoryEntry` with sensible defaults.
pub fn make_test_entry(
    id: &str,
    text: &str,
    user_id: Option<&str>,
    domain: &str,
    category: MemoryCategory,
) -> MemoryEntry {
    let now = Utc::now();
    MemoryEntry {
        id: id.into(),
        text: text.into(),
        metadata: MemoryMetadata {
            source: "test".into(),
            category,
            domain: domain.into(),
            user_id: user_id.map(Into::into),
            scope: if user_id.is_some() {
                MemoryScope::User(user_id.unwrap().into())
            } else {
                MemoryScope::Global
            },
            content_hash: format!("hash_{id}"),
            valid_from: now,
            valid_to: None,
            supersedes: None,
            confidence: 0.9,
            last_confirmed: now,
        },
    }
}
