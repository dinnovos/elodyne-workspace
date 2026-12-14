// Conversations — the Claude Code sessions of a project, read from the user's own Claude folder.
//
//   GET /api/v1/projects/{id}/conversations
//       → { items: [{ id, title, first_prompt, last_prompt, started_at, last_activity,
//                     git_branch, size_bytes }] }   newest first, at most MAX_CONVERSATIONS
//
// Claude Code keeps one `<session id>.jsonl` per conversation in
// `~/.claude/projects/<the project's folder with every symbol turned into "-">/`. Nothing is
// written there. To list them only the start and the end of each file are read (they can be
// hundreds of megabytes), and what was read is kept in memory until the file changes. What was
// said in each conversation is also copied into the database (`transcripts.rs`), so it can be
// read and searched after Claude Code compacts or deletes the file. The format is Claude Code's own and not a public interface, so every field is optional
// and a line that does not parse is skipped: at worst a conversation is listed with less detail.
//
// A conversation belongs to the project when its folder says so (`cwd` of its first record), not
// only because of the name of the folder it sits in. It is listed only if the person typed
// something in it, since an empty one cannot be resumed.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use elodyne_memory::{Confirmation, Entity, EntityPatch, MemoryError, NewConversation, NewRelation, TranscriptMessage};

use crate::message_images::{find_images, read_image, ImageProblem};
use crate::routes::canvas::broadcast_data_changed;
use crate::routes::claude_integration::home_dir;
use crate::routes::terminal::primary_folder;
use crate::state::AppState;
use crate::transcripts::CopyError;

/// Where Claude Code keeps its conversations, under the home folder.
const CLAUDE_PROJECTS_PATH: &str = ".claude/projects";
const MAX_CONVERSATIONS: usize = 100;
/// Files remembered across projects; past this the memory starts over rather than grow.
const MAX_CACHED_FILES: usize = 1_000;
/// How much of the start and of the end of a file is read. A line cut by a window is skipped.
const HEAD_BYTES: u64 = 128 * 1024;
const TAIL_BYTES: u64 = 128 * 1024;
const MAX_TITLE_CHARS: usize = 120;
const MAX_PROMPT_CHARS: usize = 300;
/// What Claude Code writes as a "message from the user" that the person did not type.
const SYSTEM_PROMPT_PREFIXES: [&str; 5] = ["<command-", "<local-command", "<system-reminder", "<bash-", "<task-notification"];

/// Blocks an editor or Claude Code puts inside a message the person typed (the file open in the
/// IDE, the selected text, reminders). They are not what the person said.
const CONTEXT_TAGS: [&str; 3] = ["ide_opened_file", "ide_selection", "system-reminder"];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Conversation {
    /// The session id: what `claude --resume` takes. Always a UUID.
    pub id:            String,
    /// The title Claude gave it, when it has one.
    pub title:         Option<String>,
    pub first_prompt:  String,
    pub last_prompt:   Option<String>,
    pub started_at:    Option<String>,
    /// When the file last changed.
    pub last_activity: String,
    pub git_branch:    Option<String>,
    pub size_bytes:    u64,
    /// The conversation's entity in the memory (every listed conversation gets one).
    pub entity_id:     Option<String>,
    /// How many things (decisions, tasks...) came out of it.
    pub linked:        usize,
}

/// Everything read from one file, kept while the file does not change.
#[derive(Debug, Clone, Default)]
struct Parsed {
    cwd:          Option<String>,
    git_branch:   Option<String>,
    started_at:   Option<String>,
    first_prompt: Option<String>,
    last_prompt:  Option<String>,
    title:        Option<String>,
}

struct CacheEntry {
    modified: SystemTime,
    len:      u64,
    parsed:   Parsed,
}

static CACHE: LazyLock<Mutex<HashMap<PathBuf, CacheEntry>>> = LazyLock::new(Default::default);

/// Letters of the session id that make the default title ("Conversación 0b9f3c1e").
const TITLE_ID_CHARS: usize = 8;

/// The entity of a conversation, created the first time Elodyne hears of it (the session-start
/// hook, or Claude saving something with its session). The title is a placeholder until the real
/// one is read from the conversation's file.
pub(crate) async fn register(
    state:      &AppState,
    project_id: &str,
    session_id: &str,
    how:        Option<&str>,
) -> Result<(Entity, bool), MemoryError> {
    let result = state.entities.ensure_conversation(NewConversation {
        user_id:     state.user_id.clone(),
        project_id:  project_id.to_string(),
        session_id:  session_id.to_string(),
        title:       placeholder_title(session_id),
        occurred_at: chrono::Utc::now().to_rfc3339(),
        started_how: how.map(str::to_string),
    }).await?;
    if result.1 {
        broadcast_data_changed(&state.canvas_channel, "memory");
    }
    Ok(result)
}

/// The entity of the conversation `session`, created if Elodyne has not heard of it yet and the
/// project is known.
pub(crate) async fn conversation_entity(state: &AppState, project_id: Option<&str>, session: &str) -> Result<Option<Entity>, MemoryError> {
    if let Some(found) = state.entities.find_conversation(&state.user_id, session).await? {
        return Ok(Some(found));
    }
    match project_id {
        Some(pid) => Ok(Some(register(state, pid, session, None).await?.0)),
        None => Ok(None),
    }
}

/// Ties what came out of a conversation to it (`came_from`). Returns a line to tell the author,
/// or nothing when the kind does not come from a conversation. It never guesses: the caller
/// names the session.
pub(crate) async fn tie_to_conversation(
    state:            &AppState,
    entity:           &Entity,
    session:          &str,
    confirmation:     Confirmation,
    asserted_by:      &str,
    asserted_by_name: Option<&str>,
) -> Option<String> {
    if !elodyne_memory::comes_from_conversation(&entity.kind) {
        return None;
    }
    let conversation = match conversation_entity(state, entity.project_id.as_deref(), session).await {
        Ok(Some(c)) => c,
        Ok(None) => return Some("Not tied to the conversation: Elodyne does not know it yet and this has no project.".to_string()),
        Err(e) => return Some(format!("Not tied to the conversation: {e}")),
    };
    let result = state.entities.add_relation(NewRelation {
        user_id: state.user_id.clone(),
        from: entity.id.clone(),
        to: conversation.id.clone(),
        relation: "came_from".to_string(),
        asserted_by: asserted_by.to_string(),
        asserted_by_name: asserted_by_name.map(str::to_string),
        confirmation,
        note: None,
    }).await;
    Some(match result {
        Ok(_) => format!("Tied to its conversation «{}».", conversation.title),
        Err(e) => format!("Not tied to the conversation: {e}"),
    })
}

