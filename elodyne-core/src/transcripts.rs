// Elodyne's own copy of a Claude Code conversation: reads the conversation's file from where the
// last copy stopped and keeps the text in the memory (`TranscriptStore`).
//
// What is kept: what the person typed, what Claude answered in words, a mark where Claude
// compacted, and one line per action Claude took (its name and the file, never the content or
// the command). Tool output, thinking and side conversations are left out. The file is never
// written and never read whole: it is read in batches, and the next run starts where this one
// ended, so a 900 MB conversation costs a long first read and a few milliseconds afterwards.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use elodyne_memory::{
    MemoryError, NewTranscriptMessage, TranscriptStore, KIND_ACTION, KIND_COMPACT, KIND_MESSAGE,
    MAX_TRANSCRIPT_TEXT_CHARS,
};
use serde_json::Value;

use crate::routes::conversations::{human_text, same_folder, text_field};

/// Bytes of the file read before what was found is stored and the next batch starts.
const READ_BATCH_BYTES: u64 = 8 * 1024 * 1024;
/// A line of the file longer than this (a tool answer with a whole file in it) is skipped unread.
const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;
const READ_BUFFER_BYTES: usize = 1024 * 1024;
/// The most characters of an action's file name that are kept.
const MAX_ACTION_DETAIL_CHARS: usize = 300;
/// Actions in a row are one entry; it is split after this many.
const MAX_ACTIONS_PER_ENTRY: usize = 100;
/// The fields of a tool call that name the file it touched. Never `command`, `content` or the like.
const FILE_FIELDS: [&str; 3] = ["file_path", "notebook_path", "path"];

/// How far a copy in progress has got.
#[derive(Debug, Default)]
pub struct Progress {
    pub done:  AtomicU64,
    pub total: AtomicU64,
}

#[derive(Debug)]
pub enum CopyError {
    Memory(MemoryError),
    Io(std::io::Error),
    Busy,
}

impl std::fmt::Display for CopyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Memory(e) => write!(f, "{e}"),
            Self::Io(e) => write!(f, "{e}"),
            Self::Busy => write!(f, "already being copied"),
        }
    }
}

impl From<MemoryError> for CopyError {
    fn from(e: MemoryError) -> Self {
        Self::Memory(e)
    }
}

impl From<std::io::Error> for CopyError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

/// What a run found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing was read: the copy was already up to date.
    UpToDate,
    /// New text was read and kept.
    Copied,
    /// Not a conversation of this project (or not a plain file): nothing was kept.
    NotAvailable,
}

/// The copies in progress, so a conversation is never copied by two runs at once.
#[derive(Debug, Default)]
pub struct Copies {
    running: Mutex<HashMap<String, Arc<Progress>>>,
}

fn key(project_id: &str, session: &str) -> String {
    format!("{project_id}/{session}")
}

impl Copies {
    pub fn progress(&self, project_id: &str, session: &str) -> Option<Arc<Progress>> {
        self.running.lock().ok()?.get(&key(project_id, session)).cloned()
    }

    /// Claims the right to copy all of a project's conversations; false when another sweep has it.
    pub fn begin_sweep(&self, project_id: &str) -> bool {
        let Ok(mut running) = self.running.lock() else { return false };
        running.insert(key(project_id, "*"), Arc::new(Progress::default())).is_none()
    }

    pub fn end_sweep(&self, project_id: &str) {
        if let Ok(mut running) = self.running.lock() {
            running.remove(&key(project_id, "*"));
        }
    }

    /// Copies the conversation unless another run is already doing it (`Busy`).
    pub async fn run(
        &self,
        store: &TranscriptStore,
        user_id: &str,
        project_id: &str,
        project_path: &str,
        session: &str,
        path: &Path,
    ) -> Result<Outcome, CopyError> {
        let progress = Arc::new(Progress::default());
        {
            let mut running = self.running.lock().map_err(|_| CopyError::Busy)?;
            if running.contains_key(&key(project_id, session)) {
                return Err(CopyError::Busy);
            }
            running.insert(key(project_id, session), Arc::clone(&progress));
        }
        let result = copy_session(store, user_id, project_id, project_path, session, path, &progress).await;
        if let Ok(mut running) = self.running.lock() {
            running.remove(&key(project_id, session));
        }
        result
    }
}

