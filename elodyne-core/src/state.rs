use std::sync::Arc;

use elodyne_memory::{CanvasSettingsStore, KanbanStore, KnowledgeStore};

use crate::routes::canvas::{CanvasChannel, CanvasState, PendingLayout};
use crate::routes::mcp_sse::McpSessions;

#[derive(Clone)]
pub struct AppState {
    pub store:           Arc<KnowledgeStore>,
    pub canvas_settings: Arc<CanvasSettingsStore>,
    pub kanban:          Arc<KanbanStore>,
    pub user_id:         String,
    pub mcp_sessions:    McpSessions,
    pub canvas_channel:  CanvasChannel,
    pub canvas_state:    CanvasState,
    pub pending_layout:  PendingLayout,
}
