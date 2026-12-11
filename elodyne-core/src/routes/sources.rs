// POST /api/v1/projects/{id}/sources?root=<root id>&name=<file name>[&subtype=meeting][&occurred_at=<RFC 3339>]
//
// A text file dropped into a project's `documents` folder (see `sources.rs`). The body is the file itself.
// It is copied into that folder and a `source` entity is made from it, with the whole text, so the memory
// can be searched and Claude can read it, and the entity points back to the file. Answers `201` with the
// entity (without its text) and what was written; `409` with the existing one when the same text is
// already a source of the project; nothing is written when anything is refused.
//
// The primary folder (the code) is never written to, nor a folder that looks like a code repository.

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;

use elodyne_memory::{find_code_marker, Confirmation, CreateOutcome, Entity, NewEntity, NewRelation, RootRole, MAX_TITLE_LEN};

use crate::routes::canvas::broadcast_data_changed;
use crate::routes::history::{error, internal, light, memory_error};
use crate::sources::SourceError;
use crate::state::AppState;

/// What a dropped file is unless the person says otherwise.
const DEFAULT_SUBTYPE: &str = "meeting";
/// What marks a folder as the top of a git repository (a file in a worktree, a folder otherwise).
const GIT_MARKER: &str = ".git";
/// Sources a list answers with: the most recent; a project does not have thousands of them.
const MAX_LISTED_SOURCES: usize = 200;
/// Longest original name kept in the entity, in characters.
const MAX_ORIGINAL_NAME_CHARS: usize = 255;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UploadQuery {
    /// The id of one of the project's `documents` folders.
    pub root:        String,
    /// The file's name as the person had it.
    pub name:        String,
    /// `meeting` (default), `email`, `document`...: a subtype of `source` in the catalog.
    pub subtype:     Option<String>,
    /// When it happened (the meeting's day), if known.
    pub occurred_at: Option<String>,
}