fn placeholder_title(session_id: &str) -> String {
    let short: String = session_id.chars().take(TITLE_ID_CHARS).collect();
    format!("Conversación {short}")
}

/// The title of a conversation's entity: the one Claude Code gave it, or how it began.
fn wanted_title(conversation: &Conversation) -> String {
    if let Some(title) = &conversation.title {
        return title.clone();
    }
    let mut text: String = conversation.first_prompt.chars().take(MAX_TITLE_CHARS).collect();
    if conversation.first_prompt.chars().count() > MAX_TITLE_CHARS {
        text.push('…');
    }
    text
}

/// Gives every listed conversation its entity (those that began before Elodyne knew about them
/// get one now, dated when they started), keeps the title of the ones whose title Elodyne wrote
/// up to date with the file, and counts what came out of each. Writes only what changed.
async fn attach_entities(state: &AppState, project_id: &str, items: &mut [Conversation]) -> Result<(), MemoryError> {
    let user = &state.user_id;
    let ids: Vec<String> = items.iter().map(|c| c.id.clone()).collect();
    let mut known: HashMap<String, Entity> = state.entities.find_conversations(user, &ids).await?
        .into_iter()
        .filter_map(|e| e.fields["session_id"].as_str().map(str::to_string).map(|session| (session, e)))
        .collect();
    let mut changed = false;

    for conversation in items.iter() {
        let wanted = wanted_title(conversation);
        match known.get(&conversation.id) {
            None => {
                let (entity, created) = state.entities.ensure_conversation(NewConversation {
                    user_id:     user.clone(),
                    project_id:  project_id.to_string(),
                    session_id:  conversation.id.clone(),
                    title:       wanted,
                    occurred_at: conversation.started_at.clone().unwrap_or_else(|| conversation.last_activity.clone()),
                    started_how: None,
                }).await?;
                changed |= created;
                known.insert(conversation.id.clone(), entity);
            }
            Some(entity) => {
                let ours = entity.fields["synced_title"].as_str() == Some(entity.title.as_str());
                if ours && entity.title != wanted {
                    let patch = EntityPatch {
                        title: Some(wanted.clone()),
                        fields: Some(serde_json::json!({ "synced_title": wanted })),
                        ..Default::default()
                    };
                    if let Some(updated) = state.entities.update(user, &entity.id, patch).await? {
                        changed = true;
                        known.insert(conversation.id.clone(), updated);
                    }
                }
            }
        }
    }

    let entity_ids: Vec<String> = known.values().map(|e| e.id.clone()).collect();
    let counts = state.entities.incoming_counts(user, "came_from", &entity_ids).await?;
    for conversation in items.iter_mut() {
        if let Some(entity) = known.get(&conversation.id) {
            conversation.entity_id = Some(entity.id.clone());
            conversation.linked = counts.get(&entity.id).copied().unwrap_or(0);
        }
    }
    if changed {
        broadcast_data_changed(&state.canvas_channel, "memory");
    }
    Ok(())
}

/// True for the id Claude Code gives a conversation: the only ids that reach a file path or a command.
pub fn is_uuid(text: &str) -> bool {
    elodyne_memory::is_session_id(text)
}

/// The name Claude Code gives a project's folder: every character that is not a letter or a
/// digit becomes "-".
fn folder_name(project_path: &str) -> String {
    project_path.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

pub(crate) fn same_folder(a: &str, b: &str) -> bool {
    let normalize = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    normalize(a) == normalize(b)
}

/// Where the conversations of a project that lives in `project_path` are kept.
fn conversations_dir(home: &Path, project_path: &str) -> PathBuf {
    home.join(CLAUDE_PROJECTS_PATH).join(folder_name(project_path))
}

/// The text without its `<tag>…</tag>` context blocks. A block that is never closed is left as is.
fn without_context_blocks(text: &str) -> String {
    let mut text = text.to_string();
    for tag in CONTEXT_TAGS {
        let (open, close) = (format!("<{tag}>"), format!("</{tag}>"));
        while let Some(start) = text.find(&open) {
            let Some(length) = text[start..].find(&close) else { break };
            text.replace_range(start..start + length + close.len(), " ");
        }
    }
    text
}

fn tidy(text: &str, max_chars: usize) -> Option<String> {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.is_empty() {
        return None;
    }
    if flat.chars().count() <= max_chars {
        return Some(flat);
    }
    let cut: String = flat.chars().take(max_chars).collect();
    Some(format!("{}…", cut.trim_end()))
}

/// What the person typed, when the record is a message of theirs, on one line and cut short.
fn human_prompt(record: &Value) -> Option<String> {
    tidy(&human_text(record)?, MAX_PROMPT_CHARS)
}

/// What the person typed, as typed (without the editor's context blocks), when the record is a
/// message of theirs.
pub(crate) fn human_text(record: &Value) -> Option<String> {
    if record.get("type")?.as_str()? != "user" {
        return None;
    }
    if record.get("isSidechain").and_then(Value::as_bool) == Some(true)
        || record.get("isMeta").and_then(Value::as_bool) == Some(true)
        // The summary Claude Code writes when it compacts a conversation: not something anyone typed.
        || record.get("isCompactSummary").and_then(Value::as_bool) == Some(true)
        || record.get("isVisibleInTranscriptOnly").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    if let Some(kind) = record.get("origin").and_then(|o| o.get("kind")).and_then(Value::as_str) {
        if kind != "human" {
            return None;
        }
    }
    let content = record.get("message")?.get("content")?;
    let text = match content {
        Value::String(s) => s.clone(),
        // Answers to tools come as a list with a `tool_result`; a typed message with an image
        // comes as a list too, and its text is what counts.
        Value::Array(blocks) => {
            if blocks.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")) {
                return None;
            }
            // The editor's context often rides in a block of its own, before what was typed.
            let texts: Vec<&str> = blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect();
            if texts.is_empty() {
                return None;
            }
            texts.join(" ")
        }
        _ => return None,
    };
    let text = without_context_blocks(&text);
    let trimmed = text.trim_start();
    if SYSTEM_PROMPT_PREFIXES.iter().any(|p| trimmed.starts_with(p)) {
        return None;
    }
    Some(text)
}

pub(crate) fn text_field(record: &Value, key: &str) -> Option<String> {
    record.get(key)?.as_str().map(str::to_string)
}