/// Reads what the file has that the copy does not, and keeps it.
pub async fn copy_session(
    store: &TranscriptStore,
    user_id: &str,
    project_id: &str,
    project_path: &str,
    session: &str,
    path: &Path,
    progress: &Progress,
) -> Result<Outcome, CopyError> {
    let meta = tokio::fs::symlink_metadata(path).await?;
    if !meta.is_file() {
        return Ok(Outcome::NotAvailable);
    }
    let size = meta.len();
    progress.total.store(size, Ordering::Relaxed);
    let state = store.state(user_id, project_id, session).await?;
    let mut offset = state.map_or(0, |s| s.offset);
    progress.done.store(offset, Ordering::Relaxed);
    if state.is_some_and(|s| s.offset == size && s.file_size == size) {
        return Ok(Outcome::UpToDate);
    }
    if offset > size {
        // The file got shorter (rewritten or cut): what was copied stays, and reading goes on from the new end.
        tracing::warn!(session, offset, size, "a conversation file is shorter than what was already copied");
        store.mark_read(user_id, project_id, session, size, size).await?;
        return Ok(Outcome::UpToDate);
    }

    let mut kept_any = false;
    loop {
        let verify = (offset == 0).then(|| project_path.to_string());
        let from = offset;
        let owned = path.to_path_buf();
        let batch = tokio::task::spawn_blocking(move || read_batch(&owned, from, verify.as_deref()))
            .await
            .map_err(|e| std::io::Error::other(e.to_string()))??;
        let Some(batch) = batch else { return Ok(Outcome::NotAvailable) };
        store.append(user_id, project_id, session, &batch.messages, batch.end_offset, size.max(batch.end_offset)).await?;
        kept_any |= !batch.messages.is_empty();
        offset = batch.end_offset;
        progress.done.store(offset, Ordering::Relaxed);
        if batch.reached_end {
            break;
        }
    }
    Ok(if kept_any || state.is_none_or(|s| s.offset != offset) { Outcome::Copied } else { Outcome::UpToDate })
}

#[derive(Debug)]
struct Batch {
    messages:    Vec<NewTranscriptMessage>,
    end_offset:  u64,
    reached_end: bool,
}

/// What `read_line` found.
enum Line {
    /// A whole line, newline included.
    Whole,
    /// The end of the file after a line that was not finished.
    Unfinished,
    /// A line longer than `MAX_LINE_BYTES`, skipped; this many bytes were passed over.
    TooLong(u64),
    End,
}

fn read_line(reader: &mut BufReader<File>, buf: &mut Vec<u8>) -> std::io::Result<Line> {
    buf.clear();
    let n = reader.by_ref().take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', buf)?;
    if n == 0 {
        return Ok(Line::End);
    }
    if buf.last() == Some(&b'\n') {
        return Ok(Line::Whole);
    }
    if n <= MAX_LINE_BYTES {
        return Ok(Line::Unfinished);
    }
    buf.clear();
    let mut passed = n as u64;
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            break;
        }
        match chunk.iter().position(|b| *b == b'\n') {
            Some(i) => { passed += i as u64 + 1; reader.consume(i + 1); break; }
            None => { let len = chunk.len(); passed += len as u64; reader.consume(len); }
        }
    }
    Ok(Line::TooLong(passed))
}

