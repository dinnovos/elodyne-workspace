// elodyne-core — knowledge graph + MCP SSE sidecar.
//
// Runs on port 3335 (or ELODYNE_PORT env var).
// Data stored at ~/.elodyne/core-db/ (or ELODYNE_DB_PATH env var).
//
// Endpoints:
//   GET  /api/v1/knowledge/nodes           list nodes
//   POST /api/v1/knowledge/nodes           create node
//   ...  (full CRUD — see routes/knowledge.rs)
//   GET  /api/v1/canvas/ws                 Canvas WebSocket (declarative layout)
//   GET  /api/v1/terminal/ws               Terminal PTY WebSocket
//   GET  /api/v1/canvas/state              Last canvas state from frontend
//   PUT  /api/v1/canvas/layout             Push desired layout to frontend
//   POST /api/v1/canvas/event              Push real-time event to frontend
//   GET  /api/v1/mcp/sse                   MCP SSE transport
//   POST /api/v1/mcp/messages              MCP message handler
//   GET  /api/v1/health                    health check

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::{HeaderValue, Method};
use axum::middleware;
use axum::routing::{delete, get, patch, post, put};
use tokio::sync::Semaphore;
use tower_http::cors::CorsLayer;
use tracing_subscriber::EnvFilter;

mod agent_config;
mod git_reader;
mod local_only;
mod routes;
mod state;

