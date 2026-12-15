// elodyne-core — project memory + MCP sidecar.
//
// Runs on port 3335 (or ELODYNE_PORT env var).
// Data stored at ~/.elodyne/core-db/ (or ELODYNE_DB_PATH env var).
//
// Endpoints:
//   POST /api/v1/entities                  save an entity by hand (see routes/entities.rs)
//   GET  /api/v1/canvas/ws                 Events to the app (data changed, agent activity)
//   GET  /api/v1/terminal/ws               Terminal PTY WebSocket (sessions outlive the widget)
//   POST /mcp                              MCP endpoint (Streamable HTTP)
//   GET  /api/v1/health                    health check
//   POST /api/v1/admin/shutdown            stop the server (ends the terminals first)

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::{HeaderValue, Method};
use axum::middleware;
use axum::routing::{get, post};
use tokio::sync::Semaphore;
use tower_http::cors::CorsLayer;
use tracing_subscriber::EnvFilter;

mod agent_config;
mod attachments;
mod git_reader;
mod local_only;
mod message_images;
mod project_files;
mod routes;
mod skills;
mod sources;
mod state;
mod transcripts;

use routes::{activity, admin, reviews, canvas, claude_integration, conversations, entities, files, graph, history, hooks, mcp, mcp_http, people, projects, settings, terminal, users};
use state::AppState;

const MAX_DIAGRAM_BYTES_VAR: &str = "ELODYNE_MAX_DIAGRAM_BYTES";
const MAX_DIAGRAM_NODES_VAR: &str = "ELODYNE_MAX_DIAGRAM_NODES";
const MAX_DIAGRAM_EDGES_VAR: &str = "ELODYNE_MAX_DIAGRAM_EDGES";

/// The size limits of a diagram's spec, from the environment (a bad value is said and the default kept).
fn diagram_limits_from_env() -> elodyne_memory::DiagramLimits {
    let defaults = elodyne_memory::DiagramLimits::default();
    elodyne_memory::DiagramLimits {
        max_bytes: attachments::positive_from_env(MAX_DIAGRAM_BYTES_VAR, defaults.max_bytes),
        max_nodes: attachments::positive_from_env(MAX_DIAGRAM_NODES_VAR, defaults.max_nodes),
        max_edges: attachments::positive_from_env(MAX_DIAGRAM_EDGES_VAR, defaults.max_edges),
    }
}

/// How often the files kept for the terminals are checked against their age and total size.
const ATTACHMENT_SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);

