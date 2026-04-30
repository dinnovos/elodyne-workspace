// Elodyne Memory — span-based memory system + knowledge graph.
//
// Architecture:
//   SurrealDB (embedded) → span_buffer (episodic) + knowledge_store (graph)
//   SQLite               → facts, learnings, entities, history, staging

// Shared utilities
pub mod db;
pub mod domains;
pub mod traits;

// SurrealDB connection factory and schema definitions
pub mod surreal_db;

// Active modules
pub mod agent_learnings_store;
pub mod canvas_settings;
pub mod kanban_store;
pub mod project_store;
pub mod entity_store;
pub mod knowledge_store;
pub mod recovery;
pub mod span_audit;
pub mod span_buffer;
pub mod user_facts;
pub mod user_learnings;

// Retained shared modules
pub mod history;

// Token monitoring (used for span trigger)
pub mod token_monitor;

#[cfg(test)]
pub mod test_utils;

// ── Re-exports ──────────────────────────────────────────────────────────────
pub use canvas_settings::{CanvasSettings, CanvasSettingsStore, NewCanvasSettings};
pub use kanban_store::{
    KanbanStore, KanbanTask, NewKanbanTask, PatchKanbanTask, TaskStatusCounts,
};
pub use project_store::{
    NewProject, PatchProject, Project, ProjectCandidate, ProjectKind, ProjectRef,
    ProjectStatus, ProjectStore, ResolveError,
};
pub use entity_store::{
    EntityKind, EntityStore, EntityTriple, RelationEdge, format_graph_for_recall,
};
pub use history::{ConversationHistory, Message, SessionInfo, ToolInfo, UnprocessedSession};
pub use knowledge_store::{
    GraphData, GraphStats, KnowledgeLink, KnowledgeNode, KnowledgeSearchHit, KnowledgeStore,
    NewKnowledgeNode, NodeFilter, NodePatch, NodeType, RelationType,
};
pub use span_audit::{SpanAuditRow, SpanAuditStore};
pub use surreal_db::{SurrealDb, open_surreal_connection};
pub use token_monitor::{TokenMonitor, TokenMonitorConfig, estimate_tokens};
pub use traits::MemoryError;
pub use agent_learnings_store::{
    AgentLearning, AgentLearningsStore, LearningFilter, NewAgentLearning,
    PatchAgentLearning, VALID_CATEGORIES, VALID_SCOPES,
};
pub use user_facts::{UserFact, UserFactStore};
pub use user_learnings::{UserLearning, UserLearningStore};
