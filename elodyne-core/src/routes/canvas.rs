// Canvas control — WebSocket relay + REST endpoints.
//
//   GET  /api/v1/canvas/ws      WebSocket — frontend connects here
//   GET  /api/v1/canvas/state   Last known canvas state (from frontend)
//   PUT  /api/v1/canvas/layout  Push desired layout to connected frontend
//   POST /api/v1/canvas/event   Push a real-time event (chat.inject, etc.)

use std::sync::Arc;

use axum::extract::{State, ws::{Message, WebSocket, WebSocketUpgrade}};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde_json::{Value, json};
use tokio::sync::{Mutex, broadcast};

use crate::state::AppState;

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
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
) -> Response {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(mut socket: WebSocket, state: AppState) {
    let mut rx = state.canvas_channel.subscribe();

    // Replay pending layout so the frontend applies it immediately on connect.
    if let Some(layout) = state.pending_layout.lock().await.as_ref() {
        let msg = json!({ "type": "set_layout", "layout": layout }).to_string();
        if socket.send(Message::Text(msg.into())).await.is_err() {
            return;
        }
    }

    loop {
        tokio::select! {
            // Broadcast → frontend
            result = rx.recv() => {
                match result {
                    Ok(msg) => {
                        if socket.send(Message::Text(msg.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                }
            }

            // Frontend → server
            frame = socket.recv() => {
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(val) = serde_json::from_str::<Value>(&text) {
                            if val.get("type").and_then(|t| t.as_str()) == Some("state") {
                                if let Some(canvas) = val.get("canvas") {
                                    *state.canvas_state.lock().await = Some(canvas.clone());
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
}
