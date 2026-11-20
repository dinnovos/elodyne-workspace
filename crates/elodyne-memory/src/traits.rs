// Memory trait and core types for Elodyne Agent's 4-layer memory system.
//
// Defines the abstract interface for memory operations (store, recall, forget,
// list) and the data types used across all memory layers.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/// Categories for memory entries, controlling TTL and retrieval priority.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryCategory {
    /// Short-lived user intent (default TTL: 7 days).
    Intent,
    /// Transient state information (default TTL: 30 days).
    State,
    /// User preferences (no default TTL).
    Preference,
    /// Stable facts (no default TTL).
    Fact,
    /// Session episodes (default TTL: 180 days).
    Episode,
}

/// Scoping mode for memory isolation.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryScope {
    /// Single-user mode: all memory in one space.
    Personal,
    /// Multi-user mode: memory isolated per `user_id`.
    User(String),
    /// Shared across all users (knowledge base, procedures).
    Global,
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

/// Metadata attached to every memory entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryMetadata {
    /// Origin of this entry (e.g. `extraction_mode_a`, `user_tool`, `ingest`).
    pub source: String,

    /// Semantic category controlling TTL behavior.
    pub category: MemoryCategory,

    /// Knowledge domain (e.g. "personal", "trabajo", "finanzas").
    pub domain: String,

    /// Owner user ID. `None` for global/knowledge entries.
    pub user_id: Option<String>,

    /// Scoping mode for access control.
    pub scope: MemoryScope,

    /// SHA-256 hash of the text content for deduplication.
    pub content_hash: String,

    /// When this fact became valid.
    pub valid_from: DateTime<Utc>,

    /// When this fact was superseded (None = still active).
    pub valid_to: Option<DateTime<Utc>>,

    /// ID of the fact this entry supersedes (for contradiction audit trail).
    pub supersedes: Option<String>,

    /// LLM-assigned confidence score (0.0 to 1.0).
    pub confidence: f64,

    /// Last time this fact was confirmed (re-encountered or explicitly validated).
    /// Used by TTL logic: if `last_confirmed > valid_from + ttl`, the TTL renews.
    /// Defaults to `valid_from` on creation.
    pub last_confirmed: DateTime<Utc>,
}

/// A single memory entry stored in a vector store.
///
/// Equality is based on the entry ID only, since each entry has a unique UUID.
/// This is required by Rig's `InMemoryVectorStore<D: Eq>`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryEntry {
    /// Unique identifier (UUID v4).
    pub id: String,

    /// The text content of this memory.
    pub text: String,

    /// Associated metadata for filtering and lifecycle.
    pub metadata: MemoryMetadata,
}

impl PartialEq for MemoryEntry {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

impl Eq for MemoryEntry {}

/// A memory entry with its similarity score from a search.
#[derive(Debug, Clone)]
pub struct ScoredEntry {
    /// Cosine similarity score (higher = more relevant).
    pub score: f64,

    /// The matched memory entry.
    pub entry: MemoryEntry,
}

/// Filter criteria for memory queries. All fields are optional and combined
/// with AND logic: only entries matching ALL specified criteria are returned.
#[derive(Debug, Clone, Default)]
pub struct MemoryFilter {
    /// Filter by owner user ID.
    pub user_id: Option<String>,

    /// Filter by knowledge domain.
    pub domain: Option<String>,

    /// Filter by scoping mode.
    pub scope: Option<MemoryScope>,

    /// Filter by semantic category.
    pub category: Option<MemoryCategory>,
}

impl MemoryFilter {
    /// Check whether a memory entry matches all specified filter criteria.
    pub fn matches(&self, entry: &MemoryEntry) -> bool {
        if let Some(ref uid) = self.user_id {
            if entry.metadata.user_id.as_ref() != Some(uid) {
                return false;
            }
        }
        if let Some(ref domain) = self.domain {
            if entry.metadata.domain != *domain {
                return false;
            }
        }
        if let Some(ref scope) = self.scope {
            if entry.metadata.scope != *scope {
                return false;
            }
        }
        if let Some(ref category) = self.category {
            if entry.metadata.category != *category {
                return false;
            }
        }
        // Exclude superseded entries (valid_to is set).
        if entry.metadata.valid_to.is_some() {
            return false;
        }
        true
    }
}

// ---------------------------------------------------------------------------
// Trait
// ---------------------------------------------------------------------------

/// Abstract interface for memory storage and retrieval.
///
/// Design-forward trait: defined for future implementors (e.g. a cloud-backed
/// semantic store, a hybrid graph+vector store). Currently has no production
/// implementors — callers use concrete store types directly. Kept here as a
/// stable contract so new backends can be wired in without API changes.
pub trait Memory: Send + Sync {
    /// Store a memory entry. Returns the entry ID.
    fn store(
        &self,
        entry: MemoryEntry,
    ) -> impl std::future::Future<Output = Result<String, MemoryError>> + Send;

    /// Recall entries matching a semantic query with optional filters.
    /// Returns up to `top_n` results sorted by similarity (descending).
    fn recall(
        &self,
        query: &str,
        filter: MemoryFilter,
        top_n: usize,
    ) -> impl std::future::Future<Output = Result<Vec<ScoredEntry>, MemoryError>> + Send;

