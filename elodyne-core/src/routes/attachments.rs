// POST /api/v1/terminal/sessions/{key}/attachments — an image pasted into a terminal. The body is the
// image itself; it is kept in Elodyne's own folder (see `attachments.rs`) and the answer says where,
// so the app can type that path at the terminal's prompt. Only a terminal that exists takes one.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::attachments::AttachmentError;
use crate::routes::terminal::{session_exists, valid_key};
use crate::state::AppState;

fn status_of(error: &AttachmentError) -> StatusCode {
    match error {
        AttachmentError::InvalidKey => StatusCode::NOT_FOUND,
        AttachmentError::Empty => StatusCode::BAD_REQUEST,
        AttachmentError::TooLarge { .. } => StatusCode::PAYLOAD_TOO_LARGE,
        AttachmentError::NotAnImage => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        AttachmentError::TooMany { .. } => StatusCode::TOO_MANY_REQUESTS,
        AttachmentError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

fn error_response(error: &AttachmentError) -> Response {
    if let AttachmentError::Io(e) = error {
        tracing::error!(error = %e, "saving an attachment failed");
    }
    (status_of(error), Json(serde_json::json!({ "error": error.to_string() }))).into_response()
}

pub async fn upload(State(state): State<AppState>, Path(key): Path<String>, body: Bytes) -> Response {
    if !valid_key(&key) || !session_exists(&key) {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "there is no terminal with that key" }))).into_response();
    }
    match state.attachments.save(&key, &body).await {
        Ok(saved) => match saved.path.to_str() {
            // The terminal was closed while the image was being kept: do not leave its folder behind.
            _ if !session_exists(&key) => {
                state.attachments.remove_terminal(&key).await;
                (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "there is no terminal with that key" }))).into_response()
            }
            Some(path) => (
                StatusCode::CREATED,
                Json(serde_json::json!({ "path": path, "bytes": saved.bytes, "kind": saved.kind.extension() })),
            ).into_response(),
            None => {
                tracing::error!("an attachment path is not valid text");
                error_response(&AttachmentError::Io(std::io::Error::other("path is not valid text")))
            }
        },
        Err(e) => error_response(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_refusal_has_its_own_status() {
        assert_eq!(status_of(&AttachmentError::InvalidKey), StatusCode::NOT_FOUND);
        assert_eq!(status_of(&AttachmentError::Empty), StatusCode::BAD_REQUEST);
        assert_eq!(status_of(&AttachmentError::TooLarge { max: 1 }), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(status_of(&AttachmentError::NotAnImage), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(status_of(&AttachmentError::TooMany { max: 1 }), StatusCode::TOO_MANY_REQUESTS);
    }

    #[test]
    fn a_storage_failure_never_tells_the_caller_what_went_wrong_inside() {
        let error = AttachmentError::Io(std::io::Error::other(r"C:\secret\path failed"));
        assert_eq!(error.to_string(), "internal error");
        assert_eq!(status_of(&error), StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[tokio::test]
    async fn a_terminal_that_does_not_exist_takes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let response = upload(State(state.clone()), Path("no-such-terminal".into()), Bytes::from_static(b"\x89PNG\r\n\x1a\nx")).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(!dir.path().join("attachments").exists(), "no folder is made for a terminal that is not there");
        let bad = upload(State(state), Path("../x".into()), Bytes::from_static(b"x")).await;
        assert_eq!(bad.status(), StatusCode::NOT_FOUND);
    }
}
