// GET /api/v1/projects/{id}/files?root=<folder id>&path=<path inside it>
//
// A file of one of the project's folders, for the Agente widget's viewer: Markdown and text, pictures and PDF.
// The request names a folder by its id and a path inside it; it never carries a path of the machine. Read only.
// Rules and their reasons: `project_files.rs`.
//
// PUT /api/v1/projects/{id}/files?root=<folder id>&path=<path inside it>&base=<hash the file had when opened>
//
// The person's manual save: the body is the whole new text of a file that already exists. Same path rules as the
// read; only `.md`, `.markdown` and `.txt`; refused (409) when the file is no longer what was opened; written
// whole or not at all. Nothing is ever created, deleted or renamed here, and nothing calls this on its own:
// there is no MCP tool, hook or background task that reaches it. Answers `{ "hash": <of what was written> }`.
//
// GET /api/v1/projects/{id}/tree?root=<folder id>&path=<folder inside it, empty for the folder itself>
//
// The explorer's tree, one folder at a time: its direct children (name, folder or file, size, whether the viewer
// shows it and whether the manual save accepts it), folders first and then in natural order, at most
// `ELODYNE_MAX_TREE_ENTRIES` (`truncated` says when there were more). Same path rules as the read; hidden folders
// (a name starting with a dot, `node_modules`, `target`…) and links that leave the folder are not listed. Read only.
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