use routes::{activity, admin, goals, home, reviews, canvas, claude_integration, hooks, kanban, knowledge, learnings, mcp, mcp_sse, modules, people, projects, settings, terminal, users, work_sessions};
use state::AppState;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();

    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::from_default_env()
            .add_directive("elodyne_core=info".parse()?)
            .add_directive("elodyne_memory=info".parse()?))
        .init();

    let port: u16 = std::env::var("ELODYNE_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3335);

    let user_id = std::env::var("ELODYNE_USER_ID")
        .unwrap_or_else(|_| "local-user".to_string());

    let db_path = std::env::var("ELODYNE_DB_PATH").unwrap_or_else(|_| {
        std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .map(|h| format!("{h}/.elodyne/core-db"))
            .unwrap_or_else(|_| ".elodyne/core-db".to_string())
    });

    tracing::info!(port = port, db = %db_path, user_id = %user_id, "elodyne-core starting");

    let surreal = elodyne_memory::open_surreal_connection(std::path::Path::new(&db_path)).await
        .map_err(|e| anyhow::anyhow!("failed to open SurrealDB at {db_path}: {e}"))?;

    let store           = Arc::new(elodyne_memory::KnowledgeStore::new(surreal.clone()));
    let canvas_settings = Arc::new(elodyne_memory::CanvasSettingsStore::new(surreal.clone()));
    let app_settings    = Arc::new(elodyne_memory::AppSettingsStore::new(surreal.clone()));
    let projects        = Arc::new(elodyne_memory::ProjectStore::new(surreal.clone()));
    let modules         = Arc::new(elodyne_memory::ModuleStore::new(surreal.clone(), (*store).clone()));
    let people          = Arc::new(elodyne_memory::PersonStore::new(surreal.clone()));
    let activity        = Arc::new(elodyne_memory::ActivityStore::new(surreal.clone()));
    let goals           = Arc::new(elodyne_memory::GoalStore::new(surreal.clone(), (*store).clone()));
    let reviews         = Arc::new(elodyne_memory::ReviewStore::new(surreal.clone()));
    let tasks           = Arc::new(elodyne_memory::TaskStore::new(surreal.clone()));
    let learnings       = Arc::new(elodyne_memory::AgentLearningsStore::new(surreal.clone()));
    let users_store     = Arc::new(elodyne_memory::UserStore::new(surreal.clone()));
    let work_sessions   = Arc::new(elodyne_memory::WorkSessionStore::new(surreal.clone()));

    let state = AppState {
        db: surreal,
        store,
        canvas_settings,
        app_settings,
        projects,
        modules,
        people,
        activity,
        goals,
        reviews,
        git_import_lock: Arc::new(tokio::sync::Mutex::new(())),
        tasks,
        learnings,
        users: users_store,
        work_sessions,
        user_id,
        mcp_sessions:   mcp_sse::new_sessions(),
        canvas_channel: canvas::new_canvas_channel(),
        canvas_state:   canvas::new_canvas_state(),
        pending_layout: canvas::new_pending_layout(),
        tool_semaphore: Arc::new(Semaphore::new(8)),
        // Filled in by `restore_embeddings_on_boot` below, off the startup path.
        embedding_provider: Arc::new(tokio::sync::RwLock::new(None)),
        settings_write_lock: Arc::new(tokio::sync::Mutex::new(())),
        port,
    };

    // Verifying the embedding provider may wait on Ollama; never delay serving for it.
    {
        let state = state.clone();
        tokio::spawn(async move { settings::restore_embeddings_on_boot(&state).await });
    }

    let cors = CorsLayer::new()
        .allow_origin(local_only::ALLOWED_ORIGINS.iter().map(|o| HeaderValue::from_static(o)).collect::<Vec<_>>())
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE, Method::PUT, Method::OPTIONS])
        .allow_headers(tower_http::cors::Any);

    // Clone before state is consumed by the router.
    let ws_store_ttl = Arc::clone(&state.work_sessions);

    let app = Router::new()
        // Health + system info
        .route("/api/v1/health",       get(health))
        .route("/api/v1/system/info",  get(system_info))
        // Knowledge graph
        .route("/api/v1/knowledge/nodes",                 get(knowledge::list_nodes).post(knowledge::create_node))
        .route("/api/v1/knowledge/nodes/{id}",             get(knowledge::get_node).patch(knowledge::update_node).delete(knowledge::archive_node))
        .route("/api/v1/knowledge/nodes/{id}/edges",       get(knowledge::get_edges))
        .route("/api/v1/knowledge/nodes/{id}/backlinks",   get(knowledge::get_backlinks))
        .route("/api/v1/knowledge/links",                 post(knowledge::create_link))
        .route("/api/v1/knowledge/links/{id}",             delete(knowledge::delete_link))
        .route("/api/v1/knowledge/search",                get(knowledge::search_nodes))
        .route("/api/v1/knowledge/graph",                 get(knowledge::get_full_graph))
        .route("/api/v1/knowledge/graph/{id}/local",       get(knowledge::get_local_graph))
        .route("/api/v1/knowledge/stats",                 get(knowledge::get_stats))
        .route("/api/v1/knowledge/tree",                  get(knowledge::get_tree))
        .route("/api/v1/knowledge/inbox",                 get(knowledge::get_inbox))
        .route("/api/v1/knowledge/daily/{date}",           get(knowledge::get_or_create_daily))
        // Projects (master)
        .route("/api/v1/projects",                 get(projects::list).post(projects::create))
        .route("/api/v1/projects/resolve",         post(projects::resolve))
        .route("/api/v1/projects/{id}",            get(projects::get).patch(projects::update).delete(projects::delete))
        .route("/api/v1/projects/{id}/roots",      get(projects::list_roots).post(projects::add_root))
        .route("/api/v1/projects/{id}/roots/{root_id}", axum::routing::patch(projects::update_root).delete(projects::remove_root))
        .route("/api/v1/projects/{id}/modules",    get(modules::list).post(modules::create))
        .route("/api/v1/modules/{id}",             axum::routing::patch(modules::update).delete(modules::delete))
        .route("/api/v1/people",                   get(people::list).post(people::create))
        .route("/api/v1/projects/{id}/activity",   get(activity::list))
        .route("/api/v1/projects/{id}/activity/refresh", post(activity::refresh))
        .route("/api/v1/projects/{id}/branches",   get(activity::branches))
        .route("/api/v1/projects/{id}/goals",      get(goals::list).post(goals::create))
        .route("/api/v1/goals/{id}",               axum::routing::patch(goals::update).delete(goals::delete))
        .route("/api/v1/goals/{id}/activity",      post(goals::link_activity))
        .route("/api/v1/projects/{id}/reviews",    get(reviews::list))
        .route("/api/v1/home",                     get(home::home))
        .route("/api/v1/reviews/{id}/resolve",     post(reviews::resolve))
        .route("/api/v1/people/{id}",              axum::routing::patch(people::update))
        .route("/api/v1/people/{id}/merge",        post(people::merge))
        // Tasks (flat — individual knowledge_node records with node_type='task')
        .route("/api/v1/tasks",              get(kanban::list_tasks).post(kanban::create_task))
        .route("/api/v1/tasks/tags",         get(kanban::list_tags))
        .route("/api/v1/tasks/reorder",      post(kanban::reorder_tasks))
        .route("/api/v1/tasks/{id}",         get(kanban::get_task).patch(kanban::update_task).delete(kanban::delete_task))
        .route("/api/v1/tasks/{id}/move",    post(kanban::move_task))
        // Canvas control (declarative)
        .route("/api/v1/canvas/ws",                       get(canvas::canvas_ws_handler))
        .route("/api/v1/canvas/state",                    get(canvas::get_state))
        .route("/api/v1/canvas/layout",                   put(canvas::set_layout).layer(DefaultBodyLimit::max(256 * 1024)))
        .route("/api/v1/canvas/event",                    post(canvas::send_event))
        // Terminal PTY
        .route("/api/v1/terminal/ws",                     get(terminal::terminal_ws_handler))
        // MCP SSE transport
        .route("/api/v1/mcp/sse",                         get(mcp_sse::mcp_sse_handler))
        .route("/api/v1/mcp/messages",                    post(mcp_sse::mcp_messages_handler).layer(DefaultBodyLimit::max(256 * 1024)))
        // Claude Code hooks (SessionStart/PostToolUse/SessionEnd)
        .route("/api/v1/hooks/session-start",             post(hooks::session_start))
        .route("/api/v1/hooks/post-tool-use",             post(hooks::post_tool_use))
        .route("/api/v1/hooks/session-end",               post(hooks::session_end))
        // Agent learnings
        .route("/api/v1/learnings",                       get(learnings::list).post(learnings::create))
        .route("/api/v1/learnings/search",                get(learnings::search))
        .route("/api/v1/learnings/{id}",                  patch(learnings::update).delete(learnings::delete))
        // Work sessions (agent work log)
        .route("/api/v1/work-sessions",            get(work_sessions::list).post(work_sessions::create))
        .route("/api/v1/work-sessions/{id}",       get(work_sessions::get_one).delete(work_sessions::delete))
        .route("/api/v1/work-sessions/{id}/logs",  get(work_sessions::get_logs))
        // User profile + onboarding
        .route("/api/v1/user",                            get(users::get_user).post(users::create_user).patch(users::update_user))
        // App settings (embedding provider configuration)
        .route("/api/v1/settings",                        get(settings::get_settings).put(settings::put_settings))
        // Claude Code integration (MCP + skill registration)
        .route("/api/v1/claude/status",                   get(claude_integration::get_status))
        .route("/api/v1/claude/connect",                  post(claude_integration::connect))
        // Admin / dev tools
        .route("/api/v1/admin/reset",                     post(admin::reset))
        // MCP REST (debug)
        .route("/api/v1/mcp/tools",                       get(mcp::list_tools))
        .route("/api/v1/mcp/call",                        post(mcp::call_tool).layer(DefaultBodyLimit::max(256 * 1024)))
        .layer(cors)
        .layer(middleware::from_fn(local_only::require_loopback_host))
        .with_state(state);

    write_mcp_config(port);

    // Background job: close work sessions inactive for more than 30 minutes.
    {
        let ws_store = ws_store_ttl;
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(tokio::time::Duration::from_secs(300));
            loop {
                interval.tick().await;
                match ws_store.expire_inactive(30).await {
                    Ok(0)  => {}
                    Ok(n)  => tracing::info!(count = n, "TTL: closed inactive work sessions"),
                    Err(e) => tracing::warn!(error = %e, "TTL: expire_inactive failed"),
                }
            }
        });
    }

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    tracing::info!(addr = %addr, "listening");

    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            tokio::signal::ctrl_c().await.ok();
            tracing::info!("shutdown signal received, draining connections…");
        })
        .await?;

    Ok(())
}

