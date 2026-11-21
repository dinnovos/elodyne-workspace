use std::sync::Arc;

use elodyne_memory::{
    ActivityStore, AgentLearningsStore, AppSettingsStore, GoalStore, ReviewStore, CanvasSettingsStore, EmbeddingProvider,
    KnowledgeStore, ModuleStore, PersonStore, ProjectStore, SurrealDb, TaskStore, UserStore, WorkSessionStore,
};
use tokio::sync::{Mutex, RwLock, Semaphore};

use crate::routes::canvas::{CanvasChannel, CanvasState, PendingLayout};
use crate::routes::mcp_sse::McpSessions;

/// The currently active embedding provider, if any is configured. Held behind a `RwLock`
/// so `PUT /api/v1/settings` can hot-swap it without restarting the server.
pub type ActiveEmbeddingProvider = Arc<RwLock<Option<Arc<dyn EmbeddingProvider>>>>;

#[derive(Clone)]
pub struct AppState {
    pub db:                  SurrealDb,
    pub store:               Arc<KnowledgeStore>,
    pub canvas_settings:     Arc<CanvasSettingsStore>,
    pub app_settings:        Arc<AppSettingsStore>,
    pub projects:            Arc<ProjectStore>,
    pub modules:             Arc<ModuleStore>,
    pub people:              Arc<PersonStore>,
    pub activity:            Arc<ActivityStore>,
    pub goals:               Arc<GoalStore>,
    pub reviews:             Arc<ReviewStore>,
    /// Serializes git imports so two never interleave on the same data.
    pub git_import_lock:     Arc<Mutex<()>>,
    pub tasks:               Arc<TaskStore>,
    pub learnings:           Arc<AgentLearningsStore>,
    pub users:               Arc<UserStore>,
    pub work_sessions:       Arc<WorkSessionStore>,
    pub user_id:             String,
    pub mcp_sessions:        McpSessions,
    pub canvas_channel:      CanvasChannel,
    pub canvas_state:        CanvasState,
    pub pending_layout:      PendingLayout,
    /// Limits concurrent MCP tool calls to avoid overloading the DB.
    pub tool_semaphore:      Arc<Semaphore>,
    pub embedding_provider:  ActiveEmbeddingProvider,
    /// Serializes `PUT /api/v1/settings` so two concurrent requests can't leave the
    /// persisted row and the in-memory `embedding_provider` reflecting different writes.
    pub settings_write_lock: Arc<Mutex<()>>,
    pub port:                u16,
}