/// Reads about `READ_BATCH_BYTES` of whole lines from `from`. `verify_folder` (at the start of a
/// file) refuses a conversation whose recorded folder is not the project's: the folder's name
/// alone could be shared by two.
fn read_batch(path: &Path, from: u64, verify_folder: Option<&str>) -> std::io::Result<Option<Batch>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(from))?;
    let mut reader = BufReader::with_capacity(READ_BUFFER_BYTES, file);
    let mut buf = Vec::new();
    let mut consumed = 0_u64;
    let mut reached_end = false;
    let mut verified = verify_folder.is_none();
    let mut messages: Vec<NewTranscriptMessage> = Vec::new();

    while consumed < READ_BATCH_BYTES {
        match read_line(&mut reader, &mut buf)? {
            Line::End => { reached_end = true; break; }
            Line::TooLong(passed) => { consumed += passed; }
            line => {
                let record = serde_json::from_slice::<Value>(buf.trim_ascii()).ok();
                if matches!(line, Line::Unfinished) {
                    // The last line, still being written: it counts only if it is already whole.
                    if record.is_some() { consumed += buf.len() as u64; }
                    reached_end = true;
                    if let Some(record) = &record { check_folder(record, verify_folder, &mut verified)?; messages.extend(rows_of(record)); }
                    if !verified { return Ok(None); }
                    break;
                }
                consumed += buf.len() as u64;
                if let Some(record) = record {
                    if !verified {
                        match check_folder(&record, verify_folder, &mut verified) {
                            Ok(()) => {}
                            Err(_) => return Ok(None),
                        }
                    }
                    messages.extend(rows_of(&record));
                }
            }
        }
    }
    if !verified && verify_folder.is_some() && !(reached_end && messages.is_empty() && consumed == 0) {
        // No record said where it was recorded: not something to keep.
        return Ok(None);
    }
    Ok(Some(Batch { messages: merge_actions(messages), end_offset: from + consumed, reached_end }))
}

/// Marks the conversation verified at its first record that names a folder; errors when that
/// folder is not the project's.
fn check_folder(record: &Value, folder: Option<&str>, verified: &mut bool) -> std::io::Result<()> {
    let (Some(folder), false) = (folder, *verified) else { return Ok(()) };
    if let Some(cwd) = text_field(record, "cwd") {
        if same_folder(&cwd, folder) {
            *verified = true;
        } else {
            return Err(std::io::Error::other("another project's conversation"));
        }
    }
    Ok(())
}

fn fit(text: &str) -> (String, bool) {
    let text = text.trim();
    let cut = text.chars().count() > MAX_TRANSCRIPT_TEXT_CHARS;
    (if cut { text.chars().take(MAX_TRANSCRIPT_TEXT_CHARS).collect() } else { text.to_string() }, cut)
}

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

/// The summary Claude Code writes where it compacts a conversation.
fn compact_text(record: &Value) -> Option<String> {
    if record.get("type")?.as_str()? != "user" || record.get("isCompactSummary").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    match record.get("message")?.get("content")? {
        Value::String(s) => Some(s.clone()),
        Value::Array(blocks) => {
            let texts: Vec<&str> = blocks.iter().filter_map(|b| b.get("text").and_then(Value::as_str)).collect();
            (!texts.is_empty()).then(|| texts.join("\n\n"))
        }
        _ => None,
    }
}

/// One line per tool call of this record: its name and the file it touched, nothing else.
fn actions_of(record: &Value) -> Vec<String> {
    if record.get("type").and_then(Value::as_str) != Some("assistant") || record.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return Vec::new();
    }
    let Some(blocks) = record.get("message").and_then(|m| m.get("content")).and_then(Value::as_array) else { return Vec::new() };
    blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_use"))
        .filter_map(|b| {
            let name = b.get("name").and_then(Value::as_str)?;
            let file = b.get("input").and_then(|i| FILE_FIELDS.iter().find_map(|f| i.get(*f).and_then(Value::as_str)));
            Some(match file {
                Some(file) => format!("{name} · {}", file.chars().take(MAX_ACTION_DETAIL_CHARS).collect::<String>()),
                None => name.to_string(),
            })
        })
        .collect()
}