fn status_of(e: &SourceError) -> StatusCode {
    match e {
        SourceError::Empty => StatusCode::BAD_REQUEST,
        SourceError::TooLarge { .. } => StatusCode::PAYLOAD_TOO_LARGE,
        SourceError::UnsupportedKind | SourceError::NotText => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        SourceError::FolderMissing | SourceError::NoFreeName => StatusCode::CONFLICT,
        SourceError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

fn source_error(e: &SourceError) -> Response {
    if let SourceError::Io(io) = e {
        tracing::error!(error = %io, "saving a source failed");
    }
    error(status_of(e), e)
}

/// The title of a source: its first Markdown heading, or else its file name without the extension.
pub(crate) fn title_of(text: &str, saved_name: &str) -> String {
    let heading = text
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with('#'))
        .map(|line| line.trim_start_matches('#').trim())
        .filter(|title| !title.is_empty());
    let title = heading.map_or_else(
        || {
            let stem = saved_name.rsplit_once('.').map_or(saved_name, |(stem, _)| stem);
            stem.replace(['-', '_'], " ")
        },
        str::to_string,
    );
    title.chars().take(MAX_TITLE_LEN).collect::<String>().trim().to_string()
}

fn original_name(sent: &str) -> String {
    sent.chars().filter(|c| !c.is_control()).take(MAX_ORIGINAL_NAME_CHARS).collect()
}

pub async fn upload(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(query): Query<UploadQuery>,
    body: Bytes,
) -> Response {
    let project = match state.projects.get(&project_id).await {
        Ok(Some(project)) => project,
        Ok(None) => return error(StatusCode::NOT_FOUND, &"there is no such project"),
        Err(e) => return memory_error(&e),
    };
    let Some(root) = project.roots.iter().find(|r| r.id == query.root) else {
        return error(StatusCode::NOT_FOUND, &"esa carpeta no es una de las del proyecto");
    };
    if root.role != RootRole::Documents {
        return error(StatusCode::UNPROCESSABLE_ENTITY, &"los archivos solo se copian en una carpeta de documentos, nunca en la del código");
    }
    let folder = std::path::Path::new(&root.path);
    if let Some(marker) = find_code_marker(folder) {
        tracing::warn!(root = %root.id, marker, "refused to copy a source into a folder that looks like a code repository");
        return error(StatusCode::UNPROCESSABLE_ENTITY, &"esa carpeta parece un repositorio de código: no se copian archivos en ella");
    }

    let primary_paths: Vec<&str> = project.roots.iter().filter(|r| r.role == RootRole::Primary).map(|r| r.path.as_str()).collect();
    if let Some(reason) = unsafe_destination(folder, &primary_paths) {
        tracing::warn!(root = %root.id, reason, "refused to copy a source into a folder that is part of the code");
        return error(StatusCode::UNPROCESSABLE_ENTITY, &reason);
    }

    let prepared = match state.sources.prepare(&query.name, &body) {
        Ok(prepared) => prepared,
        Err(e) => return source_error(&e),
    };
    let _one_at_a_time = state.sources.lock_intake().await;
    match state.entities.find_source_by_hash(&state.user_id, &project_id, &prepared.hash).await {
        Ok(Some(existing)) => {
            return (
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "error": "ese texto ya es una fuente de este proyecto", "existing": light(existing) })),
            ).into_response();
        }
        Ok(None) => {}
        Err(e) => return memory_error(&e),
    }

    let saved = match state.sources.save(folder, &query.name, &body).await {
        Ok(saved) => saved,
        Err(e) => return source_error(&e),
    };
    let new = NewEntity {
        user_id: state.user_id.clone(),
        project_id: Some(project_id),
        kind: "source".to_string(),
        subtype: Some(query.subtype.unwrap_or_else(|| DEFAULT_SUBTYPE.to_string())),
        title: title_of(&saved.text, &saved.name),
        summary: format!("{}/{}", root.label, saved.name),
        content: Some(saved.text.clone()),
        status: None,
        confirmation: Confirmation::Confirmed,
        occurred_at: query.occurred_at,
        origin: serde_json::json!({ "kind": "app" }),
        fields: serde_json::json!({
            "root": root.id,
            "path": saved.name,
            "hash": saved.hash,
            "bytes": saved.bytes,
            "original_name": original_name(&query.name),
        }),
        created_by: "user".to_string(),
        created_by_name: None,
        agent_context: None,
    };
    match state.entities.create(new, true).await {
        Ok(CreateOutcome::Created(entity)) => {
            broadcast_data_changed(&state.canvas_channel, "memory");
            tracing::info!(source = %entity.id, file = %saved.name, "source copied into a documents folder");
            (
                StatusCode::CREATED,
                Json(serde_json::json!({
                    "entity": light(entity),
                    "file": { "root": root.id, "name": saved.name, "bytes": saved.bytes, "hash": saved.hash },
                })),
            ).into_response()
        }
        // Not saved: the copy this very request made goes too, so a refused request leaves nothing behind.
        Ok(CreateOutcome::Similar(_)) => {
            remove_copy(&saved.path).await;
            internal(&"a source was reported as a duplicate")
        }
        Err(e) => {
            remove_copy(&saved.path).await;
            memory_error(&e)
        }
    }
}

/// GET /api/v1/projects/{id}/sources — the project's sources, the last added first, each with how many things
/// came out of it (`came_from` relations): a source nothing came out of is one still to be analysed.
pub async fn list(State(state): State<AppState>, Path(project_id): Path<String>) -> Response {
    match state.projects.get(&project_id).await {
        Ok(Some(_)) => {}
        Ok(None) => return error(StatusCode::NOT_FOUND, &"there is no such project"),
        Err(e) => return memory_error(&e),
    }
    let sources = match state.entities.list_sources(&state.user_id, &project_id, MAX_LISTED_SOURCES).await {
        Ok(sources) => sources,
        Err(e) => return memory_error(&e),
    };
    let ids: Vec<String> = sources.iter().map(|s| s.id.clone()).collect();
    let derived = match state.entities.incoming_counts(&state.user_id, "came_from", &ids).await {
        Ok(counts) => counts,
        Err(e) => return memory_error(&e),
    };
    let items: Vec<serde_json::Value> = sources
        .into_iter()
        .map(|entity| {
            let derived = derived.get(&entity.id).copied().unwrap_or(0);
            serde_json::json!({ "entity": light(entity), "derived": derived })
        })
        .collect();
    Json(serde_json::json!({ "sources": items, "max_bytes": state.sources.max_bytes() })).into_response()
}