async fn health() -> axum::response::Json<serde_json::Value> {
    axum::response::Json(serde_json::json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn system_info() -> axum::response::Json<serde_json::Value> {
    axum::response::Json(serde_json::json!({
        "platform":        std::env::consts::OS,
        "mcp_config_path": mcp_config_path(),
    }))
}

// ---------------------------------------------------------------------------
// MCP config helpers
// ---------------------------------------------------------------------------

fn elodyne_home() -> String {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(|h| format!("{h}/.elodyne"))
        .unwrap_or_else(|_| ".elodyne".to_string())
}

fn mcp_config_path() -> String {
    format!("{}/mcp-config.json", elodyne_home())
}

// Write ~/.elodyne/mcp-config.json at startup.
// This file documents the MCP server URL for reference — agents and users
// can point any MCP-compatible CLI to it for one-time setup.
fn write_mcp_config(port: u16) {
    let path_str = mcp_config_path();
    let path     = std::path::Path::new(&path_str);

    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            tracing::warn!("mcp-config: could not create dir: {e}");
            return;
        }
    }

    let config = serde_json::json!({
        "mcpServers": {
            "elodyne": {
                "type": "sse",
                "url":  format!("http://localhost:{port}/api/v1/mcp/sse")
            }
        }
    });

    match serde_json::to_string_pretty(&config) {
        Ok(content) => match std::fs::write(path, content) {
            Ok(_)  => tracing::info!(path = %path_str, "mcp-config.json written"),
            Err(e) => tracing::warn!("mcp-config: write failed: {e}"),
        },
        Err(e) => tracing::warn!("mcp-config: serialize failed: {e}"),
    }
}

