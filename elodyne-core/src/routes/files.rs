// GET /api/v1/projects/{id}/files?root=<folder id>&path=<path inside it>
//
// A file of one of the project's folders, for the Agente widget's viewer: Markdown and text, pictures and PDF.
// The request names a folder by its id and a path inside it; it never carries a path of the machine. Read only.
// Rules and their reasons: `project_files.rs`.
//
// GET /api/v1/projects/{id}/conversations/{session}/touched-files
//
// The files of the project's folders a conversation read, edited or created, taken from Elodyne's copy of it.

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use elodyne_memory::ProjectRoot;
use serde::{Deserialize, Serialize};

use crate::project_files::{resolve, touched, type_of, Change, FileProblem, ServedFile};
use crate::routes::conversations::{conversation_file, refresh_copy};
use crate::routes::history::{error, internal, memory_error};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileQuery {
    /// The id of one of the project's folders.
    pub root: String,
    /// Where the file is inside that folder.
    pub path: String,
}

fn status_of(problem: &FileProblem) -> StatusCode {
    match problem {
        FileProblem::BadPath => StatusCode::BAD_REQUEST,
        FileProblem::Outside => StatusCode::FORBIDDEN,
        FileProblem::Missing => StatusCode::NOT_FOUND,
        FileProblem::NotAFile => StatusCode::UNPROCESSABLE_ENTITY,
        FileProblem::UnsupportedKind | FileProblem::NotReadable => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        FileProblem::TooLarge { .. } => StatusCode::PAYLOAD_TOO_LARGE,
    }
}

async fn roots_of(state: &AppState, project_id: &str) -> Result<Vec<ProjectRoot>, Response> {
    match state.projects.get(project_id).await {
        Ok(Some(project)) => Ok(project.roots),
        Ok(None) => Err(error(StatusCode::NOT_FOUND, &"there is no such project")),
        Err(e) => Err(memory_error(&e)),
    }
}