/// After a stop is asked for, how long the server waits for terminals to end and connections to
/// drain before it exits regardless.
const SHUTDOWN_FORCE_AFTER: std::time::Duration = std::time::Duration::from_secs(8);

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

    let entities        = Arc::new(elodyne_memory::EntityStore::new(surreal.clone()).with_diagram_limits(diagram_limits_from_env()));
    let app_settings    = Arc::new(elodyne_memory::AppSettingsStore::new(surreal.clone()));
    let projects        = Arc::new(elodyne_memory::ProjectStore::new(surreal.clone()));
    let components      = Arc::new(elodyne_memory::ComponentStore::new(surreal.clone()));
    let people          = Arc::new(elodyne_memory::PersonStore::new(surreal.clone()));
    let activity        = Arc::new(elodyne_memory::ActivityStore::new(surreal.clone()));
    let reviews         = Arc::new(elodyne_memory::ReviewStore::new(surreal.clone()));
    let transcripts     = Arc::new(elodyne_memory::TranscriptStore::new(surreal.clone()));
    let users_store     = Arc::new(elodyne_memory::UserStore::new(surreal.clone()));

    let state = AppState {
        db: surreal,
        entities,
        app_settings,
        projects,
        components,
        people,
        activity,
        reviews,
        transcripts,
        copies: Arc::new(transcripts::Copies::default()),
        git_import_lock: Arc::new(tokio::sync::Mutex::new(())),
        users: users_store,
        attachments: attachments::Attachments::from_env(std::path::Path::new(&db_path)),
        sources: sources::Sources::from_env(),
        project_files: project_files::ProjectFiles::from_env(),
        user_id,
        canvas_channel: canvas::new_canvas_channel(),
        tool_semaphore: Arc::new(Semaphore::new(8)),
        // Filled in by `restore_embeddings_on_boot` below, off the startup path.
        embedding_provider: Arc::new(tokio::sync::RwLock::new(None)),
        settings_write_lock: Arc::new(tokio::sync::Mutex::new(())),
        port,
    };

    // Local skill copies installed by an earlier version follow this version's text.
    routes::claude_integration::refresh_local_skills();
    if let Some(home) = routes::claude_integration::home_dir() {
        agent_config::refresh_global_hook(&home, port).await;
    }

    // Verifying the embedding provider may wait on Ollama; never delay serving for it.
    {
        let state = state.clone();
        tokio::spawn(async move { settings::restore_embeddings_on_boot(&state).await });
    }

    let cors = CorsLayer::new()
        .allow_origin(local_only::allowed_origins().iter().filter_map(|o| HeaderValue::from_str(o).ok()).collect::<Vec<_>>())
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE, Method::PUT, Method::OPTIONS])
        .allow_headers(tower_http::cors::Any)
        // The page reads a file's hash from this header to say what a save started from.
        .expose_headers([axum::http::header::ETAG]);

    // Old attachments are swept off the startup path; the upload route takes bodies up to the size limit.
    let attachment_limit = state.attachments.max_bytes();
    let source_limit = state.sources.max_bytes();
    let file_limit = state.project_files.max_bytes();
    tokio::spawn({
        let attachments = state.attachments.clone();
        async move {
            let mut every = tokio::time::interval(ATTACHMENT_SWEEP_EVERY);
            loop {
                every.tick().await;
                attachments.sweep().await;
            }
        }
    });

    let app = Router::new()
        // Health + system info
        .route("/api/v1/health",       get(health))
        .route("/api/v1/system/info",  get(system_info))
        // Projects (master)
        .route("/api/v1/projects",                 get(projects::list).post(projects::create))
        .route("/api/v1/projects/resolve",         post(projects::resolve))
        .route("/api/v1/projects/{id}",            get(projects::get).patch(projects::update).delete(projects::delete))
        .route("/api/v1/projects/{id}/roots",      get(projects::list_roots).post(projects::add_root))
        .route("/api/v1/projects/{id}/roots/{root_id}", axum::routing::patch(projects::update_root).delete(projects::remove_root))
        .route("/api/v1/entities",                 post(entities::create))
        .route("/api/v1/entities/{id}",            axum::routing::patch(entities::update).delete(entities::delete))
        .route("/api/v1/entities/{id}/connections", get(history::connections))
        .route("/api/v1/entities/{id}/graph",       get(graph::neighbourhood))
        .route("/api/v1/entities/{id}/used-in/{conversation}", axum::routing::put(routes::sources::link_to_conversation).delete(routes::sources::unlink_from_conversation))
        .route("/api/v1/projects/{id}/entities",   get(history::search))
        .route("/api/v1/projects/{id}/sources",    get(routes::sources::list).post(routes::sources::upload).layer(DefaultBodyLimit::max(source_limit)))
        .route("/api/v1/entities/{id}/detail",     get(history::detail))
        .route("/api/v1/entities/{id}/content",    get(history::content))
        .route("/api/v1/projects/{id}/timeline",   get(history::timeline))
        .route("/api/v1/projects/{id}/timeline/summary", get(history::summary))
        .route("/api/v1/thread",                   get(history::thread))
        .route("/api/v1/people",                   get(people::list).post(people::create))
        .route("/api/v1/projects/{id}/activity",   get(activity::list))
        .route("/api/v1/projects/{id}/activity/refresh", post(activity::refresh))
        .route("/api/v1/projects/{id}/branches",   get(activity::branches))
        .route("/api/v1/projects/{id}/conversations", get(conversations::list))
        .route("/api/v1/projects/{id}/reviews",    get(reviews::list))
        .route("/api/v1/projects/{id}/reviews/count", get(reviews::count))
        .route("/api/v1/reviews/{id}/resolve",     post(reviews::resolve))
        .route("/api/v1/people/{id}",              axum::routing::patch(people::update))
        // Events to the app
        .route("/api/v1/canvas/ws",                       get(canvas::canvas_ws_handler))
        // Terminal PTY
        .route("/api/v1/terminal/ws",                     get(terminal::terminal_ws_handler))
        .route("/api/v1/terminal/sessions/{key}",         axum::routing::delete(terminal::close_session))
        .route("/api/v1/terminal/sessions/{key}/conversations", get(terminal::session_conversations))
        .route("/api/v1/terminal/session-status",         get(terminal::sessions_status))
        .route("/api/v1/terminal/sessions/{key}/attachments", post(routes::attachments::upload).layer(DefaultBodyLimit::max(attachment_limit)))
        .route("/api/v1/projects/{id}/conversations/{session}/messages", get(conversations::messages))
        .route("/api/v1/projects/{id}/conversations/{session}/messages/search", get(conversations::search_messages))
        .route("/api/v1/projects/{id}/conversations/{session}/messages/{seq}/images/{n}", get(conversations::message_image))
        .route("/api/v1/projects/{id}/files", get(files::read_file).put(files::save_file).layer(DefaultBodyLimit::max(file_limit)))
        .route("/api/v1/projects/{id}/tree", get(files::list_tree))
        .route("/api/v1/projects/{id}/tree/search", get(files::search_tree))
        // MCP endpoint for agents (Streamable HTTP)
        .route("/mcp", post(mcp_http::post).get(mcp_http::not_allowed).delete(mcp_http::not_allowed)
            .layer(DefaultBodyLimit::max(256 * 1024)))
        // Claude Code hook (SessionStart briefing)
        .route("/api/v1/hooks/session-start",             post(hooks::session_start))
        // User profile + onboarding
        .route("/api/v1/user",                            get(users::get_user).post(users::create_user).patch(users::update_user))
        // App settings (embedding provider configuration)
        .route("/api/v1/settings",                        get(settings::get_settings).put(settings::put_settings))
        // Claude Code integration (MCP + skill registration)
        .route("/api/v1/claude/status",                   get(claude_integration::get_status))
        .route("/api/v1/claude/connect",                  post(claude_integration::connect))
        // Admin / dev tools
        .route("/api/v1/admin/reset",                     post(admin::reset))
        .route("/api/v1/admin/shutdown",                  post(admin::shutdown))
        // MCP REST (debug)
        .route("/api/v1/mcp/tools",                       get(mcp::list_tools))
        .route("/api/v1/mcp/call",                        post(mcp::call_tool).layer(DefaultBodyLimit::max(256 * 1024)))
        .layer(cors)
        // Inside the host guard and outside CORS: a foreign page's request, preflight or not, never
        // reaches a route (see local_only.rs).
        .layer(middleware::from_fn(local_only::require_allowed_origin))
        .layer(middleware::from_fn(local_only::require_loopback_host))
        .with_state(state);

    write_mcp_config(port);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    tracing::info!(addr = %addr, "listening");

    let listener = tokio::net::TcpListener::bind(addr).await?;
    let serve = axum::serve(listener, app).with_graceful_shutdown(async {
        stop_signal().await;
        tracing::info!("shutdown signal received, ending terminals and draining connections…");
        terminal::close_all_sessions().await;
    });

    // Open WebSockets never end by themselves: past the grace period the server stops anyway.
    tokio::select! {
        result = serve => result?,
        () = async {
            stop_signal().await;
            tokio::time::sleep(SHUTDOWN_FORCE_AFTER).await;
        } => {
            tracing::warn!("connections did not drain in time, exiting");
            std::process::exit(0);
        }
    }

    tracing::info!("elodyne-core stopped");
    Ok(())
}

/// Ctrl+C or `POST /api/v1/admin/shutdown`, whichever comes first.
async fn stop_signal() {
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        () = admin::shutdown_requested() => {}
    }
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
                "type": "http",
                "url":  format!("http://localhost:{port}/mcp")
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