    /// Forget (soft-delete) an entry by ID. Returns true if found.
    fn forget(
        &self,
        id: &str,
    ) -> impl std::future::Future<Output = Result<bool, MemoryError>> + Send;

    /// List entries matching the filter (no semantic search).
    /// Pass `limit = 0` to return all matches.
    fn list(
        &self,
        filter: MemoryFilter,
        limit: usize,
    ) -> impl std::future::Future<Output = Result<Vec<MemoryEntry>, MemoryError>> + Send;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn make_entry(id: &str, text: &str, user_id: Option<&str>, domain: &str) -> MemoryEntry {
        let now = Utc::now();
        MemoryEntry {
            id: id.into(),
            text: text.into(),
            metadata: MemoryMetadata {
                source: "test".into(),
                category: MemoryCategory::Fact,
                domain: domain.into(),
                user_id: user_id.map(Into::into),
                scope: if user_id.is_some() {
                    MemoryScope::User(user_id.unwrap().into())
                } else {
                    MemoryScope::Global
                },
                content_hash: "abc123".into(),
                valid_from: now,
                valid_to: None,
                supersedes: None,
                confidence: 0.9,
                last_confirmed: now,
            },
        }
    }

    #[test]
    fn filter_matches_all_when_empty() {
        let filter = MemoryFilter::default();
        let entry = make_entry("1", "test", None, "general");
        assert!(filter.matches(&entry));
    }

    #[test]
    fn filter_by_user_id() {
        let filter = MemoryFilter {
            user_id: Some("user1".into()),
            ..Default::default()
        };
        let match_entry = make_entry("1", "test", Some("user1"), "general");
        let no_match = make_entry("2", "test", Some("user2"), "general");
        let no_user = make_entry("3", "test", None, "general");

        assert!(filter.matches(&match_entry));
        assert!(!filter.matches(&no_match));
        assert!(!filter.matches(&no_user));
    }

    #[test]
    fn filter_by_domain() {
        let filter = MemoryFilter {
            domain: Some("trabajo".into()),
            ..Default::default()
        };
        let match_entry = make_entry("1", "test", None, "trabajo");
        let no_match = make_entry("2", "test", None, "personal");

        assert!(filter.matches(&match_entry));
        assert!(!filter.matches(&no_match));
    }

    #[test]
    fn filter_by_scope() {
        let filter = MemoryFilter {
            scope: Some(MemoryScope::User("user1".into())),
            ..Default::default()
        };
        let match_entry = make_entry("1", "test", Some("user1"), "general");
        let no_match = make_entry("2", "test", None, "general"); // Global scope

        assert!(filter.matches(&match_entry));
        assert!(!filter.matches(&no_match));
    }

    #[test]
    fn filter_by_category() {
        let filter = MemoryFilter {
            category: Some(MemoryCategory::Preference),
            ..Default::default()
        };
        let mut entry = make_entry("1", "test", None, "general");
        entry.metadata.category = MemoryCategory::Preference;
        let no_match = make_entry("2", "test", None, "general"); // Fact category

        assert!(filter.matches(&entry));
        assert!(!filter.matches(&no_match));
    }

    #[test]
    fn filter_combined_user_and_domain() {
        let filter = MemoryFilter {
            user_id: Some("user1".into()),
            domain: Some("trabajo".into()),
            ..Default::default()
        };
        let both_match = make_entry("1", "test", Some("user1"), "trabajo");
        let only_user = make_entry("2", "test", Some("user1"), "personal");
        let only_domain = make_entry("3", "test", Some("user2"), "trabajo");

        assert!(filter.matches(&both_match));
        assert!(!filter.matches(&only_user));
        assert!(!filter.matches(&only_domain));
    }

    #[test]
    fn filter_excludes_superseded_entries() {
        let filter = MemoryFilter::default();
        let mut entry = make_entry("1", "old fact", None, "general");
        entry.metadata.valid_to = Some(Utc::now());

        assert!(!filter.matches(&entry));
    }

    #[test]
    fn memory_category_serialization_roundtrip() {
        let cat = MemoryCategory::Preference;
        let json = serde_json::to_string(&cat).unwrap();
        assert_eq!(json, "\"preference\"");
        let back: MemoryCategory = serde_json::from_str(&json).unwrap();
        assert_eq!(back, cat);
    }

    #[test]
    fn memory_scope_serialization_roundtrip() {
        let scope = MemoryScope::User("user42".into());
        let json = serde_json::to_string(&scope).unwrap();
        let back: MemoryScope = serde_json::from_str(&json).unwrap();
        assert_eq!(back, scope);
    }

    #[test]
    fn memory_entry_serialization_roundtrip() {
        let entry = make_entry("id1", "some fact", Some("u1"), "finanzas");
        let json = serde_json::to_string(&entry).unwrap();
        let back: MemoryEntry = serde_json::from_str(&json).unwrap();
        assert_eq!(back.id, entry.id);
        assert_eq!(back.text, entry.text);
        assert_eq!(back.metadata.domain, entry.metadata.domain);
        assert_eq!(back.metadata.user_id, entry.metadata.user_id);
    }
}
