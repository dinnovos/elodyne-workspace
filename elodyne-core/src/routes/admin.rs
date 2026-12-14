// Admin endpoints.
//
//   POST /api/v1/admin/shutdown — stop the server: ends every terminal (shell and children), drains
//                                 and exits. The desktop app calls it when it quits, or to replace
//                                 a sidecar a previous run left behind. Loopback and Origin guards
//                                 apply like everywhere else; it carries no data.
//
//   The reset below is development/debug only.
//   POST /api/v1/admin/reset   — wipe all user data from every table. Needs the body
//                                {"confirm": "reset"}: one request with nothing in it must never
//                                be enough to delete everything (a script, a stray call).

use std::sync::LazyLock;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::watch;

use crate::state::AppState;

// NOTE: "users" is intentionally excluded from full wipe — deleting it triggers
// the onboarding wizard on reload. Instead we reset the onboarding flag so it runs again.
const TABLES: &[&str] = &[
    "entity_relation",
    "person_identity",
    "entity",
    "activity_event",
    "git_branch",
    "git_import_state",
    "review_item",
    "transcript_message",
    "transcript_state",
    "project",
];

/// Flips to `true` once a stop was asked for; `main` waits on it next to Ctrl+C.
static SHUTDOWN: LazyLock<watch::Sender<bool>> = LazyLock::new(|| watch::channel(false).0);

/// Resolves when `POST /api/v1/admin/shutdown` was called (immediately if it already was).
pub async fn shutdown_requested() {
    let mut rx = SHUTDOWN.subscribe();
    let _ = rx.wait_for(|requested| *requested).await;
}

/// POST /api/v1/admin/shutdown — answers 202 and stops the server right after.
pub async fn shutdown() -> StatusCode {
    tracing::info!("shutdown requested over HTTP");
    SHUTDOWN.send_replace(true);
    StatusCode::ACCEPTED
}

/// What the caller must say to wipe the data.
const CONFIRMATION: &str = "reset";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResetBody {
    confirm: String,
}

fn is_confirmed(body: Option<&ResetBody>) -> bool {
    body.is_some_and(|b| b.confirm == CONFIRMATION)
}

/// POST /api/v1/admin/reset
///
/// Deletes all records from every user-data table. The schema definitions
/// (DEFINE TABLE / DEFINE FIELD) are preserved — only rows are removed.
/// Intended for development resets; does NOT require stopping the server.
/// Without `{"confirm": "reset"}` nothing is touched.
pub async fn reset(State(state): State<AppState>, body: Option<Json<ResetBody>>) -> Response {
    if !is_confirmed(body.as_ref().map(|Json(b)| b)) {
        return (StatusCode::BAD_REQUEST, Json(json!({
            "error": "this deletes every record; send {\"confirm\": \"reset\"} to do it",
        }))).into_response();
    }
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

    // Reset onboarding_completed so the wizard runs again.
    let _ = state.db.query(
        "UPDATE users:local SET onboarding_completed = false, updated_at = time::now()"
    ).await;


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
    }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::{is_confirmed, ResetBody};

    fn body(confirm: &str) -> ResetBody {
        ResetBody { confirm: confirm.to_string() }
    }

    #[test]
    fn only_the_exact_confirmation_wipes_anything() {
        assert!(is_confirmed(Some(&body("reset"))));
        assert!(!is_confirmed(None), "an empty request is not enough");
        for wrong in ["", "Reset", "RESET", "yes", "true", " reset", "reset "] {
            assert!(!is_confirmed(Some(&body(wrong))), "{wrong:?}");
        }
    }

    #[test]
    fn the_body_takes_nothing_else_and_nothing_less() {
        assert!(serde_json::from_str::<ResetBody>(r#"{"confirm":"reset"}"#).is_ok());
        assert!(serde_json::from_str::<ResetBody>("{}").is_err());
        assert!(serde_json::from_str::<ResetBody>(r#"{"confirm":"reset","all":true}"#).is_err());
    }
}
