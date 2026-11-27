// The error type shared by every store of the memory crate.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum MemoryError {
    #[error("embedding failed: {0}")]
    Embedding(String),

    #[error("entry not found: {0}")]
    NotFound(String),

    #[error("storage error: {0}")]
    Storage(String),

    /// The caller's input failed validation (maps to HTTP 422 / a tool error the agent
    /// can fix), as opposed to a storage failure.
    #[error("invalid input: {0}")]
    Invalid(String),
}