/// What of one record of the file is kept (nothing for most of them).
pub(crate) fn rows_of(record: &Value) -> Vec<NewTranscriptMessage> {
    let Some(uid) = text_field(record, "uuid") else { return Vec::new() };
    let at = text_field(record, "timestamp");
    let row = |role: &str, kind: &str, text: &str, uid: String| {
        let (text, cut) = fit(text);
        (!text.is_empty()).then(|| NewTranscriptMessage { uid, role: role.into(), kind: kind.into(), text, at: at.clone(), cut })
    };

    if let Some(summary) = compact_text(record) {
        return row("user", KIND_COMPACT, &summary, uid).into_iter().collect();
    }
    if let Some(text) = assistant_text(record) {
        let mut rows: Vec<_> = row("assistant", KIND_MESSAGE, &text, uid.clone()).into_iter().collect();
        for (n, action) in actions_of(record).iter().enumerate() {
            rows.extend(row("assistant", KIND_ACTION, action, format!("{uid}:{n}")));
        }
        return rows;
    }
    let actions = actions_of(record);
    if !actions.is_empty() {
        return actions.iter().enumerate().filter_map(|(n, a)| row("assistant", KIND_ACTION, a, format!("{uid}:{n}"))).collect();
    }
    human_text(record).and_then(|text| row("user", KIND_MESSAGE, &text, uid)).into_iter().collect()
}

