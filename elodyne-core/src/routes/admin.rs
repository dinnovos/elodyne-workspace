// Admin endpoints — development/debug only.
//
//   POST /api/v1/admin/reset   — wipe all user data from every table

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde_json::json;

use crate::state::AppState;

// NOTE: "users" is intentionally excluded from full wipe — deleting it triggers
// the onboarding wizard on reload, which immediately recreates all the nodes we just
// cleared. Instead we reset only root_node_id so the wizard re-runs cleanly.
const TABLES: &[&str] = &[
    "work_session_logs",
    "work_sessions",
    "agent_learnings",
    "links",
    "knowledge_node",
    "kanban_tasks",
    "projects",
    "canvas_settings",
    "span_buffer",
];

/// POST /api/v1/admin/reset
///
/// Deletes all records from every user-data table. The schema definitions
/// (DEFINE TABLE / DEFINE FIELD) are preserved — only rows are removed.
/// Intended for development resets; does NOT require stopping the server.
pub async fn reset(State(state): State<AppState>) -> impl IntoResponse {
    let mut deleted: Vec<(&str, usize)> = Vec::new();
    let mut errors:  Vec<String>        = Vec::new();

    for table in TABLES {
        let sql = format!("DELETE {table} RETURN BEFORE");
        match state.db.query(sql).await {
            Err(e) => {
                errors.push(format!("{table}: {e}"));
            }
            Ok(mut res) => {
                let rows: Vec<serde_json::Value> = res.take(0).unwrap_or_default();
                deleted.push((table, rows.len()));
            }
        }
    }

    // Reset root_node_id and onboarding_completed so the wizard re-runs cleanly.
    let _ = state.db.query(
        "UPDATE users:local SET root_node_id = NONE, onboarding_completed = false, updated_at = time::now()"
    ).await;

    // Reset canvas state in memory too (layout will be gone after frontend refresh).
    *state.canvas_state.lock().await   = None;
    *state.pending_layout.lock().await = None;

    // 1) Tell widgets to refetch immediately (even if reload doesn't arrive in time).
    let data_changed = json!({
        "type": "event",
        "event_type": "data.changed",
        "payload": { "resource": "*" }
    });
    let _ = state.canvas_channel.send(data_changed.to_string());

    // 2) Tell clients to clear all persisted state and reload.
    let reset_event = json!({
        "type": "event",
        "event_type": "system.reset",
        "payload": { "reason": "admin_reset" }
    });
    let _ = state.canvas_channel.send(reset_event.to_string());

    let total: usize = deleted.iter().map(|(_, n)| n).sum();

    let status = if errors.is_empty() { StatusCode::OK } else { StatusCode::MULTI_STATUS };

    (status, Json(serde_json::json!({
        "ok":      errors.is_empty(),
        "deleted": deleted.iter().map(|(t, n)| serde_json::json!({ "table": t, "count": n })).collect::<Vec<_>>(),
        "total":   total,
        "errors":  errors,
    })))
}
