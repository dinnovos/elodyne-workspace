use std::sync::Arc;

use elodyne_memory::{
    ActivityStore, AppSettingsStore, ReviewStore, EmbeddingProvider,
    ComponentStore, EntityStore, PersonStore, ProjectStore, SurrealDb, TranscriptStore, UserStore,
};
use tokio::sync::{Mutex, RwLock, Semaphore};

use crate::routes::canvas::CanvasChannel;
use crate::transcripts::Copies;

/// The currently active embedding provider, if any is configured. Held behind a `RwLock`
/// so `PUT /api/v1/settings` can hot-swap it without restarting the server.
pub type ActiveEmbeddingProvider = Arc<RwLock<Option<Arc<dyn EmbeddingProvider>>>>;

#[derive(Clone)]
pub struct AppState {
    pub db:                  SurrealDb,
    /// The project memory: entities and relations.
    pub entities:            Arc<EntityStore>,
    pub app_settings:        Arc<AppSettingsStore>,
    pub projects:            Arc<ProjectStore>,
    pub components:          Arc<ComponentStore>,
    pub people:              Arc<PersonStore>,
    pub activity:            Arc<ActivityStore>,
    pub reviews:             Arc<ReviewStore>,
    /// Elodyne's own copy of what was said in each Claude Code conversation.
    pub transcripts:         Arc<TranscriptStore>,
    /// The copies being brought up to date right now.
    pub copies:              Arc<Copies>,
    /// Serializes git imports so two never interleave on the same data.
    pub git_import_lock:     Arc<Mutex<()>>,
    pub users:               Arc<UserStore>,
    /// What people paste into terminals (images), kept for a while in Elodyne's own folder.
    pub attachments:         crate::attachments::Attachments,
    /// The checks and the copy of text files dropped into a project's documents folder.
    pub sources:             crate::sources::Sources,
    /// Reading a file of a project's folders for the viewer.
    pub project_files:       crate::project_files::ProjectFiles,
    pub user_id:             String,
    pub canvas_channel:      CanvasChannel,
    /// Limits concurrent MCP tool calls to avoid overloading the DB.
    pub tool_semaphore:      Arc<Semaphore>,
    pub embedding_provider:  ActiveEmbeddingProvider,
    /// Serializes `PUT /api/v1/settings` so two concurrent requests can't leave the
    /// persisted row and the in-memory `embedding_provider` reflecting different writes.
    pub settings_write_lock: Arc<Mutex<()>>,
    pub port:                u16,
}

#[cfg(test)]
impl AppState {
    /// A state on a throwaway database, for tests of code that spans several stores.
    pub async fn for_tests(dir: &std::path::Path) -> Self {
        let db = elodyne_memory::open_surreal_connection(dir).await.expect("test database");
        Self {
            entities: Arc::new(EntityStore::new(db.clone())),
            app_settings: Arc::new(AppSettingsStore::new(db.clone())),
            projects: Arc::new(ProjectStore::new(db.clone())),
            components: Arc::new(ComponentStore::new(db.clone())),
            people: Arc::new(PersonStore::new(db.clone())),
            activity: Arc::new(ActivityStore::new(db.clone())),
            reviews: Arc::new(ReviewStore::new(db.clone())),
            transcripts: Arc::new(TranscriptStore::new(db.clone())),
            copies: Arc::new(Copies::default()),
            users: Arc::new(UserStore::new(db.clone())),
            attachments: crate::attachments::Attachments::new(
                dir.join("attachments"), 1024 * 1024, std::time::Duration::from_secs(86_400),
            ),
            sources: crate::sources::Sources::new(1024 * 1024),
            project_files: crate::project_files::ProjectFiles::new(1024 * 1024),
            db,
            git_import_lock: Arc::new(Mutex::new(())),
            user_id: "u".to_string(),
            canvas_channel: crate::routes::canvas::new_canvas_channel(),
            tool_semaphore: Arc::new(Semaphore::new(8)),
            embedding_provider: Arc::new(RwLock::new(None)),
            settings_write_lock: Arc::new(Mutex::new(())),
            port: 0,
        }
    }
}