/// The relation that says a document was used in a conversation.
const USED_IN: &str = "used_in";

/// The document and the conversation a link names, checked: a document is a source that is not
/// a conversation, and both belong to the same project.
async fn document_and_conversation(state: &AppState, document: &str, conversation: &str) -> Result<(Entity, Entity), Response> {
    let uid = &state.user_id;
    let read = |what: &'static str, found: Result<Option<Entity>, elodyne_memory::MemoryError>| match found {
        Ok(Some(entity)) => Ok(entity),
        Ok(None) => Err(error(StatusCode::NOT_FOUND, &format!("{what} no existe"))),
        Err(e) => Err(memory_error(&e)),
    };
    let document = read("el documento", state.entities.get(uid, document).await)?;
    let conversation = read("la conversación", state.entities.get(uid, conversation).await)?;
    if document.kind != "source" || document.subtype.as_deref() == Some("conversation") {
        return Err(error(StatusCode::BAD_REQUEST, &"eso no es un documento: solo se enlazan fuentes que no son conversaciones"));
    }
    if conversation.kind != "source" || conversation.subtype.as_deref() != Some("conversation") {
        return Err(error(StatusCode::BAD_REQUEST, &"eso no es una conversación"));
    }
    if document.project_id != conversation.project_id {
        return Err(error(StatusCode::BAD_REQUEST, &"el documento y la conversación son de proyectos distintos"));
    }
    Ok((document, conversation))
}

/// PUT /api/v1/entities/{id}/used-in/{conversation} — says a document was used in a conversation.
/// Saying it twice changes nothing.
pub async fn link_to_conversation(State(state): State<AppState>, Path((id, conversation)): Path<(String, String)>) -> Response {
    let (document, conversation) = match document_and_conversation(&state, &id, &conversation).await {
        Ok(pair) => pair,
        Err(response) => return response,
    };
    let relation = NewRelation {
        user_id: state.user_id.clone(),
        from: document.id.clone(),
        to: conversation.id.clone(),
        relation: USED_IN.to_string(),
        asserted_by: "user".to_string(),
        asserted_by_name: None,
        confirmation: Confirmation::Confirmed,
        note: None,
    };
    match state.entities.add_relation(relation).await {
        Ok((_, created)) => {
            if created {
                broadcast_data_changed(&state.canvas_channel, "memory");
            }
            Json(serde_json::json!({ "created": created })).into_response()
        }
        Err(e) => memory_error(&e),
    }
}

/// DELETE /api/v1/entities/{id}/used-in/{conversation} — takes the link away; the document stays.
pub async fn unlink_from_conversation(State(state): State<AppState>, Path((id, conversation)): Path<(String, String)>) -> Response {
    let (document, conversation) = match document_and_conversation(&state, &id, &conversation).await {
        Ok(pair) => pair,
        Err(response) => return response,
    };
    let uid = &state.user_id;
    let relations = match state.entities.relations_of(uid, &document.id).await {
        Ok(relations) => relations,
        Err(e) => return memory_error(&e),
    };
    let target = conversation.id.as_str();
    let mut removed = false;
    for relation in relations.iter().filter(|r| r.relation == USED_IN && r.to_ref == target) {
        match state.entities.remove_relation(uid, &relation.id).await {
            Ok(done) => removed |= done,
            Err(e) => return memory_error(&e),
        }
    }
    if removed {
        broadcast_data_changed(&state.canvas_channel, "memory");
    }
    StatusCode::NO_CONTENT.into_response()
}

