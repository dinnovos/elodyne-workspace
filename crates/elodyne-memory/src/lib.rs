// Elodyne Memory — span-based memory system + knowledge graph.
//
// Architecture:
//   SurrealDB (embedded) → span_buffer (episodic) + knowledge_store (graph)

pub mod domains;
pub mod traits;

// SurrealDB connection factory and schema definitions
pub mod surreal_db;

// Active modules
pub mod user_store;
pub mod agent_learnings_store;
pub mod work_session_store;
pub mod canvas_settings;
pub mod project_store;
pub mod task_group_store;
pub mod knowledge_store;
pub mod span_buffer;

// Token monitoring (used for span trigger)
pub mod token_monitor;

#[cfg(test)]
pub mod test_utils;

// ── Re-exports ──────────────────────────────────────────────────────────────
pub use canvas_settings::{CanvasSettings, CanvasSettingsStore, NewCanvasSettings};
pub use project_store::{
    NewProject, PatchProject, Project, ProjectCandidate, ProjectRef,
    ProjectStore, ResolveError,
};
pub use task_group_store::{
    FlatTask, NewTask, NewTaskGroup, PatchTask, PatchTaskGroup, Task, TaskGroup, TaskGroupStore,
    MAX_TASKS_PER_GROUP,
};
pub use knowledge_store::{
    GraphData, GraphStats, KnowledgeLink, KnowledgeNode, KnowledgeSearchHit, KnowledgeStore,
    NewKnowledgeNode, NodeFilter, NodePatch, NodeType, RelationType,
};
pub use surreal_db::{SurrealDb, open_surreal_connection};
pub use token_monitor::{TokenMonitor, TokenMonitorConfig, estimate_tokens};
pub use traits::MemoryError;
pub use agent_learnings_store::{
    AgentLearning, AgentLearningsStore, LearningFilter, NewAgentLearning,
    PatchAgentLearning, VALID_CATEGORIES, VALID_SCOPES,
};
pub use user_store::{PatchUser, User, UserStore};
pub use work_session_store::{
    NewWorkSession, NewWorkSessionLog, SessionFilter,
    WorkSession, WorkSessionLog, WorkSessionStore,
};
