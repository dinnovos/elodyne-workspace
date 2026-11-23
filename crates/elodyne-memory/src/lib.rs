// Elodyne Memory — knowledge graph and project stores on embedded SurrealDB.

pub mod traits;

// SurrealDB connection factory and schema definitions
pub mod surreal_db;

// Active modules
pub mod user_store;
pub mod agent_learnings_store;
pub mod work_session_store;
pub mod canvas_settings;
pub mod project_store;
pub mod project_roots;
pub mod module_store;
pub mod person_store;
pub mod person_duplicates;
pub mod activity_store;
pub mod goal_store;
pub mod review_store;
pub mod task_store;
pub mod knowledge_store;
pub mod app_settings;
pub mod embedding;

#[cfg(test)]
pub mod test_utils;

// ── Re-exports ──────────────────────────────────────────────────────────────
pub use canvas_settings::{CanvasSettings, CanvasSettingsStore, NewCanvasSettings};
pub use app_settings::{AppSettings, AppSettingsPatch, AppSettingsStore};
pub use embedding::{
    EmbeddingConfig, EmbeddingProvider, EmbeddingProviderKind, connect_provider,
    restore_provider, validate_ollama_base_url, DEFAULT_OLLAMA_BASE_URL, DEFAULT_OLLAMA_MODEL,
};
pub use project_store::{
    NewProject, PatchProject, Project, ProjectCandidate, ProjectRef,
    ProjectStore, ResolveError,
};
pub use project_roots::{NewProjectRoot, ProjectRoot, ProjectRootPatch, RootRole};
pub use activity_store::{
    ActivityEvent, ActivityFilter, ActivityStore, GitBranch, ImportState, NewActivityEvent,
    ACTIVITY_KIND_COMMIT, ACTIVITY_KIND_MERGE,
};
pub use review_store::{NewReview, ReviewItem, ReviewKind, ReviewState, ReviewStore};
pub use goal_store::{Goal, GoalPatch, GoalStatus, GoalStore, GoalTermMatcher, NewGoal, TaskCounts};
pub use person_duplicates::{find_duplicates, DuplicateCandidate};
pub use person_store::{Person, PersonStore, PersonUpsert, DEFAULT_SELF_NAME};
pub use module_store::{
    Module, ModuleMatcher, ModuleOverview, ModulePatch, ModulePath, ModuleRelation, ModuleStore, NewModule,
};
pub use task_store::{
    KanbanTask, NewKanbanTask, PatchKanbanTask, TaskFilter, TaskStatusCounts, TaskStore,
};
pub use knowledge_store::{
    GraphData, GraphStats, KnowledgeLink, KnowledgeNode, KnowledgeSearchHit, KnowledgeStore,
    NewKnowledgeNode, NodeFilter, NodePatch, NodeType, RelationType, SearchScope, TreeNode,
};
pub use surreal_db::{SurrealDb, open_surreal_connection};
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
