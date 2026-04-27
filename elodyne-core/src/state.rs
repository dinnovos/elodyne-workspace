use std::sync::Arc;

use elodyne_memory::KnowledgeStore;

use crate::routes::canvas::{CanvasChannel, CanvasState, PendingLayout};
use crate::routes::mcp_sse::McpSessions;

#[derive(Clone)]
pub struct AppState {
    pub store: Arc<KnowledgeStore>,
    pub user_id: String,
    pub mcp_sessions: McpSessions,
    pub canvas_channel: CanvasChannel,
    pub canvas_state: CanvasState,
    pub pending_layout: PendingLayout,
}
