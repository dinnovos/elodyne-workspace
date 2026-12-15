// Elodyne Memory — the project memory (entities, relations, catalog) and the other stores on
// embedded SurrealDB.

pub mod error;

// SurrealDB connection factory and schema definitions
pub mod surreal_db;

// Active modules
pub mod user_store;
pub mod project_store;
pub mod project_roots;
pub mod person_store;
pub mod activity_store;
pub mod transcript_store;
pub mod review_store;
pub mod catalog;
pub mod entity_store;
pub mod diagram;
pub mod component_store;
pub mod app_settings;
pub mod embedding;

#[cfg(test)]
pub mod test_utils;

// ── Re-exports ──────────────────────────────────────────────────────────────
pub use app_settings::{AppSettings, AppSettingsPatch, AppSettingsStore};
pub use embedding::{
    EmbeddingConfig, EmbeddingProvider, EmbeddingProviderKind, connect_provider,
    restore_provider, validate_ollama_base_url, DEFAULT_OLLAMA_BASE_URL, DEFAULT_OLLAMA_MODEL,
};
pub use project_store::{
    NewProject, PatchProject, Project, ProjectCandidate, ProjectRef,
    ProjectStore, ResolveError,
};
pub use project_roots::{find_code_marker, NewProjectRoot, ProjectRoot, ProjectRootPatch, RootRole};
pub use activity_store::{
    ActivityEvent, ActivityFilter, ActivityStore, GitBranch, ImportState, NewActivityEvent,
    ACTIVITY_KIND_COMMIT, ACTIVITY_KIND_MERGE,
};
pub use transcript_store::{
    CopyState, fold_char, NewTranscriptMessage, TranscriptMessage, TranscriptStore, KIND_ACTION, KIND_COMPACT, KIND_MESSAGE,
    MAX_TRANSCRIPT_PAGE, MAX_TRANSCRIPT_QUERY_CHARS, MAX_TRANSCRIPT_TEXT_CHARS,
};
pub use globset::GlobSet;
pub use component_store::{Anchor, Component, ComponentMatcher, ComponentPatch, ComponentStore, NewComponent};
pub use catalog::{builtin_kinds, comes_from_conversation, is_event_kind, kinds_not_events, kinds_open, CatalogStore, EntityType, ANY_KIND, KIND_COMMIT};
pub use entity_store::{
    is_session_id, Attention, AttentionCounts, Confirmation, Connection, CreateOutcome, Direction, Entity, EntityFilter, EntityPatch,
    EntityStore, NewConversation, NewEntity, NewRelation, Relation, TimelineFilter, CONVERSATION_SUBTYPE, MAX_SOURCE_CONTENT_LEN, MAX_TITLE_LEN, OPEN_STATES,
};
pub use diagram::{DiagramError, DiagramLimits, DiagramSpec, DiagramType, Problem, Problems, Shape};
pub use review_store::{NewReview, ReviewItem, ReviewKind, ReviewState, ReviewStore, MAX_OPEN_REVIEWS_PER_PROJECT};
pub use person_store::{Person, PersonStore, PersonUpsert, DEFAULT_SELF_NAME};
pub use surreal_db::{SurrealDb, open_surreal_connection};
pub use error::MemoryError;
pub use user_store::{PatchUser, User, UserStore};