use crate::project_files::{is_hash, list_dir, resolve, save, touched, type_of, Change, FileProblem, ServedFile};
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
        FileProblem::NotAFile | FileProblem::NotAFolder => StatusCode::UNPROCESSABLE_ENTITY,
        FileProblem::UnsupportedKind | FileProblem::NotReadable | FileProblem::NotEditable => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        FileProblem::Changed => StatusCode::CONFLICT,
        FileProblem::ReadOnly => StatusCode::LOCKED,
        FileProblem::WriteFailed | FileProblem::FolderUnreadable => StatusCode::INTERNAL_SERVER_ERROR,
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
    let etag = format!("\"{}\"", file.hash);
    (
        [
            (header::ETAG, etag),
            (header::CONTENT_TYPE, file.mime.to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            // What is open may change under the viewer.
            (header::CACHE_CONTROL, "no-store".to_string()),
            // Whatever it holds, a page showing it directly can run nothing.
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox".to_string()),
            // A page of another site cannot show it even though the request needs no origin to be sent.
            (HeaderName::from_static("cross-origin-resource-policy"), "same-site".to_string()),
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

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TreeQuery {
    /// The id of one of the project's folders.
    pub root: String,
    /// The folder inside it; empty (or absent) is the folder itself.
    #[serde(default)]
    pub path: String,
}

pub async fn list_tree(State(state): State<AppState>, Path(project_id): Path<String>, Query(query): Query<TreeQuery>) -> Response {
    let roots = match roots_of(&state, &project_id).await {
        Ok(roots) => roots,
        Err(response) => return response,
    };
    let Some(root) = roots.iter().find(|r| r.id == query.root) else {
        return error(StatusCode::NOT_FOUND, &"esa carpeta no es una de las del proyecto");
    };
    let (folder, relative, max) = (root.path.clone(), query.path, state.project_files.max_tree_entries());
    match tokio::task::spawn_blocking(move || list_dir(std::path::Path::new(&folder), &relative, max)).await {
        Ok(Ok(listing)) => Json(listing).into_response(),
        Ok(Err(problem)) => error(status_of(&problem), &problem),
        Err(e) => internal(&e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaveQuery {
    pub root: String,
    pub path: String,
    /// The hash the file had when the person opened it (the read's `ETag`).
    pub base: String,
}

pub async fn save_file(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(query): Query<SaveQuery>,
    text: String,
) -> Response {
    let roots = match roots_of(&state, &project_id).await {
        Ok(roots) => roots,
        Err(response) => return response,
    };
    let Some(root) = roots.iter().find(|r| r.id == query.root) else {
        return error(StatusCode::NOT_FOUND, &"esa carpeta no es una de las del proyecto");
    };
    if !is_hash(&query.base) {
        return error(StatusCode::BAD_REQUEST, &"falta el resumen (hash) del archivo que abriste");
    }
    let (folder, relative, base, max) = (root.path.clone(), query.path.clone(), query.base, state.project_files.max_bytes());
    let outcome = tokio::task::spawn_blocking(move || {
        let real = resolve(std::path::Path::new(&folder), &relative)?;
        save(&real, &text, &base, max)
    }).await;
    match outcome {
        Ok(Ok(hash)) => {
            tracing::info!(root = %query.root, path = %query.path, "a file was saved by hand");
            Json(serde_json::json!({ "hash": hash })).into_response()
        }
        Ok(Err(problem)) => error(status_of(&problem), &problem),
        Err(e) => internal(&e),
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

    async fn tree(w: &World, root: &str, path: &str) -> (StatusCode, serde_json::Value) {
        let query = TreeQuery { root: root.into(), path: path.into() };
        let response = list_tree(State(w.state.clone()), Path(w.project.clone()), Query(query)).await;
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    #[tokio::test]
    async fn the_tree_lists_one_folder_at_a_time_in_either_kind_of_folder() {
        let w = world().await;
        std::fs::create_dir_all(w.code.join("docs")).unwrap();
        std::fs::create_dir_all(w.code.join(".git")).unwrap();
        std::fs::write(w.code.join("docs").join("plan.md"), "# x").unwrap();
        std::fs::write(w.code.join("README.md"), "# x").unwrap();
        let (status, body) = tree(&w, "main", "").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["truncated"], false);
        assert_eq!(
            body["entries"],
            serde_json::json!([
                { "name": "docs", "kind": "dir", "size": 0, "viewable": false, "editable": false },
                { "name": "README.md", "kind": "file", "size": 3, "viewable": true, "editable": true },
            ])
        );
        let (_, inner) = tree(&w, "main", "docs").await;
        assert_eq!(inner["entries"][0]["name"], "plan.md");
        let notes = w.state.projects.get(&w.project).await.unwrap().unwrap().roots.into_iter().find(|r| r.id == "notas").unwrap();
        std::fs::write(std::path::Path::new(&notes.path).join("lunes.md"), "hola").unwrap();
        assert_eq!(tree(&w, "notas", "").await.1["entries"][0]["name"], "lunes.md");
        let text = serde_json::to_string(&body).unwrap();
        assert!(!text.contains(&w.code.to_string_lossy().into_owned()), "no path of the machine in the answer");
    }

    #[tokio::test]
    async fn the_tree_refuses_what_is_not_a_folder_of_the_project() {
        let w = world().await;
        let outside = w.code.parent().unwrap().join("secreto");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(w.code.join("ok.md"), "ok").unwrap();
        let abs = outside.to_string_lossy().into_owned();
        for (root, path, want) in [
            ("main".to_string(), "..".to_string(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "../secreto".to_string(), StatusCode::BAD_REQUEST),
            ("main".to_string(), abs.clone(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "\\\\servidor\\x".to_string(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "con".to_string(), StatusCode::BAD_REQUEST),
            ("main".to_string(), ".git".to_string(), StatusCode::BAD_REQUEST),
            ("main".to_string(), "no-esta".to_string(), StatusCode::NOT_FOUND),
            ("main".to_string(), "ok.md".to_string(), StatusCode::UNPROCESSABLE_ENTITY),
            ("no-es-una-carpeta".to_string(), String::new(), StatusCode::NOT_FOUND),
            (abs.clone(), String::new(), StatusCode::NOT_FOUND),
        ] {
            assert_eq!(tree(&w, &root, &path).await.0, want, "{root} {path}");
        }
        let query = TreeQuery { root: "main".into(), path: String::new() };
        let response = list_tree(State(w.state.clone()), Path("no-existe".into()), Query(query)).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn the_tree_query_takes_no_path_to_mean_the_folder_itself() {
        let parsed: TreeQuery = serde_json::from_str(r#"{ "root": "main" }"#).unwrap();
        assert_eq!(parsed.path, "");
        assert!(serde_json::from_str::<TreeQuery>(r#"{ "root": "main", "extra": 1 }"#).is_err());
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

    async fn put(w: &World, root: &str, path: &str, base: &str, text: &str) -> (StatusCode, serde_json::Value) {
        let query = SaveQuery { root: root.into(), path: path.into(), base: base.into() };
        let response = save_file(State(w.state.clone()), Path(w.project.clone()), Query(query), text.to_string()).await;
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    fn hash_on_disk(path: &std::path::Path) -> String {
        crate::project_files::hash_of(&std::fs::read(path).unwrap())
    }

    fn names_in(folder: &std::path::Path) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(folder).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn a_read_tells_the_hash_and_a_save_that_starts_from_it_replaces_the_text_in_either_kind_of_folder() {
        let w = world().await;
        let notes = w.state.projects.get(&w.project).await.unwrap().unwrap().roots.into_iter().find(|r| r.id == "notas").unwrap();
        let notes = std::path::PathBuf::from(&notes.path);
        for (root, folder) in [("main", w.code.clone()), ("notas", notes)] {
            let file = folder.join("plan.md");
            std::fs::write(&file, "# viejo").unwrap();
            let (status, headers, _) = ask(&w, root, "plan.md").await;
            assert_eq!(status, StatusCode::OK);
            let etag = headers[header::ETAG].to_str().unwrap().trim_matches('"').to_string();
            assert_eq!(etag, hash_on_disk(&file));

            let (status, answer) = put(&w, root, "plan.md", &etag, "# nuevo\n\nañadido").await;
            assert_eq!(status, StatusCode::OK, "{root}");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "# nuevo\n\nañadido");
            assert_eq!(answer["hash"], hash_on_disk(&file), "the answer is what the next save starts from");
            assert_eq!(names_in(&folder), ["plan.md"], "no temporary file is left");
        }
    }

    #[tokio::test]
    async fn a_save_of_a_file_that_changed_is_refused_and_writes_nothing() {
        let w = world().await;
        let file = w.code.join("plan.md");
        std::fs::write(&file, "# lo que abrí").unwrap();
        let opened = hash_on_disk(&file);
        std::fs::write(&file, "# lo que Claude cambió").unwrap();
        let (status, _) = put(&w, "main", "plan.md", &opened, "# lo mío").await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "# lo que Claude cambió");
        assert_eq!(names_in(&w.code), ["plan.md"]);
        assert_eq!(put(&w, "main", "plan.md", "no-es-un-hash", "x").await.0, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn only_an_existing_text_file_inside_the_folders_can_be_saved() {
        let w = world().await;
        let outside = w.code.parent().unwrap().join("fuera.md");
        std::fs::write(&outside, "fuera").unwrap();
        std::fs::write(w.code.join("main.rs"), "fn main() {}").unwrap();
        std::fs::write(w.code.join("foto.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(w.code.join("ok.md"), "ok").unwrap();
        let any = hash_on_disk(&w.code.join("ok.md"));
        let abs = outside.to_string_lossy().into_owned();
        for (root, path, want) in [
            ("main", "nuevo.md".to_string(), StatusCode::NOT_FOUND),
            ("main", "../fuera.md".to_string(), StatusCode::BAD_REQUEST),
            ("main", abs.clone(), StatusCode::BAD_REQUEST),
            ("main", "con.md".to_string(), StatusCode::BAD_REQUEST),
            ("main", "main.rs".to_string(), StatusCode::UNSUPPORTED_MEDIA_TYPE),
            ("main", "foto.png".to_string(), StatusCode::UNSUPPORTED_MEDIA_TYPE),
            ("no-es-una-carpeta", "ok.md".to_string(), StatusCode::NOT_FOUND),
        ] {
            assert_eq!(put(&w, root, &path, &any, "tomado").await.0, want, "{root} {path}");
        }
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "fuera");
        assert_eq!(std::fs::read_to_string(w.code.join("main.rs")).unwrap(), "fn main() {}");
        assert_eq!(names_in(&w.code), ["foto.png", "main.rs", "ok.md"], "nothing was created");
    }

    #[tokio::test]
    async fn a_read_only_file_is_refused_with_its_reason() {
        let w = world().await;
        let file = w.code.join("bloqueado.md");
        std::fs::write(&file, "x").unwrap();
        let hash = hash_on_disk(&file);
        let mut permissions = std::fs::metadata(&file).unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&file, permissions.clone()).unwrap();
        let (status, _) = put(&w, "main", "bloqueado.md", &hash, "y").await;
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        std::fs::set_permissions(&file, permissions).unwrap();
        assert_eq!(status, StatusCode::LOCKED);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "x");
    }

    #[test]
    fn no_tool_an_agent_can_call_writes_a_project_file() {
        let list = crate::routes::mcp::tools_list_value();
        let mut names: Vec<_> = list["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        names.sort();
        assert_eq!(names, [
            "catalog_add", "catalog_list", "commit_list", "entity_delete", "entity_find", "entity_get", "entity_link",
            "entity_save", "project_list", "project_save", "review_list", "review_resolve",
        ], "a new tool must be looked at: none of them may reach the manual save of project files");
    }
}