/// Actions that follow one another are one entry with a line each, so a page is made of what was
/// said, not of every file Claude opened.
fn merge_actions(rows: Vec<NewTranscriptMessage>) -> Vec<NewTranscriptMessage> {
    let mut merged: Vec<NewTranscriptMessage> = Vec::with_capacity(rows.len());
    let mut lines_in_last = 0;
    for row in rows {
        if row.kind == KIND_ACTION {
            if let Some(last) = merged.last_mut().filter(|l| l.kind == KIND_ACTION && lines_in_last < MAX_ACTIONS_PER_ENTRY) {
                last.text.push('\n');
                last.text.push_str(&row.text);
                lines_in_last += 1;
                continue;
            }
            lines_in_last = 1;
        }
        merged.push(row);
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const PROJECT: &str = "d:\\work\\albi";
    const SESSION: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";
    const UID: &str = "u";
    const PID: &str = "p1";

    fn user(id: &str, text: &str) -> String {
        serde_json::json!({ "type": "user", "uuid": id, "cwd": PROJECT, "timestamp": "2026-12-06T10:00:00.000Z",
            "origin": { "kind": "human" }, "message": { "role": "user", "content": text } }).to_string()
    }
    fn said(id: &str, blocks: Value) -> String {
        serde_json::json!({ "type": "assistant", "uuid": id, "cwd": PROJECT, "timestamp": "2026-12-06T10:00:05.000Z", "message": { "content": blocks } }).to_string()
    }
    fn tool(id: &str, name: &str, input: Value) -> String {
        said(id, serde_json::json!([{ "type": "tool_use", "id": id, "name": name, "input": input }]))
    }
    fn write(dir: &Path, lines: &[String]) -> std::path::PathBuf {
        let path = dir.join(format!("{SESSION}.jsonl"));
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();
        path
    }
    async fn world() -> (tempfile::TempDir, TranscriptStore) {
        let dir = tempfile::TempDir::new().unwrap();
        let db = elodyne_memory::open_surreal_connection(&dir.path().join("db")).await.unwrap();
        (dir, TranscriptStore::new(db))
    }
    async fn copy(store: &TranscriptStore, path: &Path) -> Outcome {
        copy_session(store, UID, PID, PROJECT, SESSION, path, &Progress::default()).await.unwrap()
    }
    async fn all(store: &TranscriptStore) -> Vec<(String, String, String)> {
        store.page(UID, PID, SESSION, 0, 100).await.unwrap().into_iter().map(|m| (m.role, m.kind, m.text)).collect()
    }

    #[tokio::test]
    async fn keeps_words_marks_and_one_line_per_action_but_never_tool_output_or_commands() {
        let (dir, store) = world().await;
        let path = write(dir.path(), &[
            user("u1", "¿qué falta?"),
            said("a1", serde_json::json!([{ "type": "thinking", "thinking": "private" }, { "type": "text", "text": "Esto:" }])),
            tool("t1", "Read", serde_json::json!({ "file_path": "src/Page.razor" })),
            tool("t2", "Bash", serde_json::json!({ "command": "echo $SECRET_TOKEN" })),
            tool("t3", "Edit", serde_json::json!({ "file_path": "src/Page.razor", "new_string": "secret body" })),
            serde_json::json!({ "type": "user", "uuid": "r1", "cwd": PROJECT, "message": { "content": [{ "type": "tool_result", "content": "FILE CONTENTS" }] } }).to_string(),
            serde_json::json!({ "type": "user", "uuid": "c1", "cwd": PROJECT, "isCompactSummary": true, "message": { "content": "This session is being continued…" } }).to_string(),
            serde_json::json!({ "type": "assistant", "uuid": "s1", "cwd": PROJECT, "isSidechain": true, "message": { "content": [{ "type": "text", "text": "subagent" }] } }).to_string(),
            "this is not json".to_string(),
            user("u2", "gracias"),
        ]);
        assert_eq!(copy(&store, &path).await, Outcome::Copied);
        assert_eq!(all(&store).await, [
            ("user".into(), "message".into(), "¿qué falta?".into()),
            ("assistant".into(), "message".into(), "Esto:".into()),
            ("assistant".into(), "action".into(), "Read · src/Page.razor\nBash\nEdit · src/Page.razor".into()),
            ("user".into(), "compact".into(), "This session is being continued…".into()),
            ("user".into(), "message".into(), "gracias".into()),
        ]);
        let text = format!("{:?}", all(&store).await);
        for forbidden in ["SECRET_TOKEN", "secret body", "FILE CONTENTS", "private", "subagent"] {
            assert!(!text.contains(forbidden), "{forbidden} was kept");
        }
    }

    #[tokio::test]
    async fn a_second_run_reads_only_what_was_added_and_a_finished_copy_reads_nothing() {
        let (dir, store) = world().await;
        let path = write(dir.path(), &[user("u1", "uno"), user("u2", "dos")]);
        assert_eq!(copy(&store, &path).await, Outcome::Copied);
        assert_eq!(copy(&store, &path).await, Outcome::UpToDate);

        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{}", user("u3", "tres")).unwrap();
        assert_eq!(copy(&store, &path).await, Outcome::Copied);
        let texts: Vec<_> = all(&store).await.into_iter().map(|m| m.2).collect();
        assert_eq!(texts, ["uno", "dos", "tres"]);
    }

    #[tokio::test]
    async fn a_line_still_being_written_waits_until_it_is_whole() {
        let (dir, store) = world().await;
        let path = write(dir.path(), &[user("u1", "uno")]);
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(file, "{{\"type\":\"user\",\"uuid\":\"u2\",\"cwd\":\"d:").unwrap();
        copy(&store, &path).await;
        assert_eq!(all(&store).await.len(), 1);
        // The rest arrives.
        let rest = user("u2", "dos");
        let whole_line = format!("{rest}\n");
        std::fs::write(&path, format!("{}\n{whole_line}", user("u1", "uno"))).unwrap();
        copy(&store, &path).await;
        assert_eq!(all(&store).await.len(), 2);
    }

    #[tokio::test]
    async fn what_was_copied_stays_when_the_file_shrinks_or_is_gone() {
        let (dir, store) = world().await;
        let path = write(dir.path(), &[user("u1", "uno"), user("u2", "dos")]);
        copy(&store, &path).await;
        std::fs::write(&path, user("u9", "x") + "\n").unwrap();
        copy(&store, &path).await;
        assert_eq!(all(&store).await.len(), 2);
        std::fs::remove_file(&path).unwrap();
        assert!(copy_session(&store, UID, PID, PROJECT, SESSION, &path, &Progress::default()).await.is_err());
        assert_eq!(all(&store).await.len(), 2);
    }

    #[tokio::test]
    async fn another_projects_conversation_is_not_kept() {
        let (dir, store) = world().await;
        let foreign = serde_json::json!({ "type": "user", "uuid": "u1", "cwd": "d:\\other\\place", "origin": { "kind": "human" }, "message": { "content": "hola" } }).to_string();
        let path = write(dir.path(), &[foreign]);
        assert_eq!(copy(&store, &path).await, Outcome::NotAvailable);
        assert!(store.state(UID, PID, SESSION).await.unwrap().is_none());
        let nowhere = serde_json::json!({ "type": "user", "uuid": "u1", "origin": { "kind": "human" }, "message": { "content": "hola" } }).to_string();
        assert_eq!(copy(&store, &write(dir.path(), &[nowhere])).await, Outcome::NotAvailable);
    }

    #[tokio::test]
    async fn a_batch_boundary_does_not_lose_or_repeat_a_line() {
        let (dir, store) = world().await;
        // Enough text that one batch is not the whole file.
        let filler = "x".repeat(900_000);
        let lines: Vec<String> = (0..20).map(|i| user(&format!("u{i}"), &format!("{i} {filler}"))).collect();
        let path = write(dir.path(), &lines);
        copy(&store, &path).await;
        let kept = store.page(UID, PID, SESSION, 0, 100).await.unwrap();
        assert_eq!(kept.len(), 20);
        for (i, m) in kept.iter().enumerate() {
            assert!(m.text.starts_with(&format!("{i} x")), "message {i} out of place");
        }
        let state = store.state(UID, PID, SESSION).await.unwrap().unwrap();
        assert_eq!(state.offset, std::fs::metadata(&path).unwrap().len());
    }

    #[tokio::test]
    async fn two_runs_on_one_conversation_do_not_overlap() {
        let (dir, store) = world().await;
        let path = write(dir.path(), &[user("u1", "uno")]);
        let copies = Copies::default();
        copies.running.lock().unwrap().insert(key(PID, SESSION), Arc::new(Progress::default()));
        let busy = copies.run(&store, UID, PID, PROJECT, SESSION, &path).await;
        assert!(matches!(busy, Err(CopyError::Busy)));
        copies.running.lock().unwrap().clear();
        assert_eq!(copies.run(&store, UID, PID, PROJECT, SESSION, &path).await.unwrap(), Outcome::Copied);
        assert!(copies.progress(PID, SESSION).is_none(), "the run is forgotten when it ends");
    }

    #[test]
    fn only_one_sweep_of_a_project_runs_at_a_time() {
        let copies = Copies::default();
        assert!(copies.begin_sweep(PID));
        assert!(!copies.begin_sweep(PID), "a second sweep of the same project waits");
        assert!(copies.begin_sweep("p2"), "another project is not held up");
        copies.end_sweep(PID);
        assert!(copies.begin_sweep(PID));
    }

    /// Timing on a real, big conversation: `ELODYNE_TEST_CONVERSATION=<file> ELODYNE_TEST_PROJECT=<folder>
    /// cargo test -p elodyne-core real_conversation -- --ignored --nocapture`. Only reads the file.
    #[tokio::test]
    #[ignore = "needs a real conversation file"]
    async fn real_conversation_is_copied_in_reasonable_time() {
        let (Ok(file), Ok(project)) = (std::env::var("ELODYNE_TEST_CONVERSATION"), std::env::var("ELODYNE_TEST_PROJECT")) else { return };
        let read_only = std::time::Instant::now();
        let (mut at, mut rows) = (0_u64, 0_usize);
        loop {
            let batch = read_batch(Path::new(&file), at, (at == 0).then_some(project.as_str())).unwrap().unwrap();
            rows += batch.messages.len();
            at = batch.end_offset;
            if batch.reached_end { break; }
        }
        println!("reading and parsing alone: {:?} for {rows} rows", read_only.elapsed());
        let (_dir, store) = world().await;
        let started = std::time::Instant::now();
        let progress = Progress::default();
        let outcome = copy_session(&store, UID, PID, &project, SESSION, Path::new(&file), &progress).await.unwrap();
        let first = started.elapsed();
        let state = store.state(UID, PID, SESSION).await.unwrap().unwrap();
        let again_started = std::time::Instant::now();
        let again = copy_session(&store, UID, PID, &project, SESSION, Path::new(&file), &Progress::default()).await.unwrap();
        let kinds: Vec<_> = ["message", "action", "compact"].iter().map(|k| *k).collect();
        println!("outcome {outcome:?} in {first:?}; {} rows kept of {} bytes; second run {again:?} in {:?}; kinds {kinds:?}", state.next_seq, state.file_size, again_started.elapsed());
        let searching = std::time::Instant::now();
        let hits = store.search(UID, PID, SESSION, "separador", 5).await.unwrap().len();
        println!("search found {hits} hits in {:?}", searching.elapsed());
    }
}