/// `len` bytes of the file from `start`. Returns the bytes and whether they reach the end of it.
fn read_window(file: &mut File, start: u64, len: u64, size: u64) -> std::io::Result<(Vec<u8>, bool)> {
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(len).read_to_end(&mut bytes)?;
    Ok((bytes, start + len >= size))
}

fn records(window: &[u8], skip_first: bool, skip_last: bool) -> Vec<Value> {
    let text = String::from_utf8_lossy(window);
    let mut lines: Vec<&str> = text.split('\n').collect();
    if skip_first && !lines.is_empty() {
        lines.remove(0);
    }
    if skip_last {
        lines.pop();
    }
    lines.into_iter().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).collect()
}

fn read_file(path: &Path, size: u64) -> std::io::Result<Parsed> {
    let mut file = File::open(path)?;
    let mut parsed = Parsed::default();

    let (head, head_reaches_end) = read_window(&mut file, 0, HEAD_BYTES, size)?;
    for record in records(&head, false, !head_reaches_end) {
        if parsed.cwd.is_none() {
            parsed.cwd = text_field(&record, "cwd");
        }
        if parsed.git_branch.is_none() {
            parsed.git_branch = text_field(&record, "gitBranch").filter(|b| b != "HEAD");
        }
        if parsed.first_prompt.is_none() {
            if let Some(prompt) = human_prompt(&record) {
                parsed.first_prompt = Some(prompt);
                parsed.started_at = text_field(&record, "timestamp");
            }
        }
        if let Some(title) = text_field(&record, "aiTitle").and_then(|t| tidy(&t, MAX_TITLE_CHARS)) {
            parsed.title = Some(title);
        }
    }

    // The newest title and message are at the end; a short file was all read already.
    if size > HEAD_BYTES {
        let start = size.saturating_sub(TAIL_BYTES).max(HEAD_BYTES.min(size));
        let (tail, _) = read_window(&mut file, start, TAIL_BYTES, size)?;
        for record in records(&tail, start > 0, false) {
            if let Some(title) = text_field(&record, "aiTitle").and_then(|t| tidy(&t, MAX_TITLE_CHARS)) {
                parsed.title = Some(title);
            }
            if let Some(prompt) = human_prompt(&record) {
                parsed.last_prompt = Some(prompt);
            }
        }
    } else {
        for record in records(&head, false, !head_reaches_end) {
            if let Some(prompt) = human_prompt(&record) {
                parsed.last_prompt = Some(prompt);
            }
        }
    }
    Ok(parsed)
}

fn rfc3339(time: SystemTime) -> String {
    DateTime::<Utc>::from(time).to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// The conversations kept in `dir` that belong to the project in `project_path`, newest first.
fn list_in(dir: &Path, project_path: &str) -> Vec<Conversation> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };

    // A link is skipped: `DirEntry::metadata` does not follow it, so it is not "a file".
    let mut files: Vec<(PathBuf, String, SystemTime, u64)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                return None;
            }
            let id = path.file_stem()?.to_str()?.to_string();
            let meta = entry.metadata().ok().filter(std::fs::Metadata::is_file)?;
            is_uuid(&id).then(|| (path, id, meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len()))
        })
        .collect();
    files.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.cmp(&b.1)));
    files.truncate(MAX_CONVERSATIONS);

    let mut found = Vec::new();
    let mut seen: Vec<PathBuf> = Vec::new();

    for (path, id, modified, len) in files {
        seen.push(path.clone());
        let cached = CACHE.lock().ok().and_then(|cache| {
            cache.get(&path).filter(|e| e.modified == modified && e.len == len).map(|e| e.parsed.clone())
        });
        let parsed = match cached {
            Some(parsed) => parsed,
            None => match read_file(&path, len) {
                Ok(parsed) => {
                    if let Ok(mut cache) = CACHE.lock() {
                        if cache.len() >= MAX_CACHED_FILES {
                            cache.clear();
                        }
                        cache.insert(path.clone(), CacheEntry { modified, len, parsed: parsed.clone() });
                    }
                    parsed
                }
                Err(e) => {
                    tracing::warn!(file = %path.display(), error = %e, "could not read a conversation file");
                    continue;
                }
            },
        };
        let p = &parsed;
        if let (Some(first_prompt), Some(cwd)) = (&p.first_prompt, &p.cwd) {
            if same_folder(cwd, project_path) {
                found.push(Conversation {
                    id,
                    title: p.title.clone(),
                    first_prompt: first_prompt.clone(),
                    last_prompt: p.last_prompt.clone().filter(|l| l != first_prompt),
                    started_at: p.started_at.clone(),
                    last_activity: rfc3339(modified),
                    git_branch: p.git_branch.clone(),
                    size_bytes: len,
                    entity_id: None,
                    linked: 0,
                });
            }
        }
    }
    // Forget the files of this folder that are gone or no longer among the newest; other
    // projects' entries stay, so two desktops do not make each other read everything again.
    if let Ok(mut cache) = CACHE.lock() {
        cache.retain(|path, _| path.parent() != Some(dir) || seen.contains(path));
    }
    found
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