/// Why a folder that is called a documents folder still cannot take a copy: the folder it really is (links
/// followed) sits inside a git repository, or is the code folder itself or part of it reached another way.
/// `None` when it is fine, and also when the folder cannot be resolved (the copy then fails by itself).
fn unsafe_destination(folder: &std::path::Path, primary_paths: &[&str]) -> Option<&'static str> {
    let real = std::fs::canonicalize(folder).ok()?;
    if real.ancestors().any(|dir| dir.join(GIT_MARKER).exists()) {
        return Some("esa carpeta está dentro de un repositorio de código: no se copian archivos en ella");
    }
    let in_the_code = primary_paths.iter()
        .filter_map(|path| std::fs::canonicalize(path).ok())
        .any(|code| real.starts_with(code));
    in_the_code.then_some("esa carpeta es la del código o está dentro de ella: no se copian archivos en ella")
}

async fn remove_copy(path: &std::path::Path) {
    if let Err(e) = tokio::fs::remove_file(path).await {
        tracing::warn!(error = %e, "could not remove the copy of a source that was not saved");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use elodyne_memory::{NewProject, NewProjectRoot};

    struct World {
        _dir:    tempfile::TempDir,
        state:   AppState,
        project: String,
        folder:  std::path::PathBuf,
        code:    std::path::PathBuf,
    }

    async fn world() -> World {
        let dir = tempfile::TempDir::new().unwrap();
        let (folder, code) = (dir.path().join("reuniones"), dir.path().join("code"));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::create_dir_all(&code).unwrap();
        let state = AppState::for_tests(&dir.path().join("db")).await;
        let project = state.projects.create(NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: Some(code.to_string_lossy().into_owned()),
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        let root = NewProjectRoot {
            id: Some("reuniones".into()), path: folder.to_string_lossy().into_owned(), label: Some("Reuniones".into()),
            role: RootRole::Documents, index_documents: false, exclude: vec![],
        };
        state.projects.add_root(&project, root).await.unwrap().unwrap();
        World { _dir: dir, state, project, folder, code }
    }

    fn query(root: &str, name: &str) -> UploadQuery {
        UploadQuery { root: root.into(), name: name.into(), subtype: None, occurred_at: None }
    }

    async fn drop_file(w: &World, q: UploadQuery, bytes: &[u8]) -> (StatusCode, serde_json::Value) {
        let response = upload(State(w.state.clone()), Path(w.project.clone()), Query(q), Bytes::copy_from_slice(bytes)).await;
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    fn files_in(folder: &std::path::Path) -> usize {
        std::fs::read_dir(folder).unwrap().count()
    }

    async fn make_source(w: &World, project: Option<&str>, subtype: &str, title: &str) -> String {
        let new = NewEntity {
            user_id: w.state.user_id.clone(), project_id: project.map(str::to_string), kind: "source".into(),
            subtype: Some(subtype.into()), title: title.into(), summary: String::new(), content: None, status: None,
            confirmation: Confirmation::Confirmed, occurred_at: None, origin: serde_json::json!({ "kind": "app" }),
            fields: serde_json::json!({}), created_by: "user".into(), created_by_name: None, agent_context: None,
        };
        match w.state.entities.create(new, false).await.unwrap() {
            CreateOutcome::Created(e) => e.id,
            other => panic!("expected a new entity, got {other:?}"),
        }
    }

    async fn status_of_response(response: Response) -> StatusCode {
        response.status()
    }

    async fn used_in_of(w: &World, document: &str) -> usize {
        let relations = w.state.entities.relations_of(&w.state.user_id, document).await.unwrap();
        relations.iter().filter(|r| r.relation == USED_IN).count()
    }

    #[tokio::test]
    async fn a_document_is_linked_to_a_conversation_once_and_can_be_unlinked() {
        let w = world().await;
        let doc = make_source(&w, Some(&w.project), "meeting", "Acta").await;
        let chat = make_source(&w, Some(&w.project), "conversation", "Sesión").await;
        let path = || Path((doc.clone(), chat.clone()));

        let first = link_to_conversation(State(w.state.clone()), path()).await;
        assert_eq!(status_of_response(first).await, StatusCode::OK);
        let again = link_to_conversation(State(w.state.clone()), path()).await;
        assert_eq!(status_of_response(again).await, StatusCode::OK);
        assert_eq!(used_in_of(&w, &doc).await, 1, "saying it twice is one link");

        let gone = unlink_from_conversation(State(w.state.clone()), path()).await;
        assert_eq!(status_of_response(gone).await, StatusCode::NO_CONTENT);
        assert_eq!(used_in_of(&w, &doc).await, 0);
        let stays = w.state.entities.get(&w.state.user_id, &doc).await.unwrap();
        assert!(stays.is_some(), "the document is not deleted");
        let twice = unlink_from_conversation(State(w.state.clone()), path()).await;
        assert_eq!(status_of_response(twice).await, StatusCode::NO_CONTENT, "unlinking what is not linked is fine");
    }

    #[tokio::test]
    async fn only_a_document_can_be_linked_to_a_conversation_of_its_own_project() {
        let w = world().await;
        let other = w.state.projects.create(NewProject {
            user_id: w.state.user_id.clone(), name: "Otro".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        let doc = make_source(&w, Some(&w.project), "meeting", "Acta").await;
        let chat = make_source(&w, Some(&w.project), "conversation", "Sesión").await;
        let other_chat = make_source(&w, Some(&other), "conversation", "Sesión ajena").await;
        let second_chat = make_source(&w, Some(&w.project), "conversation", "Otra sesión").await;
        let task = {
            let new = NewEntity {
                user_id: w.state.user_id.clone(), project_id: Some(w.project.clone()), kind: "task".into(), subtype: None,
                title: "Hacer algo".into(), summary: String::new(), content: None, status: None,
                confirmation: Confirmation::Confirmed, occurred_at: None, origin: serde_json::json!({ "kind": "app" }),
                fields: serde_json::json!({}), created_by: "user".into(), created_by_name: None, agent_context: None,
            };
            match w.state.entities.create(new, false).await.unwrap() { CreateOutcome::Created(e) => e.id, other => panic!("expected a new entity, got {other:?}") }
        };
        let link = |d: &str, c: &str| link_to_conversation(State(w.state.clone()), Path((d.to_string(), c.to_string())));

        assert_eq!(status_of_response(link(&doc, &other_chat).await).await, StatusCode::BAD_REQUEST, "another project");
        assert_eq!(status_of_response(link(&second_chat, &chat).await).await, StatusCode::BAD_REQUEST, "a conversation is not a document");
        assert_eq!(status_of_response(link(&task, &chat).await).await, StatusCode::BAD_REQUEST, "a task is not a document");
        assert_eq!(status_of_response(link(&doc, &doc).await).await, StatusCode::BAD_REQUEST, "a document is not a conversation");
        assert_eq!(status_of_response(link(&doc, "entity:00000000-0000-0000-0000-000000000000").await).await, StatusCode::NOT_FOUND);
        assert_eq!(used_in_of(&w, &doc).await, 0, "nothing was linked by the refused calls");
    }

    #[test]
    fn the_title_is_the_first_heading_or_the_file_name() {
        assert_eq!(title_of("intro\n\n## Reunión de ventas \nmás", "x.md"), "Reunión de ventas");
        assert_eq!(title_of("sin título\notra línea", "Acta-10-dic.md"), "Acta 10 dic");
        assert_eq!(title_of("#\n# \nnada", "notas_cliente.txt"), "notas cliente");
        assert_eq!(title_of("# Esto\n# Aquello", "x.md"), "Esto");
        assert_eq!(title_of(&format!("# {}", "t".repeat(MAX_TITLE_LEN + 50)), "x.md").chars().count(), MAX_TITLE_LEN);
    }

    #[tokio::test]
    async fn a_dropped_file_is_copied_and_becomes_a_source_with_its_whole_text() {
        let w = world().await;
        let text = format!("# Reunión con Albi\n\n{}", "Acordamos algo importante. ".repeat(10_000));
        assert!(text.chars().count() > 100_000, "longer than any other kind of entity may hold");
        let mut q = query("reuniones", "Reunión 10 dic.md");
        q.occurred_at = Some("2026-12-10T15:00:00-05:00".into());
        let (status, answer) = drop_file(&w, q, text.as_bytes()).await;
        assert_eq!(status, StatusCode::CREATED, "{answer}");
        assert_eq!(answer["file"]["name"], "Reunión-10-dic.md");
        assert_eq!(std::fs::read_to_string(w.folder.join("Reunión-10-dic.md")).unwrap(), text);

        let entity = &answer["entity"];
        assert_eq!((entity["kind"].as_str(), entity["subtype"].as_str()), (Some("source"), Some("meeting")));
        assert_eq!(entity["title"], "Reunión con Albi");
        assert_eq!(entity["fields"]["path"], "Reunión-10-dic.md");
        assert_eq!(entity["fields"]["root"], "reuniones");
        assert_eq!(entity["fields"]["original_name"], "Reunión 10 dic.md");
        assert!(entity["occurred_at"].as_str().unwrap().starts_with("2026-12-10T20:00"));
        assert!(entity.get("content").is_none_or(serde_json::Value::is_null), "the answer does not carry the text");

        let id = entity["id"].as_str().unwrap();
        let stored = w.state.entities.get(&w.state.user_id, id).await.unwrap().unwrap();
        assert_eq!(stored.content.as_deref(), Some(text.as_str()), "the memory keeps all of it");
    }

    #[tokio::test]
    async fn the_same_text_dropped_again_is_the_same_source_and_writes_nothing() {
        let w = world().await;
        let (status, first) = drop_file(&w, query("reuniones", "acta.md"), b"# Acta\nlo mismo").await;
        assert_eq!(status, StatusCode::CREATED);
        let (status, again) = drop_file(&w, query("reuniones", "otro-nombre.txt"), b"# Acta\nlo mismo").await;
        assert_eq!(status, StatusCode::CONFLICT, "{again}");
        assert_eq!(again["existing"]["id"], first["entity"]["id"]);
        assert_eq!(files_in(&w.folder), 1);
        let (status, _) = drop_file(&w, query("reuniones", "acta.md"), "# Acta\ncambió algo".as_bytes()).await;
        assert_eq!(status, StatusCode::CREATED, "other text under the same name is a new file");
        assert_eq!(files_in(&w.folder), 2);
    }

    #[tokio::test]
    async fn the_same_text_arriving_twice_at_once_makes_one_source() {
        let w = world().await;
        let text: &'static [u8] = b"# Acta\nllega dos veces";
        let (a, b) = tokio::join!(
            drop_file(&w, query("reuniones", "uno.md"), text),
            drop_file(&w, query("reuniones", "dos.md"), text),
        );
        let mut statuses = [a.0, b.0];
        statuses.sort();
        assert_eq!(statuses, [StatusCode::CREATED, StatusCode::CONFLICT], "{a:?} {b:?}");
        assert_eq!(files_in(&w.folder), 1);
    }

    #[tokio::test]
    async fn only_a_documents_folder_of_that_project_takes_a_file() {
        let w = world().await;
        let primary = w.state.projects.get(&w.project).await.unwrap().unwrap().roots.iter().find(|r| r.role == RootRole::Primary).unwrap().id.clone();
        let (status, _) = drop_file(&w, query(&primary, "acta.md"), b"texto").await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(files_in(&w.code), 0, "nothing in the code folder");
        let (status, _) = drop_file(&w, query("no-existe", "acta.md"), b"texto").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let response = upload(State(w.state.clone()), Path("project-that-is-not".into()), Query(query("reuniones", "acta.md")), Bytes::from_static(b"texto")).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(files_in(&w.folder), 0);
    }

    #[tokio::test]
    async fn a_documents_folder_that_looks_like_code_is_refused() {
        let w = world().await;
        std::fs::write(w.folder.join("Cargo.toml"), "[package]").unwrap();
        let (status, answer) = drop_file(&w, query("reuniones", "acta.md"), b"texto").await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
        assert_eq!(files_in(&w.folder), 1, "only what was there");
    }

    #[tokio::test]
    async fn a_documents_folder_inside_a_repository_is_refused() {
        let w = world().await;
        // `reuniones` itself has no marker, but the folder that holds it is a repository.
        std::fs::create_dir(w._dir.path().join(".git")).unwrap();
        let (status, answer) = drop_file(&w, query("reuniones", "acta.md"), b"texto").await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
        assert!(answer["error"].as_str().unwrap().contains("repositorio"), "{answer}");
        assert_eq!(files_in(&w.folder), 0);
    }

    #[tokio::test]
    async fn a_documents_folder_that_is_really_the_code_folder_is_refused() {
        let w = world().await;
        let link = w._dir.path().join("enlace");
        // A link needs a privilege some Windows machines do not give; where it cannot be made there is nothing to test.
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(&w.code, &link).is_ok();
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&w.code, &link).is_ok();
        if !made {
            return;
        }
        let root = NewProjectRoot {
            id: Some("enlace".into()), path: link.to_string_lossy().into_owned(), label: Some("Enlace".into()),
            role: RootRole::Documents, index_documents: false, exclude: vec![],
        };
        if w.state.projects.add_root(&w.project, root).await.is_err() {
            return;
        }
        let (status, answer) = drop_file(&w, query("enlace", "acta.md"), b"texto").await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
        assert_eq!(files_in(&w.code), 0, "nothing in the code folder");
    }

    #[test]
    fn the_folder_it_really_is_decides_not_the_name_it_is_reached_by() {
        let dir = tempfile::TempDir::new().unwrap();
        let (code, notes) = (dir.path().join("code"), dir.path().join("code").join("notes"));
        std::fs::create_dir_all(&notes).unwrap();
        let code_path = code.to_string_lossy().into_owned();
        assert!(unsafe_destination(&notes, &[code_path.as_str()]).is_some(), "inside the code folder");
        assert!(unsafe_destination(&code, &[code_path.as_str()]).is_some(), "the code folder itself");
        assert!(unsafe_destination(&notes, &[]).is_none(), "no code folder, no problem");
        let elsewhere = dir.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        assert!(unsafe_destination(&elsewhere, &[code_path.as_str()]).is_none());
    }

    #[tokio::test]
    async fn what_is_refused_leaves_neither_a_file_nor_an_entity() {
        let w = world().await;
        let cases: [(&str, &[u8], StatusCode); 4] = [
            ("acta.txt", b"MZ\x90\x00\x03\x00", StatusCode::UNSUPPORTED_MEDIA_TYPE),
            ("acta.docx", b"texto", StatusCode::UNSUPPORTED_MEDIA_TYPE),
            ("acta.md", b"", StatusCode::BAD_REQUEST),
            ("acta.md", b"   \n ", StatusCode::BAD_REQUEST),
        ];
        for (name, bytes, expected) in cases {
            let (status, _) = drop_file(&w, query("reuniones", name), bytes).await;
            assert_eq!(status, expected, "{name}");
        }
        assert_eq!(files_in(&w.folder), 0);
        let kept = w.state.entities.list_sources(&w.state.user_id, &w.project, 10).await.unwrap();
        assert!(kept.is_empty(), "no source was saved: {kept:?}");
    }

    #[tokio::test]
    async fn a_text_over_the_limit_is_refused_and_leaves_nothing() {
        let w = world().await;
        let over = vec![b'a'; w.state.sources.max_bytes() + 1];
        let (status, answer) = drop_file(&w, query("reuniones", "enorme.md"), &over).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{answer}");
        let exactly = vec![b'a'; w.state.sources.max_bytes()];
        let (status, answer) = drop_file(&w, query("reuniones", "justo.md"), &exactly).await;
        assert_eq!(status, StatusCode::CREATED, "the limit itself is allowed: {answer}");
        assert_eq!(files_in(&w.folder), 1, "only the one that fit");
    }

    #[tokio::test]
    async fn a_source_that_cannot_be_saved_takes_its_copy_back() {
        let w = world().await;
        let mut q = query("reuniones", "acta.md");
        q.subtype = Some("not-a-subtype".into());
        let (status, _) = drop_file(&w, q, b"texto de prueba").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(files_in(&w.folder), 0, "the copy made for the request is removed");
        let mut dated = query("reuniones", "acta.md");
        dated.occurred_at = Some("not a date".into());
        let (status, _) = drop_file(&w, dated, b"texto de prueba").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(files_in(&w.folder), 0);
    }

    #[tokio::test]
    async fn the_list_tells_which_sources_nothing_came_out_of_yet() {
        let w = world().await;
        let (_, first) = drop_file(&w, query("reuniones", "uno.md"), b"# Uno\ntexto").await;
        let (_, second) = drop_file(&w, query("reuniones", "dos.md"), b"# Dos\ntexto").await;
        let source = first["entity"]["id"].as_str().unwrap().to_string();
        let item = match w.state.entities.create(NewEntity {
            user_id: w.state.user_id.clone(), project_id: Some(w.project.clone()), kind: "task".into(), subtype: None,
            title: "Enviar el informe".into(), summary: String::new(), content: None, status: None,
            confirmation: Confirmation::Confirmed, occurred_at: None, origin: serde_json::json!({}), fields: serde_json::json!({}),
            created_by: "agent".into(), created_by_name: None, agent_context: None,
        }, false).await.unwrap() {
            CreateOutcome::Created(entity) => entity,
            CreateOutcome::Similar(_) => panic!("duplicate"),
        };
        w.state.entities.add_relation(elodyne_memory::NewRelation {
            user_id: w.state.user_id.clone(), from: item.id, to: source.clone(), relation: "came_from".into(),
            asserted_by: "agent".into(), asserted_by_name: None, confirmation: Confirmation::Confirmed, note: None,
        }).await.unwrap();

        let response = list(State(w.state.clone()), Path(w.project.clone())).await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let answer: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let sources = answer["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0]["entity"]["id"], second["entity"]["id"], "the last added first");
        assert_eq!(sources[0]["derived"], 0);
        assert_eq!((sources[1]["entity"]["id"].as_str(), sources[1]["derived"].as_u64()), (Some(source.as_str()), Some(1)));
        assert!(sources.iter().all(|s| s["entity"]["content"].is_null()));
        assert_eq!(answer["max_bytes"], 1024 * 1024);

        let missing = list(State(w.state.clone()), Path("not-a-project".into())).await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_hostile_name_is_kept_inside_the_folder_and_the_original_is_bounded() {
        let w = world().await;
        let sent = format!("..\\..\\{}\n.md", "n".repeat(400));
        let (status, answer) = drop_file(&w, query("reuniones", &sent), b"texto").await;
        assert_eq!(status, StatusCode::CREATED, "{answer}");
        assert_eq!(files_in(&w.folder), 1);
        assert!(answer["entity"]["fields"]["original_name"].as_str().unwrap().chars().count() <= MAX_ORIGINAL_NAME_CHARS);
        assert!(!answer["entity"]["fields"]["original_name"].as_str().unwrap().contains('\n'));
        let around = std::fs::read_dir(w.folder.parent().unwrap()).unwrap().count();
        assert_eq!(around, 3, "next to the folder there are only the code folder and the database");
    }
}
