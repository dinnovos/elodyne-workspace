// Canvas events — the server's push channel to the app.
//
//   GET /api/v1/canvas/ws   WebSocket the app keeps open; the server sends events on it:
//       data.changed   { resource }                        widgets refresh what changed
//       agent.activity { agent_name, action, detail? }     toast and title bar presence
//       system.reset   {}                                  the database was wiped
//
// The desktop layout belongs to the app (saved locally); the server neither stores nor sends it.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::extract::{State, ws::{Message, WebSocket, WebSocketUpgrade}};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::json;
use tokio::sync::broadcast;

use crate::state::AppState;

const MAX_WS_CLIENTS: usize = 20;

static ACTIVE_WS_CLIENTS: AtomicUsize = AtomicUsize::new(0);

/// Broadcast channel for events to every connected app window.
pub type CanvasChannel = Arc<broadcast::Sender<String>>;

pub fn new_canvas_channel() -> CanvasChannel {
    let (tx, _) = broadcast::channel(256);
    Arc::new(tx)
}

/// Broadcast a `data.changed` event to all connected canvas clients.
///
/// Single entry point for cross-resource notifications — call from anywhere
/// after a mutation so widgets refresh without polling. The `resource` value
/// is delivered verbatim to the frontend (e.g. "memory",
/// "projects", "*"); widgets choose whether to react.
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
/// "Claude added a review item". The payload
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
// GET /api/v1/canvas/ws
// ---------------------------------------------------------------------------

pub async fn canvas_ws_handler(
    ws:           WebSocketUpgrade,
    headers:      HeaderMap,
    State(state): State<AppState>,
) -> Response {
    if !crate::local_only::is_loopback_host(&headers) {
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

    loop {
        tokio::select! {
            result = rx.recv() => match result {
                Ok(msg) => {
                    if socket.send(Message::Text(msg.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
                Err(broadcast::error::RecvError::Lagged(n)) => {
                    tracing::warn!(dropped = n, "canvas broadcast lagged — messages dropped");
                }
            },
            // The app sends nothing; reading only notices when it goes away.
            frame = socket.recv() => match frame {
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                _ => {}
            },
        }
    }

    ACTIVE_WS_CLIENTS.fetch_sub(1, Ordering::Relaxed);
    tracing::info!("canvas WebSocket disconnected");
}