fn served(file: ServedFile) -> Response {
    (
        [
            (header::CONTENT_TYPE, file.mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // What is open may change under the viewer.
            (header::CACHE_CONTROL, "no-store"),
            // Whatever it holds, a page showing it directly can run nothing.
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox"),
            // A page of another site cannot show it even though the request needs no origin to be sent.
            (HeaderName::from_static("cross-origin-resource-policy"), "same-site"),
        ],
        file.bytes,
    ).into_response()
}

pub async fn read_file(State(state): State<AppState>, Path(project_id): Path<String>, Query(query): Query<FileQuery>) -> Response {
    let roots = match roots_of(&state, &project_id).await {
        Ok(roots) => roots,
        Err(response) => return response,
    };
    let Some(root) = roots.iter().find(|r| r.id == query.root) else {
        return error(StatusCode::NOT_FOUND, &"esa carpeta no es una de las del proyecto");
    };
    let (folder, relative) = (root.path.clone(), query.path);
    let real = match tokio::task::spawn_blocking(move || resolve(std::path::Path::new(&folder), &relative)).await {
        Ok(Ok(real)) => real,
        Ok(Err(problem)) => return error(status_of(&problem), &problem),
        Err(e) => return internal(&e),
    };
    match crate::project_files::read(&real, state.project_files.max_bytes()).await {
        Ok(file) => served(file),
        Err(problem) => error(status_of(&problem), &problem),
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct TouchedOut {
    pub root:     String,
    pub path:     String,
    pub change:   Change,
    /// The file is still there (inside the folder, links followed).
    pub exists:   bool,
    /// The viewer can show its type.
    pub viewable: bool,
}

/// What the actions of a conversation say about files, checked against the disk. A file that now resolves
/// outside its folder (a link) is left out; one that is gone stays, marked.
pub fn touched_out(roots: &[ProjectRoot], actions: &[String]) -> Vec<TouchedOut> {
    touched(roots, actions.iter().map(String::as_str))
        .into_iter()
        .filter_map(|t| {
            let folder = roots.iter().find(|r| r.id == t.root)?;
            let exists = match resolve(std::path::Path::new(&folder.path), &t.path) {
                Ok(_) => true,
                Err(FileProblem::Missing) => false,
                Err(_) => return None,
            };
            let viewable = type_of(std::path::Path::new(&t.path)).is_some();
            Some(TouchedOut { root: t.root, path: t.path, change: t.change, exists, viewable })
        })
        .collect()
}

pub async fn touched_files(State(state): State<AppState>, Path((project_id, session_id)): Path<(String, String)>) -> Response {
    let (path, project_path) = match conversation_file(&state, &project_id, &session_id).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    refresh_copy(&state, &project_id, &project_path, &session_id, &path).await;
    let roots = match roots_of(&state, &project_id).await {
        Ok(roots) => roots,
        Err(response) => return response,
    };
    let actions = match state.transcripts.actions(&state.user_id, &project_id, &session_id).await {
        Ok(rows) => rows.into_iter().map(|m| m.text).collect::<Vec<_>>(),
        Err(e) => return internal(&e),
    };
    match tokio::task::spawn_blocking(move || touched_out(&roots, &actions)).await {
        Ok(items) => Json(serde_json::json!({ "items": items })).into_response(),
        Err(e) => internal(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use elodyne_memory::{NewProject, NewProjectRoot, RootRole};

    struct World {
        _dir:    tempfile::TempDir,
        state:   AppState,
        project: String,
        code:    std::path::PathBuf,
    }

    async fn world() -> World {
        let dir = tempfile::TempDir::new().unwrap();
        let (code, notes) = (dir.path().join("code"), dir.path().join("notas"));
        std::fs::create_dir_all(&code).unwrap();
        std::fs::create_dir_all(&notes).unwrap();
        let state = AppState::for_tests(&dir.path().join("db")).await;
        let project = state.projects.create(NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: Some(code.to_string_lossy().into_owned()),
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        state.projects.add_root(&project, NewProjectRoot {
            id: Some("notas".into()), path: notes.to_string_lossy().into_owned(), label: Some("Notas".into()),
            role: RootRole::Documents, index_documents: false, exclude: vec![],
        }).await.unwrap().unwrap();
        World { _dir: dir, state, project, code }
    }

    async fn ask(w: &World, root: &str, path: &str) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let query = FileQuery { root: root.into(), path: path.into() };
        let response = read_file(State(w.state.clone()), Path(w.project.clone()), Query(query)).await;
        let (parts, body) = response.into_parts();
        (parts.status, parts.headers, axum::body::to_bytes(body, usize::MAX).await.unwrap().to_vec())
    }

    #[tokio::test]
    async fn a_file_inside_a_folder_of_the_project_is_served_with_headers_that_keep_it_inert() {
        let w = world().await;
        std::fs::create_dir_all(w.code.join("docs")).unwrap();
        std::fs::write(w.code.join("docs").join("plan.md"), "# Plan <script>alert(1)</script>").unwrap();
        let (status, headers, body) = ask(&w, "main", "docs/plan.md").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, b"# Plan <script>alert(1)</script>", "the text goes as it is: showing it safely is the viewer's job");
        assert_eq!(headers[header::CONTENT_TYPE], "text/plain; charset=utf-8");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert!(headers[header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("sandbox"));
    }

    #[tokio::test]
    async fn a_documents_folder_serves_its_files_too() {
        let w = world().await;
        let notes = w.state.projects.get(&w.project).await.unwrap().unwrap().roots.into_iter().find(|r| r.id == "notas").unwrap();
        std::fs::write(std::path::Path::new(&notes.path).join("lunes.md"), "hola").unwrap();
        assert_eq!(ask(&w, "notas", "lunes.md").await.0, StatusCode::OK);
    }

    #[tokio::test]
    async fn nothing_outside_the_folders_or_not_asked_for_as_a_path_inside_one_is_served() {
        let w = world().await;
        let outside = w.code.parent().unwrap().join("secreto.md");
        std::fs::write(&outside, "secreto").unwrap();
        std::fs::write(w.code.join("ok.md"), "ok").unwrap();
        let abs = outside.to_string_lossy().into_owned();
        for (root, path, want) in [
            ("main".to_string(), "../secreto.md".to_string(), StatusCode::BAD_REQUEST),
            ("main".to_string(), abs.clone(), StatusCode::BAD_REQUEST),
            ("main".to_string(), abs.replace('\\', "/"), StatusCode::BAD_REQUEST),
            ("main".to_string(), "\\\\servidor\\x\\a.md".into(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "con.md".into(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "ok.md:stream".into(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "no-esta.md".into(), StatusCode::NOT_FOUND),
            ("no-es-una-carpeta".into(), "ok.md".into(), StatusCode::NOT_FOUND),
            // An absolute path in the place of a folder id is only an id nobody has.
            (abs.clone(), "ok.md".into(), StatusCode::NOT_FOUND),
        ] {
            let (status, _, body) = ask(&w, &root, &path).await;
            assert_eq!(status, want, "{root} {path}");
            assert!(!String::from_utf8_lossy(&body).contains("secreto"), "{root} {path}");
        }
    }

    #[tokio::test]
    async fn a_type_that_is_not_shown_or_a_file_that_is_too_big_is_refused_with_its_reason() {
        let w = world().await;
        std::fs::write(w.code.join("main.rs"), "fn main() {}").unwrap();
        std::fs::write(w.code.join("liar.png"), "not a png").unwrap();
        std::fs::write(w.code.join("big.md"), vec![b'a'; 1024 * 1024 + 1]).unwrap();
        assert_eq!(ask(&w, "main", "main.rs").await.0, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(ask(&w, "main", "liar.png").await.0, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(ask(&w, "main", "big.md").await.0, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn an_unknown_project_is_not_found() {
        let w = world().await;
        let query = FileQuery { root: "main".into(), path: "a.md".into() };
        let response = read_file(State(w.state.clone()), Path("no-existe".into()), Query(query)).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn the_touched_list_marks_what_is_gone_and_drops_what_now_leads_outside() {
        let dir = tempfile::TempDir::new().unwrap();
        let code = dir.path().join("code");
        std::fs::create_dir_all(&code).unwrap();
        std::fs::write(code.join("vive.md"), "x").unwrap();
        std::fs::write(code.join("main.rs"), "x").unwrap();
        let folder = code.to_string_lossy().replace('\\', "/");
        let roots = vec![ProjectRoot {
            id: "main".into(), path: folder.clone(), label: "main".into(), role: RootRole::Primary, index_documents: false, exclude: vec![],
        }];
        let actions = vec![format!("Read · {folder}/vive.md\nEdit · {folder}/main.rs\nWrite · {folder}/borrado.md")];
        let out = touched_out(&roots, &actions);
        let summary: Vec<_> = out.iter().map(|t| (t.path.as_str(), t.change, t.exists, t.viewable)).collect();
        assert_eq!(summary, [
            ("borrado.md", Change::Created, false, true),
            ("main.rs", Change::Edited, true, false),
            ("vive.md", Change::Read, true, true),
        ]);
    }
}
