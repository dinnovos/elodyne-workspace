// Canvas control — WebSocket relay + REST endpoints.
//
//   GET  /api/v1/canvas/ws      WebSocket — frontend connects here
//   GET  /api/v1/canvas/state   Last known canvas state (from frontend)
//   PUT  /api/v1/canvas/layout  Push desired layout to connected frontend
//   POST /api/v1/canvas/event   Push a real-time event (chat.inject, etc.)

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::extract::{State, ws::{Message, WebSocket, WebSocketUpgrade}};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use elodyne_memory::NewCanvasSettings;
use serde_json::{Value, json};
use tokio::sync::{Mutex, broadcast};

use crate::state::AppState;

const SAVE_DEBOUNCE_SECS: u64  = 3;
const MAX_WS_CLIENTS:     usize = 20;
const MAX_WS_TEXT_BYTES:  usize = 256 * 1024;
const INACTIVITY_TIMEOUT: Duration = Duration::from_secs(5 * 60);

static ACTIVE_WS_CLIENTS: AtomicUsize = AtomicUsize::new(0);

fn is_local_host(headers: &HeaderMap) -> bool {
    headers.get("host")
        .and_then(|v| v.to_str().ok())
        .map(|h| {
            let host = h.split(':').next().unwrap_or("");
            matches!(host, "localhost" | "127.0.0.1")
        })
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Channel types (shared via AppState)
// ---------------------------------------------------------------------------

/// Broadcast channel — sends JSON strings to all connected frontend clients.
pub type CanvasChannel = Arc<broadcast::Sender<String>>;

/// Last canvas state snapshot received from the frontend.
pub type CanvasState = Arc<Mutex<Option<Value>>>;

/// Last desired layout set by the agent — replayed on reconnect.
pub type PendingLayout = Arc<Mutex<Option<Value>>>;

pub fn new_canvas_channel() -> CanvasChannel {
    let (tx, _) = broadcast::channel(64);
    Arc::new(tx)
}

pub fn new_canvas_state() -> CanvasState {
    Arc::new(Mutex::new(None))
}

pub fn new_pending_layout() -> PendingLayout {
    Arc::new(Mutex::new(None))
}

/// Broadcast a `data.changed` event to all connected canvas clients.
///
/// Single entry point for cross-resource notifications — call from anywhere
/// after a mutation so widgets refresh without polling. The `resource` value
/// is delivered verbatim to the frontend (e.g. "knowledge", "kanban",
/// "learnings", "*"); widgets choose whether to react.
///
/// Returns the number of clients that received the message; 0 means no
/// frontend was connected (the mutation still succeeded).
pub fn broadcast_data_changed(channel: &CanvasChannel, resource: &str) -> usize {
    let msg = json!({
        "type": "event",
        "event_type": "data.changed",
        "payload": { "resource": resource }
    })
    .to_string();
    channel.send(msg).unwrap_or(0)
}

/// Notify the canvas of a generic agent activity (toast surface).
///
/// Sends an `agent.activity` event so the frontend can render a discreet
/// notification chip. Use for user-visible side effects of MCP tools, e.g.
/// "Claude saved a learning", "Gemini deleted a knowledge node". The payload
/// shape is intentionally minimal — extra context goes in the `detail` field.
pub fn broadcast_agent_activity(
    channel:    &CanvasChannel,
    agent_name: &str,
    action:     &str,
    detail:     Option<&str>,
) -> usize {
    let msg = json!({
        "type": "event",
        "event_type": "agent.activity",
        "payload": {
            "agent_name": agent_name,
            "action":     action,
            "detail":     detail,
        }
    })
    .to_string();
    channel.send(msg).unwrap_or(0)
}

// ---------------------------------------------------------------------------
// GET /api/v1/canvas/state
// ---------------------------------------------------------------------------

pub async fn get_state(State(state): State<AppState>) -> impl IntoResponse {
    let guard = state.canvas_state.lock().await;
    match guard.as_ref() {
        Some(canvas) => (StatusCode::OK, Json(canvas.clone())).into_response(),
        None => (StatusCode::OK, Json(json!({ "status": "no_client_connected" }))).into_response(),
    }
}

// ---------------------------------------------------------------------------
// PUT /api/v1/canvas/layout
// ---------------------------------------------------------------------------

pub async fn set_layout(
    State(state): State<AppState>,
    Json(layout): Json<Value>,
) -> impl IntoResponse {
    *state.pending_layout.lock().await = Some(layout.clone());
    let msg = json!({ "type": "set_layout", "layout": layout }).to_string();
    let clients = state.canvas_channel.send(msg).unwrap_or(0);
    (StatusCode::OK, Json(json!({ "ok": true, "clients": clients }))).into_response()
}

// ---------------------------------------------------------------------------
// POST /api/v1/canvas/event
// ---------------------------------------------------------------------------

pub async fn send_event(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let event_type = body.get("event_type").and_then(|v| v.as_str()).unwrap_or("");
    let payload = body.get("payload").cloned().unwrap_or(Value::Null);
    let msg = json!({ "type": "event", "event_type": event_type, "payload": payload }).to_string();
    let clients = state.canvas_channel.send(msg).unwrap_or(0);
    (StatusCode::OK, Json(json!({ "ok": true, "clients": clients }))).into_response()
}

// ---------------------------------------------------------------------------
// GET /api/v1/canvas/ws — WebSocket upgrade
// ---------------------------------------------------------------------------

pub async fn canvas_ws_handler(
    ws:           WebSocketUpgrade,
    headers:      HeaderMap,
    State(state): State<AppState>,
) -> Response {
    if !is_local_host(&headers) {
        return (StatusCode::FORBIDDEN, "host not allowed").into_response();
    }
    if ACTIVE_WS_CLIENTS.load(Ordering::Relaxed) >= MAX_WS_CLIENTS {
        return (StatusCode::SERVICE_UNAVAILABLE, "too many connections").into_response();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(mut socket: WebSocket, state: AppState) {
    ACTIVE_WS_CLIENTS.fetch_add(1, Ordering::Relaxed);
    tracing::info!("canvas WebSocket connected");
    let mut rx = state.canvas_channel.subscribe();

    // On connect: load persisted settings from DB and send as set_layout.
    // This restores the canvas to its last saved state on every reconnect.
    match state.canvas_settings.load(&state.user_id).await {
        Ok(Some(saved)) => {
            let layout = json!({
                "theme":      saved.theme,
                "background": saved.background,
                "widgets":    saved.layout.get("widgets").cloned().unwrap_or(Value::Array(vec![])),
            });
            let msg = json!({ "type": "set_layout", "layout": layout }).to_string();
            if socket.send(Message::Text(msg.into())).await.is_err() {
                return;
            }
            // Update in-memory pending_layout to keep it in sync
            *state.pending_layout.lock().await = Some(layout);
        }
        Ok(None) => {
            // No saved settings yet — replay agent's pending layout if any
            if let Some(layout) = state.pending_layout.lock().await.as_ref() {
                let msg = json!({ "type": "set_layout", "layout": layout }).to_string();
                if socket.send(Message::Text(msg.into())).await.is_err() {
                    return;
                }
            }
        }
        Err(e) => {
            tracing::warn!("failed to load canvas settings: {e}");
            // Fall back to pending layout
            if let Some(layout) = state.pending_layout.lock().await.as_ref() {
                let msg = json!({ "type": "set_layout", "layout": layout }).to_string();
                let _ = socket.send(Message::Text(msg.into())).await;
            }
        }
    }

    // Debounce timer for DB saves — we track a pending save task handle.
    let save_handle: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>> =
        Arc::new(Mutex::new(None));

    loop {
        tokio::select! {
            // Inactivity watchdog — disconnect zombie connections.
            _ = tokio::time::sleep(INACTIVITY_TIMEOUT) => {
                tracing::info!("canvas WebSocket inactivity timeout, disconnecting");
                break;
            }

            // Broadcast → frontend
            result = rx.recv() => {
                match result {
                    Ok(msg) => {
                        if socket.send(Message::Text(msg.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        tracing::warn!(dropped = n, "canvas broadcast lagged — messages dropped");
                        continue;
                    }
                }
            }

            // Frontend → server
            frame = socket.recv() => {
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        if text.len() > MAX_WS_TEXT_BYTES {
                            tracing::warn!(bytes = text.len(), "canvas WS: oversized message, dropping");
                            continue;
                        }
                        if let Ok(val) = serde_json::from_str::<Value>(&text) {
                            if val.get("type").and_then(|t| t.as_str()) == Some("state") {
                                if let Some(canvas) = val.get("canvas") {
                                    tracing::debug!("canvas state snapshot received from frontend");
                                    *state.canvas_state.lock().await = Some(canvas.clone());

                                    // Extract theme, background, and layout for persistence.
                                    let theme = canvas
                                        .get("theme")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("dark")
                                        .to_string();
                                    let background = canvas
                                        .get("background")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("none")
                                        .to_string();
                                    let layout_val = canvas.clone();
                                    let user_id    = state.user_id.clone();
                                    let cs_store   = state.canvas_settings.clone();

                                    // Cancel any pending save and schedule a new one.
                                    let mut guard = save_handle.lock().await;
                                    if let Some(h) = guard.take() {
                                        h.abort();
                                    }
                                    *guard = Some(tokio::spawn(async move {
                                        tokio::time::sleep(Duration::from_secs(SAVE_DEBOUNCE_SECS)).await;
                                        let settings = NewCanvasSettings {
                                            user_id,
                                            theme,
                                            background,
                                            layout: layout_val,
                                        };
                                        if let Err(e) = cs_store.save(settings).await {
                                            tracing::warn!("canvas_settings save failed: {e}");
                                        }
                                    }));
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    ACTIVE_WS_CLIENTS.fetch_sub(1, Ordering::Relaxed);
    tracing::info!("canvas WebSocket disconnected");

    // Socket closed — abort any pending save (data already sent before close).
    if let Some(h) = save_handle.lock().await.take() {
        h.abort();
    }
}
