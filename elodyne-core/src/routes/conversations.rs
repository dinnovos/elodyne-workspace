// Conversations — the Claude Code sessions of a project, read from the user's own Claude folder.
//
//   GET /api/v1/projects/{id}/conversations
//       → { items: [{ id, title, first_prompt, last_prompt, started_at, last_activity,
//                     git_branch, size_bytes }] }   newest first, at most MAX_CONVERSATIONS
//
// Claude Code keeps one `<session id>.jsonl` per conversation in
// `~/.claude/projects/<the project's folder with every symbol turned into "-">/`. Nothing is
// written there, and nothing is copied into the database: only the start and the end of each file
// are read (they can be tens of megabytes), and what was read is kept in memory until the file
// changes. The format is Claude Code's own and not a public interface, so every field is optional
// and a line that does not parse is skipped: at worst a conversation is listed with less detail.
//
// A conversation belongs to the project when its folder says so (`cwd` of its first record), not
// only because of the name of the folder it sits in. It is listed only if the person typed
// something in it, since an empty one cannot be resumed.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::SystemTime;

use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::Value;

use elodyne_memory::{Confirmation, Entity, EntityPatch, MemoryError, NewConversation, NewRelation};

use crate::routes::canvas::broadcast_data_changed;
use crate::routes::claude_integration::home_dir;
use crate::routes::terminal::primary_folder;
use crate::state::AppState;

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

