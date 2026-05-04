use std::sync::Arc;

use elodyne_memory::{
    AgentLearningsStore, CanvasSettingsStore, KnowledgeStore, ProjectStore,
    SurrealDb, TaskStore, UserStore, WorkSessionStore,
};
use tokio::sync::Semaphore;

use crate::routes::canvas::{CanvasChannel, CanvasState, PendingLayout};
use crate::routes::mcp_sse::McpSessions;

#[derive(Clone)]
pub struct AppState {
    pub db:              SurrealDb,
    pub store:           Arc<KnowledgeStore>,
    pub canvas_settings: Arc<CanvasSettingsStore>,
    pub projects:        Arc<ProjectStore>,
    pub tasks:           Arc<TaskStore>,
    pub learnings:       Arc<AgentLearningsStore>,
    pub users:           Arc<UserStore>,
    pub work_sessions:   Arc<WorkSessionStore>,
    pub user_id:         String,
    pub mcp_sessions:    McpSessions,
    pub canvas_channel:  CanvasChannel,
    pub canvas_state:    CanvasState,
    pub pending_layout:  PendingLayout,
    /// Limits concurrent MCP tool calls to avoid overloading the DB.
    pub tool_semaphore:  Arc<Semaphore>,
    pub port:            u16,
}