pub async fn list(State(state): State<AppState>, AxumPath(project_id): AxumPath<String>) -> Response {
    let project = match state.projects.get(&project_id).await {
        Ok(Some(project)) => project,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, &format!("project '{project_id}' not found")),
        Err(e) => {
            tracing::error!(error = %e, "could not read the project for its conversations");
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
        }
    };
    let (Some(folder), Some(home)) = (primary_folder(&project), home_dir()) else {
        return Json(serde_json::json!({ "items": [] })).into_response();
    };
    let project_path = folder.to_string_lossy().into_owned();
    let project_path_for_copy = project_path.clone();
    let dir = conversations_dir(&home, &project_path);
    let copy_dir = dir.clone();
    match tokio::task::spawn_blocking(move || list_in(&dir, &project_path)).await {
        Ok(mut items) => {
            // The list is the files' truth; the memory only adds to it, so a failure here costs
            // the links, never the list.
            if let Err(e) = attach_entities(&state, &project.id, &mut items).await {
                tracing::warn!(error = %e, "could not tie the conversations to the memory");
            }
            copy_in_background(&state, &project.id, &project_path_for_copy, &copy_dir, items.iter().map(|c| c.id.clone()).collect());
            Json(serde_json::json!({ "items": items })).into_response()
        }
        Err(e) => {
            tracing::error!(error = %e, "listing conversations failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        }
    }
}

/// Brings Elodyne's copy of each conversation up to date, one after another and without making the
/// list wait, so what is said is kept before Claude Code forgets or deletes it. A conversation
/// already copied costs a look at its size.
fn copy_in_background(state: &AppState, project_id: &str, project_path: &str, dir: &Path, sessions: Vec<String>) {
    if !state.copies.begin_sweep(project_id) {
        return;
    }
    let (state, project_id, project_path, dir) = (state.clone(), project_id.to_string(), project_path.to_string(), dir.to_path_buf());
    tokio::spawn(async move {
        for session in sessions.iter().filter(|s| is_uuid(s)) {
            let path = dir.join(format!("{session}.jsonl"));
            match state.copies.run(&state.transcripts, &state.user_id, &project_id, &project_path, session, &path).await {
                Ok(_) | Err(CopyError::Busy) => {}
                Err(e) => tracing::warn!(error = %e, session = %session, "copying a conversation failed"),
            }
        }
        state.copies.end_sweep(&project_id);
    });
}

// ---------------------------------------------------------------------------
// The messages of one conversation (what the terminal's "Conversación" tab shows)
// ---------------------------------------------------------------------------
//
// They are read from Elodyne's own copy (`transcripts.rs`), which is brought up to date from the
// conversation's file every time they are asked for: the file may be gone or forgotten by
// Claude Code tomorrow, the copy is not.

/// Messages in a page.
const PAGE_SIZE: usize = 40;
/// How long a request waits for a copy it started before answering with what there is so far.
const COPY_WAIT: std::time::Duration = std::time::Duration::from_millis(1500);
/// Results of a search.
const SEARCH_RESULTS: usize = 30;
/// Characters of context on each side of a match.
const SNIPPET_RADIUS: usize = 80;

#[derive(Debug, Serialize)]
struct MessageOut {
    seq:  u64,
    /// The record's id in the file; it stays the same while the conversation grows.
    id:   String,
    role: String,
    /// `message`, `action` (what Claude did, one line each) or `compact` (where it compacted).
    kind: String,
    text: String,
    at:   Option<String>,
    /// The text was longer than what is kept and was cut.
    cut:  bool,
    /// The images the person's message points at, numbered: `GET …/messages/{seq}/images/{n}` serves each.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<ImageOut>,
}

/// An image a message names. `matched` is the text it was written as, so the reader can take it out of the text.
#[derive(Debug, Serialize)]
struct ImageOut {
    n:       usize,
    name:    String,
    matched: String,
}

impl From<TranscriptMessage> for MessageOut {
    fn from(m: TranscriptMessage) -> Self {
        // Only what the person wrote: what Claude says about a path is not a picture to show.
        let images = if m.role == "user" && m.kind == "message" {
            find_images(&m.text).into_iter().enumerate()
                .map(|(n, found)| ImageOut { n, name: found.name(), matched: found.matched })
                .collect()
        } else {
            Vec::new()
        };
        Self { seq: m.seq, id: m.uid, role: m.role, kind: m.kind, text: m.text, at: m.at, cut: m.cut, images }
    }
}

#[derive(Debug, Deserialize)]
pub struct PageQuery {
    /// From 0; the newest page when left out.
    page: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    q: Option<String>,
}

/// The conversation's file and its project's folder, or the answer to give when it is not one.
pub(crate) async fn conversation_file(state: &AppState, project_id: &str, session_id: &str) -> Result<(PathBuf, String), Response> {
    if !is_uuid(session_id) {
        return Err(json_error(StatusCode::BAD_REQUEST, "a conversation id is a UUID"));
    }
    let project = match state.projects.get(project_id).await {
        Ok(Some(project)) => project,
        Ok(None) => return Err(json_error(StatusCode::NOT_FOUND, &format!("project '{project_id}' not found"))),
        Err(e) => {
            tracing::error!(error = %e, "could not read the project for a conversation's messages");
            return Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error"));
        }
    };
    let (Some(folder), Some(home)) = (primary_folder(&project), home_dir()) else {
        return Err(json_error(StatusCode::NOT_FOUND, "conversation not found"));
    };
    let project_path = folder.to_string_lossy().into_owned();
    Ok((conversations_dir(&home, &project_path).join(format!("{session_id}.jsonl")), project_path))
}

fn internal(context: &str, e: &dyn std::fmt::Display) -> Response {
    tracing::error!(error = %e, "{context}");
    json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
}

/// Starts bringing the copy up to date when the file has something new, and waits a moment for it.
pub(crate) async fn refresh_copy(state: &AppState, project_id: &str, project_path: &str, session: &str, path: &Path) {
    let Ok(meta) = tokio::fs::symlink_metadata(path).await else { return };
    if !meta.is_file() {
        return;
    }
    let up_to_date = matches!(
        state.transcripts.state(&state.user_id, project_id, session).await,
        Ok(Some(s)) if s.offset == meta.len() && s.file_size == meta.len()
    );
    if up_to_date || state.copies.progress(project_id, session).is_some() {
        return;
    }
    let (state, project_id, project_path, session, path) =
        (state.clone(), project_id.to_string(), project_path.to_string(), session.to_string(), path.to_path_buf());
    let task = tokio::spawn(async move {
        match state.copies.run(&state.transcripts, &state.user_id, &project_id, &project_path, &session, &path).await {
            Ok(_) | Err(CopyError::Busy) => {}
            Err(e) => tracing::warn!(error = %e, session = %session, "copying a conversation failed"),
        }
    });
    let _ = tokio::time::timeout(COPY_WAIT, task).await;
}

/// GET /api/v1/projects/{project_id}/conversations/{session_id}/messages?page=
pub async fn messages(
    State(state): State<AppState>,
    AxumPath((project_id, session_id)): AxumPath<(String, String)>,
    Query(query): Query<PageQuery>,
) -> Response {
    let (path, project_path) = match conversation_file(&state, &project_id, &session_id).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    refresh_copy(&state, &project_id, &project_path, &session_id, &path).await;

    let copy_state = match state.transcripts.state(&state.user_id, &project_id, &session_id).await {
        Ok(copy_state) => copy_state,
        Err(e) => return internal("could not read the state of a conversation's copy", &e),
    };
    let progress = state.copies.progress(&project_id, &session_id);
    let Some(copy_state) = copy_state else {
        return match progress {
            // The first read of a big file is still going.
            Some(p) => Json(serde_json::json!({
                "items": [], "total": 0, "page": 0, "pages": 0, "page_size": PAGE_SIZE,
                "copy": { "state": "copying", "done": p.done.load(Ordering::Relaxed), "total": p.total.load(Ordering::Relaxed) },
            })).into_response(),
            None => json_error(StatusCode::NOT_FOUND, "conversation not found"),
        };
    };

    let total = copy_state.next_seq;
    let pages = total.div_ceil(PAGE_SIZE as u64);
    let page = query.page.unwrap_or_else(|| pages.saturating_sub(1)).min(pages.saturating_sub(1));
    let items = match state.transcripts.page(&state.user_id, &project_id, &session_id, page * PAGE_SIZE as u64, PAGE_SIZE).await {
        Ok(items) => items.into_iter().map(MessageOut::from).collect::<Vec<_>>(),
        Err(e) => return internal("could not read a conversation's messages", &e),
    };
    let copy = match progress {
        Some(p) => serde_json::json!({ "state": "copying", "done": p.done.load(Ordering::Relaxed), "total": p.total.load(Ordering::Relaxed) }),
        None => serde_json::json!({ "state": "ready" }),
    };
    Json(serde_json::json!({ "items": items, "total": total, "page": page, "pages": pages, "page_size": PAGE_SIZE, "copy": copy })).into_response()
}

/// GET /api/v1/projects/{project_id}/conversations/{session_id}/messages/{seq}/images/{n}
///
/// An image the person's message names. The path is found here, in the message Elodyne kept, never taken
/// from the request, and only a regular file that starts like a picture is sent.
pub async fn message_image(
    State(state): State<AppState>,
    AxumPath((project_id, session_id, seq, n)): AxumPath<(String, String, u64, usize)>,
) -> Response {
    if let Err(response) = conversation_file(&state, &project_id, &session_id).await {
        return response;
    }
    let message = match state.transcripts.page(&state.user_id, &project_id, &session_id, seq, 1).await {
        Ok(page) => page.into_iter().find(|m| m.seq == seq),
        Err(e) => return internal("could not read a message for its image", &e),
    };
    let found = message
        .filter(|m| m.role == "user" && m.kind == "message")
        .and_then(|m| find_images(&m.text).into_iter().nth(n));
    let Some(found) = found else {
        return json_error(StatusCode::NOT_FOUND, "that message has no such image");
    };
    match read_image(&found.path, state.attachments.max_bytes()).await {
        Ok((kind, bytes)) => (
            [
                (header::CONTENT_TYPE, kind.mime()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (header::CACHE_CONTROL, "private, max-age=300"),
                // A page of another site cannot show it even though the request needs no origin to be sent.
                (header::HeaderName::from_static("cross-origin-resource-policy"), "same-site"),
            ],
            bytes,
        ).into_response(),
        Err(ImageProblem::TooLarge) => json_error(StatusCode::PAYLOAD_TOO_LARGE, "the image is too large to show"),
        Err(_) => json_error(StatusCode::NOT_FOUND, "the image is not there any more"),
    }
}

/// A few words of `text` around where the search text first shows up (or its start).
fn snippet(text: &str, query: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let folded: Vec<char> = chars.iter().map(|c| elodyne_memory::fold_char(*c)).collect();
    let at = query
        .split_whitespace()
        .filter_map(|word| {
            let word: Vec<char> = word.chars().map(elodyne_memory::fold_char).collect();
            (!word.is_empty()).then(|| folded.windows(word.len()).position(|w| w == word.as_slice())).flatten()
        })
        .min()
        .unwrap_or(0);
    let start = at.saturating_sub(SNIPPET_RADIUS);
    let end = (at + SNIPPET_RADIUS).min(chars.len());
    let body: String = chars[start..end].iter().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    format!("{}{body}{}", if start > 0 { "…" } else { "" }, if end < chars.len() { "…" } else { "" })
}

/// GET /api/v1/projects/{project_id}/conversations/{session_id}/messages/search?q=
pub async fn search_messages(
    State(state): State<AppState>,
    AxumPath((project_id, session_id)): AxumPath<(String, String)>,
    Query(query): Query<SearchQuery>,
) -> Response {
    if let Err(response) = conversation_file(&state, &project_id, &session_id).await {
        return response;
    }
    let text = query.q.unwrap_or_default();
    // One more than is shown, to know whether there were more.
    match state.transcripts.search(&state.user_id, &project_id, &session_id, &text, SEARCH_RESULTS + 1).await {
        Ok(hits) => {
            let truncated = hits.len() > SEARCH_RESULTS;
            let items: Vec<_> = hits
                .into_iter()
                .take(SEARCH_RESULTS)
                .map(|m| serde_json::json!({
                    "seq": m.seq, "id": m.uid, "role": m.role, "at": m.at,
                    "snippet": snippet(&m.text, &text), "page": m.seq / PAGE_SIZE as u64,
                }))
                .collect();
            Json(serde_json::json!({ "items": items, "truncated": truncated })).into_response()
        }
        Err(MemoryError::Invalid(why)) => json_error(StatusCode::UNPROCESSABLE_ENTITY, &why),
        Err(e) => internal("searching a conversation failed", &e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const ID_A: &str = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
    const ID_B: &str = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
    const PROJECT: &str = "d:\\work\\albi";

    fn user(prompt: &str, cwd: &str, time: &str) -> String {
        serde_json::json!({ "type": "user", "cwd": cwd, "gitBranch": "main", "timestamp": time,
            "origin": { "kind": "human" }, "message": { "role": "user", "content": prompt } }).to_string()
    }
    fn title(text: &str) -> String {
        serde_json::json!({ "type": "ai-title", "aiTitle": text }).to_string()
    }
    fn write(dir: &Path, name: &str, lines: &[String]) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();
        path
    }
    fn set_age(path: &Path, seconds_ago: u64) {
        let when = SystemTime::now() - std::time::Duration::from_secs(seconds_ago);
        File::options().write(true).open(path).unwrap().set_modified(when).unwrap();
    }

    #[test]
    fn only_uuids_are_ids() {
        assert!(is_uuid(ID_A));
        assert!(is_uuid("0809B3C5-eda4-4d1f-81b3-fa7359a6dae0"));
        for bad in ["", "abc", "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa", "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaag",
                    "../etc/passwd", "aaaaaaaa_1111_4111_8111_aaaaaaaaaaaa", "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa;",
                    "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa --dangerously-skip-permissions"] {
            assert!(!is_uuid(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_folder_is_named_the_way_claude_code_names_it() {
        assert_eq!(folder_name("d:\\proyectos\\dinnovos\\elodyne"), "d--proyectos-dinnovos-elodyne");
        assert_eq!(folder_name("/home/ana/my app.v2"), "-home-ana-my-app-v2");
        assert!(same_folder("D:\\Work\\Albi\\", "d:/work/albi"));
        assert!(!same_folder("d:\\work\\albi2", "d:\\work\\albi"));
        let dir = conversations_dir(Path::new("/h"), "/home/ana/app");
        assert_eq!(dir, Path::new("/h").join(".claude/projects").join("-home-ana-app"));
    }

    #[test]
    fn lists_what_the_project_talked_about_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let old = write(dir.path(), &format!("{ID_A}.jsonl"), &[
            user("How do we handle refunds?", PROJECT, "2026-11-01T10:00:00.000Z"), title("Refund rules"),
        ]);
        let new = write(dir.path(), &format!("{ID_B}.jsonl"), &[
            user("Fix the login", PROJECT, "2026-11-20T09:00:00.000Z"), title("Login fix"),
            user("Now the logout too", PROJECT, "2026-11-20T09:30:00.000Z"),
        ]);
        set_age(&old, 5_000);
        set_age(&new, 100);

        let found = list_in(dir.path(), PROJECT);
        assert_eq!(found.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), [ID_B, ID_A]);
        assert_eq!(found[0].title.as_deref(), Some("Login fix"));
        assert_eq!(found[0].first_prompt, "Fix the login");
        assert_eq!(found[0].last_prompt.as_deref(), Some("Now the logout too"));
        assert_eq!(found[0].git_branch.as_deref(), Some("main"));
        assert_eq!(found[0].started_at.as_deref(), Some("2026-11-20T09:00:00.000Z"));
        assert!(found[0].last_activity.ends_with('Z'));
        // A conversation with a single message has no separate "last".
        assert_eq!(found[1].last_prompt, None);
    }

    #[test]
    fn leaves_out_what_is_not_a_conversation_of_this_project() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), &format!("{ID_A}.jsonl"), &[user("mine", PROJECT, "2026-11-01T10:00:00.000Z")]);
        write(dir.path(), &format!("{ID_B}.jsonl"), &[user("another project", "d:\\work\\other", "2026-11-01T10:00:00.000Z")]);
        write(dir.path(), "cccccccc-3333-4333-8333-cccccccccccc.jsonl", &[title("never typed anything")]);
        write(dir.path(), "not-an-id.jsonl", &[user("bad name", PROJECT, "2026-11-01T10:00:00.000Z")]);
        write(dir.path(), &format!("{ID_A}.txt"), &[user("bad extension", PROJECT, "2026-11-01T10:00:00.000Z")]);
        std::fs::create_dir(dir.path().join("dddddddd-4444-4444-8444-dddddddddddd.jsonl")).unwrap();

        let found = list_in(dir.path(), PROJECT);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].first_prompt, "mine");
        assert!(list_in(&dir.path().join("missing"), PROJECT).is_empty());
    }

    #[test]
    fn what_claude_or_the_tools_wrote_is_not_taken_for_what_the_person_typed() {
        let dir = tempfile::tempdir().unwrap();
        // An answer to a tool, with a note Claude Code attached next to it.
        let tool_result = serde_json::json!({ "type": "user", "cwd": PROJECT, "origin": { "kind": "human" },
            "message": { "content": [{ "type": "tool_result", "content": "file contents" },
                                     { "type": "text", "text": "a reminder that rode along" }] } }).to_string();
        let sidechain = serde_json::json!({ "type": "user", "cwd": PROJECT, "isSidechain": true,
            "message": { "content": "a subagent was told this" } }).to_string();
        let meta = serde_json::json!({ "type": "user", "cwd": PROJECT, "isMeta": true,
            "message": { "content": "a note for the model" } }).to_string();
        let injected = serde_json::json!({ "type": "user", "cwd": PROJECT, "origin": { "kind": "task-notification" },
            "message": { "content": "a background task ended" } }).to_string();
        let command = user("<command-name>/clear</command-name>", PROJECT, "2026-11-01T09:00:00.000Z");
        let with_image = serde_json::json!({ "type": "user", "cwd": PROJECT, "timestamp": "2026-11-01T11:00:00.000Z",
            "message": { "content": [{ "type": "image" }, { "type": "text", "text": "  look at\n this   screenshot " }] } }).to_string();
        write(dir.path(), &format!("{ID_A}.jsonl"), &[tool_result, sidechain, meta, injected, command, with_image]);

        let found = list_in(dir.path(), PROJECT);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].first_prompt, "look at this screenshot");
    }

    #[test]
    fn survives_garbage_and_a_line_cut_in_half() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("{ID_A}.jsonl"));
        let mut file = File::create(&path).unwrap();
        writeln!(file, "not json at all").unwrap();
        writeln!(file, "{}", user("first", PROJECT, "2026-11-01T10:00:00.000Z")).unwrap();
        writeln!(file, "{{\"type\": \"user\", \"message\": {{\"content\": \"cut in ha").unwrap();
        drop(file);
        let found = list_in(dir.path(), PROJECT);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].first_prompt, "first");
    }

    #[test]
    fn a_huge_file_is_read_by_its_two_ends_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("{ID_A}.jsonl"));
        let mut file = File::create(&path).unwrap();
        writeln!(file, "{}", user("The very first thing", PROJECT, "2026-11-01T10:00:00.000Z")).unwrap();
        writeln!(file, "{}", title("Early title")).unwrap();
        let filler = serde_json::json!({ "type": "assistant", "message": { "content": "x".repeat(900) } }).to_string();
        for _ in 0..1_500 {
            writeln!(file, "{filler}").unwrap();
        }
        writeln!(file, "{}", user("The last thing asked", PROJECT, "2026-11-02T10:00:00.000Z")).unwrap();
        writeln!(file, "{}", title("Late title")).unwrap();
        drop(file);
        assert!(std::fs::metadata(&path).unwrap().len() > 3 * HEAD_BYTES);

        let found = list_in(dir.path(), PROJECT);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].first_prompt, "The very first thing");
        assert_eq!(found[0].last_prompt.as_deref(), Some("The last thing asked"));
        assert_eq!(found[0].title.as_deref(), Some("Late title"));
    }

    #[test]
    fn what_the_editor_added_to_a_message_is_not_part_of_it() {
        let ide = "<ide_opened_file>The user opened notes.md in the IDE.</ide_opened_file>";
        let selection = "<ide_selection>The user selected lines 1 to 3</ide_selection>";
        assert_eq!(human_prompt(&serde_json::json!({ "type": "user", "message": { "content": format!("{ide} estoy retomando este proyecto") } })).as_deref(),
                   Some("estoy retomando este proyecto"));
        assert_eq!(human_prompt(&serde_json::json!({ "type": "user", "message": { "content": format!("{ide}{selection}
revisa esto") } })).as_deref(),
                   Some("revisa esto"));
        // The context in a block of its own, what was typed in the next one.
        let blocks = serde_json::json!({ "type": "user", "message": { "content": [
            { "type": "text", "text": ide }, { "type": "text", "text": "ahora si, revisa esto" }] } });
        assert_eq!(human_prompt(&blocks).as_deref(), Some("ahora si, revisa esto"));
        // Nothing but context: the person said nothing.
        assert_eq!(human_prompt(&serde_json::json!({ "type": "user", "message": { "content": ide } })), None);
        // A block that never closes is kept rather than swallowing the message.
        let open = "<ide_opened_file>never closed, then what was typed";
        assert_eq!(human_prompt(&serde_json::json!({ "type": "user", "message": { "content": open } })).as_deref(), Some(open));
    }

    #[test]
    fn text_is_tidied_and_cut() {
        assert_eq!(tidy("  a \n\n b\t c ", 50).as_deref(), Some("a b c"));
        assert_eq!(tidy("   \n ", 50), None);
        let long = tidy(&"palabra ".repeat(100), 20).unwrap();
        assert!(long.chars().count() <= 21 && long.ends_with('…'), "{long}");
        // Cut on characters, never inside one.
        assert!(tidy(&"ñ".repeat(500), 10).is_some());
    }

    #[test]
    fn a_changed_file_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), &format!("{ID_A}.jsonl"), &[user("before", PROJECT, "2026-11-01T10:00:00.000Z")]);
        assert_eq!(list_in(dir.path(), PROJECT)[0].last_prompt, None);
        let mut file = File::options().append(true).open(&path).unwrap();
        writeln!(file, "{}", user("after", PROJECT, "2026-11-01T11:00:00.000Z")).unwrap();
        drop(file);
        assert_eq!(list_in(dir.path(), PROJECT)[0].last_prompt.as_deref(), Some("after"));
    }

    #[test]
    fn listing_one_project_does_not_make_another_read_everything_again() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let path = write(first.path(), &format!("{ID_A}.jsonl"), &[user("one", PROJECT, "2026-11-01T10:00:00.000Z")]);
        let other = "d:/work/other";
        write(second.path(), &format!("{ID_B}.jsonl"), &[user("two", other, "2026-11-01T10:00:00.000Z")]);
        list_in(first.path(), PROJECT);
        list_in(second.path(), other);
        assert!(CACHE.lock().unwrap().contains_key(&path), "the first folder's file was forgotten");
        // A file that is gone is forgotten.
        std::fs::remove_file(&path).unwrap();
        list_in(first.path(), PROJECT);
        assert!(!CACHE.lock().unwrap().contains_key(&path));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_another_file_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = write(outside.path(), "secret.jsonl", &[user("outside", PROJECT, "2026-11-01T10:00:00.000Z")]);
        std::os::unix::fs::symlink(&target, dir.path().join(format!("{ID_A}.jsonl"))).unwrap();
        assert!(list_in(dir.path(), PROJECT).is_empty());
    }

    #[tokio::test]
    async fn an_unknown_project_is_not_found_and_one_without_a_folder_has_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let response = list(State(state.clone()), AxumPath("nope".to_string())).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        let project = state.projects.create(elodyne_memory::NewProject {
            user_id: state.user_id.clone(), name: "No folder".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap();
        let response = list(State(state), AxumPath(project.id)).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), serde_json::json!({ "items": [] }));
    }

    // ── Entities ─────────────────────────────────────────────────────────────

    fn listed(id: &str, title: Option<&str>, prompt: &str) -> Conversation {
        Conversation {
            id: id.to_string(), title: title.map(str::to_string), first_prompt: prompt.to_string(), last_prompt: None,
            started_at: Some("2026-11-01T10:00:00Z".to_string()), last_activity: "2026-11-02T10:00:00Z".to_string(),
            git_branch: None, size_bytes: 1, entity_id: None, linked: 0,
        }
    }

    async fn world() -> (tempfile::TempDir, AppState, String) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(elodyne_memory::NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        (dir, state, project)
    }

    #[tokio::test]
    async fn listing_gives_each_old_conversation_its_entity_dated_when_it_started() {
        let (_dir, state, project) = world().await;
        let mut items = vec![listed(ID_A, Some("Fix the login"), "first words"), listed(ID_B, None, "How do I deploy?")];
        attach_entities(&state, &project, &mut items).await.unwrap();

        let a = state.entities.find_conversation(&state.user_id, ID_A).await.unwrap().unwrap();
        assert_eq!(a.title, "Fix the login");
        assert_eq!(a.occurred_at.as_deref().map(|d| &d[..10]), Some("2026-11-01"));
        assert_eq!(items[0].entity_id.as_deref(), Some(a.id.as_str()));
        let b = state.entities.find_conversation(&state.user_id, ID_B).await.unwrap().unwrap();
        assert_eq!(b.title, "How do I deploy?", "without a title of its own, how it began");

        // Listing again creates nothing new.
        let mut again = vec![listed(ID_A, Some("Fix the login"), "first words")];
        attach_entities(&state, &project, &mut again).await.unwrap();
        assert_eq!(again[0].entity_id.as_deref(), Some(a.id.as_str()));
    }

    #[tokio::test]
    async fn the_title_follows_the_file_until_someone_chooses_another() {
        let (_dir, state, project) = world().await;
        let (hooked, _) = register(&state, &project, ID_A, None).await.unwrap();
        assert_eq!(hooked.title, "Conversación aaaaaaaa");

        // Claude Code names the conversation after it started: the placeholder gives way.
        attach_entities(&state, &project, &mut [listed(ID_A, Some("Fix the login"), "x")]).await.unwrap();
        let named = state.entities.get(&state.user_id, &hooked.id).await.unwrap().unwrap();
        assert_eq!(named.title, "Fix the login");
        attach_entities(&state, &project, &mut [listed(ID_A, Some("Fix the login page"), "x")]).await.unwrap();
        assert_eq!(state.entities.get(&state.user_id, &hooked.id).await.unwrap().unwrap().title, "Fix the login page");

        // A title somebody else chose is not overwritten.
        state.entities.update(&state.user_id, &hooked.id, EntityPatch { title: Some("Login rework".into()), ..Default::default() }).await.unwrap();
        attach_entities(&state, &project, &mut [listed(ID_A, Some("Something new"), "x")]).await.unwrap();
        assert_eq!(state.entities.get(&state.user_id, &hooked.id).await.unwrap().unwrap().title, "Login rework");
    }

    #[tokio::test]
    async fn listing_counts_what_came_out_of_each_conversation() {
        let (_dir, state, project) = world().await;
        let (hooked, _) = register(&state, &project, ID_A, None).await.unwrap();
        for title in ["One", "Two"] {
            let created = state.entities.create(elodyne_memory::NewEntity {
                user_id: state.user_id.clone(), project_id: Some(project.clone()), kind: "decision".into(), subtype: None,
                title: title.into(), summary: String::new(), content: None, status: None,
                confirmation: elodyne_memory::Confirmation::Confirmed, occurred_at: None,
                origin: serde_json::json!({}), fields: serde_json::json!({}),
                created_by: "agent".into(), created_by_name: None, agent_context: None,
            }, false).await.unwrap();
            let elodyne_memory::CreateOutcome::Created(decision) = created else { panic!("duplicate") };
            state.entities.add_relation(elodyne_memory::NewRelation {
                user_id: state.user_id.clone(), from: decision.id, to: hooked.id.clone(), relation: "came_from".into(),
                asserted_by: "agent".into(), asserted_by_name: None,
                confirmation: elodyne_memory::Confirmation::Confirmed, note: None,
            }).await.unwrap();
        }
        let mut items = vec![listed(ID_A, None, "x"), listed(ID_B, None, "y")];
        attach_entities(&state, &project, &mut items).await.unwrap();
        assert_eq!((items[0].linked, items[1].linked), (2, 0));
    }

    #[tokio::test]
    async fn the_messages_route_refuses_an_id_that_is_not_a_conversation() {
        let (_dir, state, project) = world().await;
        let response = messages(State(state.clone()), AxumPath((project.clone(), "../../etc/passwd".to_string())), Query(PageQuery { page: None })).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let response = messages(State(state.clone()), AxumPath(("nope".to_string(), ID_A.to_string())), Query(PageQuery { page: None })).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let response = messages(State(state), AxumPath((project, ID_A.to_string())), Query(PageQuery { page: None })).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "a project without a folder has no conversations");
    }

    const PNG_BYTES: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];

    /// A project with a folder, and a conversation copy holding a user message that names `image`
    /// (seq 0), an assistant message that names it too (seq 1).
    async fn world_with_image(image: &Path) -> (tempfile::TempDir, AppState, String) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let folder = dir.path().join("code");
        std::fs::create_dir_all(&folder).unwrap();
        let project = state.projects.create(elodyne_memory::NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: Some(folder.to_string_lossy().into_owned()),
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        let text = format!("look at \"{}\" please", image.display());
        let message = |uid: &str, role: &str| elodyne_memory::NewTranscriptMessage {
            uid: uid.into(), role: role.into(), kind: "message".into(), text: text.clone(), at: None, cut: false,
        };
        state.transcripts
            .append(&state.user_id, &project, ID_A, &[message("u1", "user"), message("a1", "assistant")], 10, 10)
            .await
            .unwrap();
        (dir, state, project)
    }

    async fn image_at(state: &AppState, project: &str, seq: u64, n: usize) -> Response {
        message_image(State(state.clone()), AxumPath((project.to_string(), ID_A.to_string(), seq, n))).await
    }

    #[tokio::test]
    async fn an_image_the_person_named_is_sent_with_safe_headers() {
        let scratch = tempfile::tempdir().unwrap();
        let image = scratch.path().join("shot.png");
        std::fs::write(&image, PNG_BYTES).unwrap();
        let (_dir, state, project) = world_with_image(&image).await;

        let response = image_at(&state, &project, 0, 0).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(response.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(response.headers()["cross-origin-resource-policy"], "same-site");
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(body.as_ref(), PNG_BYTES);
    }

    #[tokio::test]
    async fn an_image_is_only_sent_for_a_message_of_the_person() {
        let scratch = tempfile::tempdir().unwrap();
        let image = scratch.path().join("shot.png");
        std::fs::write(&image, PNG_BYTES).unwrap();
        let (_dir, state, project) = world_with_image(&image).await;

        assert_eq!(image_at(&state, &project, 1, 0).await.status(), StatusCode::NOT_FOUND, "Claude's message");
        assert_eq!(image_at(&state, &project, 0, 1).await.status(), StatusCode::NOT_FOUND, "no second image");
        assert_eq!(image_at(&state, &project, 7, 0).await.status(), StatusCode::NOT_FOUND, "no such message");
    }

    #[tokio::test]
    async fn an_image_that_is_gone_or_is_not_a_picture_is_not_sent() {
        let scratch = tempfile::tempdir().unwrap();
        let missing = scratch.path().join("gone.png");
        let (_dir, state, project) = world_with_image(&missing).await;
        assert_eq!(image_at(&state, &project, 0, 0).await.status(), StatusCode::NOT_FOUND);

        let secret = scratch.path().join("notes.png");
        std::fs::write(&secret, b"just text, not a picture").unwrap();
        let (_dir2, state2, project2) = world_with_image(&secret).await;
        assert_eq!(image_at(&state2, &project2, 0, 0).await.status(), StatusCode::NOT_FOUND, "a text file named .png");
    }

    #[tokio::test]
    async fn the_messages_list_tells_which_ones_have_images_for_the_person_only() {
        let scratch = tempfile::tempdir().unwrap();
        let image = scratch.path().join("shot.png");
        std::fs::write(&image, PNG_BYTES).unwrap();
        let (_dir, state, project) = world_with_image(&image).await;
        let out: Vec<MessageOut> = state.transcripts.page(&state.user_id, &project, ID_A, 0, 10).await.unwrap().into_iter().map(MessageOut::from).collect();
        assert_eq!(out[0].images.len(), 1);
        assert_eq!(out[0].images[0].name, "shot.png");
        assert!(out[1].images.is_empty(), "Claude's message");
    }

    #[test]
    fn a_snippet_shows_the_words_around_the_match_whatever_the_accents_or_case() {
        let text = format!("{} Una línea fina como SEPARADOR de bloques {}", "antes ".repeat(40), "después ".repeat(40));
        let found = snippet(&text, "separador");
        assert!(found.contains("SEPARADOR"), "{found}");
        assert!(found.starts_with('…') && found.ends_with('…'));
        assert!(found.chars().count() <= 2 * SNIPPET_RADIUS + 12);
        assert!(snippet(&text, "linea").contains("línea"));
        assert_eq!(snippet("short text", "nothing"), "short text");
        assert_eq!(snippet("", "x"), "");
    }
}