/// Kinds that come out of a conversation (people, components and sources do not).
pub(crate) const FROM_A_CONVERSATION: &[&str] = &["decision", "requirement", "task", "error", "idea", "question", "lesson"];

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
    if !FROM_A_CONVERSATION.contains(&entity.kind.as_str()) {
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

fn same_folder(a: &str, b: &str) -> bool {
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
fn human_text(record: &Value) -> Option<String> {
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

fn text_field(record: &Value, key: &str) -> Option<String> {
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
    let dir = conversations_dir(&home, &project_path);
    match tokio::task::spawn_blocking(move || list_in(&dir, &project_path)).await {
        Ok(mut items) => {
            // The list is the files' truth; the memory only adds to it, so a failure here costs
            // the links, never the list.
            if let Err(e) = attach_entities(&state, &project.id, &mut items).await {
                tracing::warn!(error = %e, "could not tie the conversations to the memory");
            }
            Json(serde_json::json!({ "items": items })).into_response()
        }
        Err(e) => {
            tracing::error!(error = %e, "listing conversations failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        }
    }
}

// ---------------------------------------------------------------------------
// The messages of one conversation (what the terminal's "Conversación" tab shows)
// ---------------------------------------------------------------------------

/// How much of the end of a conversation file is read for its messages.
const MESSAGES_TAIL_BYTES: u64 = 4 * 1024 * 1024;
/// The newest messages sent; older ones are left in the file.
const MAX_MESSAGES: usize = 300;
/// A longer message is cut here (and says so): one message is never allowed to be the whole answer.
const MAX_MESSAGE_CHARS: usize = 20_000;
/// Conversations whose messages are remembered while their file does not change.
const MAX_CACHED_TRANSCRIPTS: usize = 8;

/// One message of the conversation: what the person typed, or what Claude answered in words
/// (never its thinking or its tool calls).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Message {
    /// The record's id in the file; it stays the same while the conversation grows.
    pub id:   String,
    /// `user` or `assistant`.
    pub role: &'static str,
    pub text: String,
    pub at:   Option<String>,
    /// The text was longer than `MAX_MESSAGE_CHARS` and was cut.
    pub cut:  bool,
}

#[derive(Debug, Clone, PartialEq)]
struct Transcript {
    messages: Vec<Message>,
    /// There are older messages in the file than the ones shown.
    older:    bool,
}

struct TranscriptEntry {
    modified:   SystemTime,
    len:        u64,
    transcript: Arc<Transcript>,
}

static TRANSCRIPTS: LazyLock<Mutex<HashMap<PathBuf, TranscriptEntry>>> = LazyLock::new(Default::default);

/// What Claude said in words in this record (its thinking and tool calls are left out).
fn assistant_text(record: &Value) -> Option<String> {
    if record.get("type")?.as_str()? != "assistant" || record.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    match record.get("message")?.get("content")? {
        Value::String(s) => Some(s.clone()),
        Value::Array(blocks) => {
            let texts: Vec<&str> = blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect();
            (!texts.is_empty()).then(|| texts.join("\n\n"))
        }
        _ => None,
    }
}

fn message_of(record: &Value) -> Option<Message> {
    let id = text_field(record, "uuid")?;
    let (role, text) = match assistant_text(record) {
        Some(text) => ("assistant", text),
        None => ("user", human_text(record)?),
    };
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let cut = text.chars().count() > MAX_MESSAGE_CHARS;
    let text = if cut { text.chars().take(MAX_MESSAGE_CHARS).collect() } else { text.to_string() };
    Some(Message { id, role, text, at: text_field(record, "timestamp"), cut })
}

/// The newest messages of the conversation in `path`, or `None` when the file is not a plain file
/// or its recorded folder is not the project's (the folder name alone could be shared by two).
fn transcript_in(path: &Path, project_path: &str) -> std::io::Result<Option<Arc<Transcript>>> {
    let meta = std::fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Ok(None);
    }
    let (modified, len) = (meta.modified()?, meta.len());
    if let Ok(cache) = TRANSCRIPTS.lock() {
        if let Some(entry) = cache.get(path).filter(|e| e.modified == modified && e.len == len) {
            return Ok(Some(Arc::clone(&entry.transcript)));
        }
    }

    let mut file = File::open(path)?;
    let start = len.saturating_sub(MESSAGES_TAIL_BYTES);
    let (bytes, _) = read_window(&mut file, start, MESSAGES_TAIL_BYTES, len)?;
    let records = records(&bytes, start > 0, false);
    let in_project = records.iter().find_map(|r| text_field(r, "cwd")).is_some_and(|cwd| same_folder(&cwd, project_path));
    if !in_project {
        return Ok(None);
    }
    let mut messages: Vec<Message> = records.iter().filter_map(message_of).collect();
    let older = start > 0 || messages.len() > MAX_MESSAGES;
    if messages.len() > MAX_MESSAGES {
        messages.drain(..messages.len() - MAX_MESSAGES);
    }
    let transcript = Arc::new(Transcript { messages, older });

    if let Ok(mut cache) = TRANSCRIPTS.lock() {
        if cache.len() >= MAX_CACHED_TRANSCRIPTS && !cache.contains_key(path) {
            cache.clear();
        }
        cache.insert(path.to_path_buf(), TranscriptEntry { modified, len, transcript: Arc::clone(&transcript) });
    }
    Ok(Some(transcript))
}

/// GET /api/v1/projects/{project_id}/conversations/{session_id}/messages
pub async fn messages(State(state): State<AppState>, AxumPath((project_id, session_id)): AxumPath<(String, String)>) -> Response {
    if !is_uuid(&session_id) {
        return json_error(StatusCode::BAD_REQUEST, "a conversation id is a UUID");
    }
    let project = match state.projects.get(&project_id).await {
        Ok(Some(project)) => project,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, &format!("project '{project_id}' not found")),
        Err(e) => {
            tracing::error!(error = %e, "could not read the project for a conversation's messages");
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
        }
    };
    let (Some(folder), Some(home)) = (primary_folder(&project), home_dir()) else {
        return json_error(StatusCode::NOT_FOUND, "conversation not found");
    };
    let project_path = folder.to_string_lossy().into_owned();
    let path = conversations_dir(&home, &project_path).join(format!("{session_id}.jsonl"));
    match tokio::task::spawn_blocking(move || transcript_in(&path, &project_path)).await {
        Ok(Ok(Some(transcript))) => Json(serde_json::json!({ "items": transcript.messages, "older": transcript.older })).into_response(),
        Ok(Ok(None)) => json_error(StatusCode::NOT_FOUND, "conversation not found"),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => json_error(StatusCode::NOT_FOUND, "conversation not found"),
        Ok(Err(e)) => {
            tracing::error!(error = %e, "could not read a conversation's messages");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        }
        Err(e) => {
            tracing::error!(error = %e, "reading a conversation's messages failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        }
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

    // ── Messages ─────────────────────────────────────────────────────────────

    fn said(id: &str, blocks: serde_json::Value, time: &str) -> String {
        serde_json::json!({ "type": "assistant", "uuid": id, "cwd": PROJECT, "timestamp": time,
            "message": { "role": "assistant", "content": blocks } }).to_string()
    }
    fn typed(id: &str, text: &str, time: &str) -> String {
        serde_json::json!({ "type": "user", "uuid": id, "cwd": PROJECT, "timestamp": time, "origin": { "kind": "human" },
            "message": { "role": "user", "content": text } }).to_string()
    }
    fn texts(transcript: &Transcript) -> Vec<(&'static str, String)> {
        transcript.messages.iter().map(|m| (m.role, m.text.clone())).collect()
    }

    #[test]
    fn the_messages_are_what_was_said_in_words_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "a.jsonl", &[
            typed("u1", "¿qué decisiones quedan pendientes?", "2026-12-06T10:00:00.000Z"),
            said("a1", serde_json::json!([
                { "type": "thinking", "thinking": "private reasoning" },
                { "type": "text", "text": "Estas son las abiertas:" },
                { "type": "tool_use", "id": "t", "name": "Read", "input": {} },
                { "type": "text", "text": "1. Backlog viejo" },
            ]), "2026-12-06T10:00:05.000Z"),
            // The answer to a tool, a side conversation and a message nobody typed are not part of it.
            serde_json::json!({ "type": "user", "uuid": "r1", "cwd": PROJECT, "message": { "content": [{ "type": "tool_result", "content": "file text" }] } }).to_string(),
            serde_json::json!({ "type": "assistant", "uuid": "s1", "cwd": PROJECT, "isSidechain": true, "message": { "content": [{ "type": "text", "text": "from a subagent" }] } }).to_string(),
            serde_json::json!({ "type": "user", "uuid": "m1", "cwd": PROJECT, "isMeta": true, "message": { "content": "meta" } }).to_string(),
            serde_json::json!({ "type": "user", "uuid": "c1", "cwd": PROJECT, "isCompactSummary": true, "isVisibleInTranscriptOnly": true, "message": { "content": "This session is being continued from a previous conversation" } }).to_string(),
            said("a2", serde_json::json!([{ "type": "tool_use", "id": "t2", "name": "Bash", "input": {} }]), "2026-12-06T10:00:06.000Z"),
            said("a3", serde_json::json!("A plain string answer"), "2026-12-06T10:00:07.000Z"),
        ]);
        let transcript = transcript_in(&path, PROJECT).unwrap().unwrap();
        assert_eq!(texts(&transcript), [
            ("user", "¿qué decisiones quedan pendientes?".to_string()),
            ("assistant", "Estas son las abiertas:\n\n1. Backlog viejo".to_string()),
            ("assistant", "A plain string answer".to_string()),
        ]);
        assert_eq!(transcript.messages[0].id, "u1");
        assert_eq!(transcript.messages[1].at.as_deref(), Some("2026-12-06T10:00:05.000Z"));
        assert!(!transcript.older);
    }

    #[test]
    fn a_huge_message_is_cut_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let long = "x".repeat(MAX_MESSAGE_CHARS + 500);
        let path = write(dir.path(), "a.jsonl", &[said("a1", serde_json::json!([{ "type": "text", "text": long }]), "2026-12-06T10:00:00Z")]);
        let transcript = transcript_in(&path, PROJECT).unwrap().unwrap();
        assert_eq!(transcript.messages[0].text.chars().count(), MAX_MESSAGE_CHARS);
        assert!(transcript.messages[0].cut);
    }

    #[test]
    fn only_the_newest_messages_are_sent() {
        let dir = tempfile::tempdir().unwrap();
        let lines: Vec<String> = (0..MAX_MESSAGES + 5).map(|i| typed(&format!("u{i}"), &format!("message {i}"), "2026-12-06T10:00:00Z")).collect();
        let path = write(dir.path(), "a.jsonl", &lines);
        let transcript = transcript_in(&path, PROJECT).unwrap().unwrap();
        assert_eq!(transcript.messages.len(), MAX_MESSAGES);
        assert_eq!(transcript.messages[0].text, "message 5");
        assert!(transcript.older);
    }

    #[test]
    fn a_huge_file_is_read_only_at_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let filler = serde_json::json!({ "type": "user", "uuid": "f", "cwd": PROJECT,
            "message": { "content": [{ "type": "tool_result", "content": "y".repeat(64 * 1024) }] } }).to_string();
        let mut lines = vec![typed("first", "the very first message", "2026-12-06T09:00:00Z")];
        lines.extend(std::iter::repeat(filler).take((MESSAGES_TAIL_BYTES / (64 * 1024)) as usize + 4));
        lines.push(typed("last", "the last message", "2026-12-06T11:00:00Z"));
        let path = write(dir.path(), "a.jsonl", &lines);
        let transcript = transcript_in(&path, PROJECT).unwrap().unwrap();
        assert_eq!(texts(&transcript), [("user", "the last message".to_string())]);
        assert!(transcript.older, "the beginning was left in the file");
    }

    #[test]
    fn another_folders_conversation_or_anything_but_a_plain_file_is_not_shown() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "a.jsonl", &[typed("u1", "hello", "2026-12-06T10:00:00Z")]);
        assert!(transcript_in(&path, "d:\\work\\somewhere-else").unwrap().is_none(), "same folder name, other folder");
        assert!(transcript_in(dir.path(), PROJECT).is_err() || transcript_in(dir.path(), PROJECT).unwrap().is_none());
        assert!(transcript_in(&dir.path().join("missing.jsonl"), PROJECT).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_another_file_is_not_followed_for_messages() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = write(outside.path(), "secret.jsonl", &[typed("u1", "outside", "2026-12-06T10:00:00Z")]);
        let link = dir.path().join("a.jsonl");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(transcript_in(&link, PROJECT).unwrap().is_none());
    }

    #[test]
    fn the_messages_are_read_again_only_when_the_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "a.jsonl", &[typed("u1", "first", "2026-12-06T10:00:00Z")]);
        let one = transcript_in(&path, PROJECT).unwrap().unwrap();
        let again = transcript_in(&path, PROJECT).unwrap().unwrap();
        assert!(Arc::ptr_eq(&one, &again), "an unchanged file is not parsed again");

        write(dir.path(), "a.jsonl", &[typed("u1", "first", "2026-12-06T10:00:00Z"), typed("u2", "second", "2026-12-06T10:01:00Z")]);
        let grown = transcript_in(&path, PROJECT).unwrap().unwrap();
        assert_eq!(grown.messages.len(), 2);
    }

    #[tokio::test]
    async fn the_messages_route_refuses_an_id_that_is_not_a_conversation() {
        let (_dir, state, project) = world().await;
        let response = messages(State(state.clone()), AxumPath((project.clone(), "../../etc/passwd".to_string()))).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let response = messages(State(state.clone()), AxumPath(("nope".to_string(), ID_A.to_string()))).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let response = messages(State(state), AxumPath((project, ID_A.to_string()))).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "a project without a folder has no conversations");
    }
}
