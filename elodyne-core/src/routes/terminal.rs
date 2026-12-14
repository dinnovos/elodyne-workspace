// Terminal — PTY sessions that outlive their widget.
//
//   GET    /api/v1/terminal/ws?session=<key>[&project_id=<id>][&resume=<uuid>[&fork=true]]
//       WebSocket attached to the session named <key> (the widget's id). The first attach
//       starts the shell — in the project's primary folder when project_id is given; the client
//       sends an id, never a path. Later attaches (its desktop shown again, the app reloaded)
//       replay the recent output and continue the same shell, so a Claude Code session keeps
//       running while its widget is off screen. One client is attached at a time.
//       `resume` makes the new shell start by continuing that Claude Code conversation (`fork`:
//       as a copy); it needs the project's folder, which is where Claude Code looks for it, and
//       only a UUID is accepted, so no other text ever reaches the shell. It is ignored when
//       the session already exists.
//   DELETE /api/v1/terminal/sessions/{key}
//       Ends the session: the user closed its widget.
//   GET    /api/v1/terminal/sessions/{key}/conversations
//       The Claude Code conversations that have run in that shell, newest first, each with its
//       entity in the memory. The shell carries `ELODYNE_TERMINAL=<key>`; the SessionStart hook
//       sends it back with the conversation's id (`note_conversation`), so the link is never
//       guessed. Empty while nothing has started.
//
// Messages (frontend → backend, JSON text frames):
//   { "type": "input",  "data": "<string>" }   keyboard input
//   { "type": "resize", "cols": N, "rows": M }  terminal resize
//
// Messages (backend → frontend):
//   Binary frame      raw PTY bytes — the replay first, then live output
//   { "type": "exit",  "code": N }   the shell exited (the session is gone)

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use elodyne_memory::{Project, RootRole};
use portable_pty::{CommandBuilder, MasterPty, PtySize, SlavePty, native_pty_system};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio::time::{Duration, Instant, sleep_until};

use crate::state::AppState;

const DEFAULT_COLS: u16   = 220;
const DEFAULT_ROWS: u16   = 50;
const PTY_BUF_SIZE: usize = 4096;
const CHANNEL_CAPACITY: usize = 128;
/// Frames waiting for a slow client before it is dropped (it reconnects and gets the replay).
const CLIENT_CAPACITY: usize = 1024;
const MAX_INPUT_BYTES: usize  = 64 * 1024; // per frame; the client splits larger pastes
const MAX_COLS: u16 = 500;
const MAX_ROWS: u16 = 300;
/// Recent output kept per session and replayed when a widget attaches again.
const REPLAY_BYTES: usize = 256 * 1024;
const MAX_SESSION_KEY_LEN: usize = 64;
/// The variable every shell carries with its session key: Claude Code's hooks inherit it.
pub(crate) const TERMINAL_ENV: &str = "ELODYNE_TERMINAL";
/// Conversations remembered per shell (each `/clear` starts another).
const MAX_CONVERSATIONS_PER_TERMINAL: usize = 50;
// Coalesces bursts of resizes (ResizeObserver, widget drag) into a single SIGWINCH so TUI
// apps (Claude Code, vim, htop…) don't redraw on every animation frame.
const RESIZE_DEBOUNCE: Duration = Duration::from_millis(200);
/// Sessions live across desktops, so every project desktop may hold one.
const MAX_SESSIONS: usize = 16;
// A session ends when neither side has said anything for this long. It must outlast a person
// reading a long answer or thinking between prompts of a coding agent, and a desktop left
// unopened for a while. Resources stay bounded by MAX_SESSIONS.
const INACTIVITY_TIMEOUT: Duration = Duration::from_secs(4 * 60 * 60); // 4 h
const INACTIVITY_CHECK: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMsg {
    Exit { code: u32 },
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/// What a session sends to its attached client.
enum Out {
    Data(Vec<u8>),
    Exit(u32),
}

enum Control {
    Resize(PtySize),
    Close,
}

struct Client {
    id: u64,
    tx: mpsc::Sender<Out>,
}

/// Session state shared between its driver task and the attached client.
struct Shared {
    replay:        VecDeque<u8>,
    /// The replay lost its beginning: the first line may start mid-sequence.
    trimmed:       bool,
    client:        Option<Client>,
    /// Last time either side said anything (decides when an idle session ends).
    last_activity: Instant,
    /// Last time the shell wrote something: what tells a session that is working from one that waits.
    last_output:   Instant,
}

struct Session {
    input:   mpsc::Sender<Vec<u8>>,
    control: mpsc::Sender<Control>,
    shared:  Mutex<Shared>,
    /// Ids of the Claude Code conversations that started in this shell, oldest first.
    conversations: Mutex<Vec<String>>,
}

impl Session {
    fn touch(&self) {
        if let Ok(mut s) = self.shared.lock() {
            s.last_activity = Instant::now();
        }
    }
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Session>>>> = LazyLock::new(Default::default);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
/// Sessions whose `drive` task has not finished its cleanup (including the kill of the shell's
/// process tree). `close_all_sessions` waits for it to reach zero.
static LIVE_DRIVES: AtomicUsize = AtomicUsize::new(0);
/// How long a server shutdown waits for the shells and their children to be killed.
const CLOSE_ALL_TIMEOUT: Duration = Duration::from_secs(3);
const CLOSE_ALL_POLL: Duration = Duration::from_millis(50);

pub(crate) fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_SESSION_KEY_LEN
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Whether a shell is running under `key` (attachments are only taken for a terminal that exists).
pub(crate) fn session_exists(key: &str) -> bool {
    SESSIONS.lock().ok().is_some_and(|map| map.contains_key(key))
}

/// Records that the Claude Code conversation `conversation_id` runs in the shell `key`. Returns
/// whether something changed; an unknown shell or a malformed key or id changes nothing (the key
/// comes from an environment variable any program could have rewritten).
pub(crate) fn note_conversation(key: &str, conversation_id: &str) -> bool {
    if !valid_key(key) || !elodyne_memory::is_session_id(conversation_id) {
        return false;
    }
    let Some(session) = SESSIONS.lock().ok().and_then(|map| map.get(key).cloned()) else {
        return false;
    };
    let Ok(mut known) = session.conversations.lock() else { return false };
    if known.last().is_some_and(|last| last == conversation_id) {
        return false;
    }
    known.retain(|id| id != conversation_id);
    known.push(conversation_id.to_string());
    if known.len() > MAX_CONVERSATIONS_PER_TERMINAL {
        known.remove(0);
    }
    true
}

/// The conversations that ran in the shell `key`, newest first.
fn conversations_of(key: &str) -> Vec<String> {
    let session = SESSIONS.lock().ok().and_then(|map| map.get(key).cloned());
    let known = session.and_then(|s| s.conversations.lock().ok().map(|k| k.clone())).unwrap_or_default();
    known.into_iter().rev().collect()
}

/// GET /api/v1/terminal/sessions/{key}/conversations
pub async fn session_conversations(State(state): State<AppState>, Path(key): Path<String>) -> Response {
    if !valid_key(&key) {
        return (StatusCode::BAD_REQUEST, axum::Json(serde_json::json!({ "error": "invalid session key" }))).into_response();
    }
    let ids = conversations_of(&key);
    let entities = match state.entities.find_conversations(&state.user_id, &ids).await {
        Ok(entities) => entities,
        Err(e) => {
            tracing::error!(error = %e, "could not read the conversations of a terminal");
            return (StatusCode::INTERNAL_SERVER_ERROR, axum::Json(serde_json::json!({ "error": "internal error" }))).into_response();
        }
    };
    let items: Vec<serde_json::Value> = ids.iter().filter_map(|id| {
        let entity = entities.iter().find(|e| e.fields["session_id"].as_str() == Some(id.as_str()))?;
        Some(serde_json::json!({ "session_id": id, "entity_id": entity.id, "title": entity.title }))
    }).collect();
    axum::Json(serde_json::json!({ "items": items })).into_response()
}

/// Most keys one status request may ask about (a widget holds a handful; the server holds 16).
const MAX_STATUS_KEYS: usize = 32;

/// Milliseconds since the shell under `key` last wrote anything, or `None` when no shell runs there.
fn output_age_ms(key: &str) -> Option<u64> {
    let session = SESSIONS.lock().ok().and_then(|map| map.get(key).cloned())?;
    let age = session.shared.lock().ok()?.last_output.elapsed();
    Some(u64::try_from(age.as_millis()).unwrap_or(u64::MAX))
}

#[derive(Deserialize)]
pub struct StatusQuery {
    /// Comma-separated session keys.
    keys: Option<String>,
}

/// GET /api/v1/terminal/session-status?keys=a,b
///
/// For each key asked: whether a shell runs under it and how long ago it last wrote. Nothing is
/// guessed here about what that means: the client decides what counts as "working".
pub async fn sessions_status(Query(query): Query<StatusQuery>) -> Response {
    let raw = query.keys.unwrap_or_default();
    let keys: Vec<&str> = raw.split(',').map(str::trim).filter(|k| !k.is_empty()).collect();
    if keys.len() > MAX_STATUS_KEYS || keys.iter().any(|k| !valid_key(k)) {
        return (StatusCode::BAD_REQUEST, axum::Json(serde_json::json!({ "error": "invalid session keys" }))).into_response();
    }
    let items: Vec<serde_json::Value> = keys.iter().map(|key| {
        let age = output_age_ms(key);
        serde_json::json!({ "key": key, "alive": age.is_some(), "output_ago_ms": age })
    }).collect();
    axum::Json(serde_json::json!({ "items": items })).into_response()
}

/// Removes `session` from the registry if it is still the one registered under `key`.
fn unregister(key: &str, session: &Arc<Session>) {
    if let Ok(mut map) = SESSIONS.lock() {
        if map.get(key).is_some_and(|s| Arc::ptr_eq(s, session)) {
            map.remove(key);
        }
    }
}

/// Starts the shell and the threads that move its bytes, then the driver task.
fn start_session(key: &str, working_dir: Option<PathBuf>) -> anyhow::Result<Arc<Session>> {
    let pair = native_pty_system().openpty(PtySize {
        rows: DEFAULT_ROWS,
        cols: DEFAULT_COLS,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    let mut cmd = CommandBuilder::new(default_shell());
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env(TERMINAL_ENV, key);
    // Claude Code's fullscreen mode (`"tui": "fullscreen"`) draws on the alternate screen and
    // scrolls with mouse-wheel events, which Windows' ConPTY does not pass on: inside Elodyne the
    // wheel did nothing and a resize reprinted the whole conversation. Its normal mode keeps the
    // history in the terminal, where the wheel scrolls it. Checked with Claude Code 2.1.332.
    cmd.env("CLAUDE_CODE_NO_FLICKER", "0");
    if let Some(dir) = working_dir {
        cmd.cwd(dir);
    }
    let mut child = pair.slave.spawn_command(cmd)?;
    // Kept for an explicit kill when the session ends: dropping the PTY is not guaranteed to
    // end every process on Windows (ConPTY).
    let child_pid = child.process_id();

    let mut reader = pair.master.try_clone_reader()?;
    let (out_tx, out_rx) = mpsc::channel::<Vec<u8>>(CHANNEL_CAPACITY);
    std::thread::spawn(move || {
        let mut buf = vec![0u8; PTY_BUF_SIZE];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if out_tx.blocking_send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let mut writer = pair.master.take_writer()?;
    let (in_tx, mut in_rx) = mpsc::channel::<Vec<u8>>(CHANNEL_CAPACITY);
    std::thread::spawn(move || {
        while let Some(bytes) = in_rx.blocking_recv() {
            if writer.write_all(&bytes).is_err() {
                break;
            }
        }
    });

    let (exit_tx, exit_rx) = mpsc::channel::<u32>(1);
    std::thread::spawn(move || {
        let code = child.wait().map_or(1, |s| s.exit_code());
        let _ = exit_tx.blocking_send(code);
    });

    let (control_tx, control_rx) = mpsc::channel::<Control>(CHANNEL_CAPACITY);
    let session = Arc::new(Session {
        input: in_tx,
        control: control_tx,
        shared: Mutex::new(Shared {
            replay: VecDeque::new(),
            trimmed: false,
            client: None,
            last_activity: Instant::now(),
            last_output: Instant::now(),
        }),
        conversations: Mutex::new(Vec::new()),
    });
    LIVE_DRIVES.fetch_add(1, Ordering::SeqCst);
    tokio::spawn(drive(key.to_string(), Arc::clone(&session), pair.master, pair.slave, child_pid, out_rx, exit_rx, control_rx));
    Ok(session)
}

/// Owns the PTY for the session's whole life: records output for the replay, forwards it to
/// the attached client, applies resizes, and ends the session on exit, close or inactivity.
#[allow(clippy::too_many_arguments)]
async fn drive(
    key:            String,
    session:        Arc<Session>,
    master:         Box<dyn MasterPty + Send>,
    _slave:         Box<dyn SlavePty + Send>,
    child_pid:      Option<u32>,
    mut out_rx:     mpsc::Receiver<Vec<u8>>,
    mut exit_rx:    mpsc::Receiver<u32>,
    mut control_rx: mpsc::Receiver<Control>,
) {
    let mut pending_resize: Option<PtySize> = None;
    let mut resize_sleep = Box::pin(sleep_until(Instant::now()));
    let mut inactivity = tokio::time::interval(INACTIVITY_CHECK);

    loop {
        tokio::select! {
            Some(data) = out_rx.recv() => {
                let Ok(mut s) = session.shared.lock() else { break };
                s.last_activity = Instant::now();
                s.last_output = Instant::now();
                s.replay.extend(&data);
                if s.replay.len() > REPLAY_BYTES {
                    let excess = s.replay.len() - REPLAY_BYTES;
                    s.replay.drain(..excess);
                    s.trimmed = true;
                }
                // A client that cannot keep up is dropped; it reconnects and gets the replay.
                let lagging = s.client.as_ref().is_some_and(|c| c.tx.try_send(Out::Data(data)).is_err());
                if lagging {
                    s.client = None;
                }
            }
            Some(code) = exit_rx.recv() => {
                if let Ok(mut s) = session.shared.lock() {
                    if let Some(client) = s.client.take() {
                        let _ = client.tx.try_send(Out::Exit(code));
                    }
                }
                break;
            }
            Some(control) = control_rx.recv() => match control {
                Control::Resize(size) => {
                    pending_resize = Some(size);
                    resize_sleep.as_mut().reset(Instant::now() + RESIZE_DEBOUNCE);
                }
                Control::Close => break,
            },
            () = &mut resize_sleep, if pending_resize.is_some() => {
                if let Some(size) = pending_resize.take() {
                    if let Err(e) = master.resize(size) {
                        tracing::warn!("PTY resize failed: {e}");
                    }
                }
            }
            _ = inactivity.tick() => {
                let idle = session.shared.lock().map(|s| s.last_activity.elapsed()).unwrap_or_default();
                if idle >= INACTIVITY_TIMEOUT {
                    tracing::info!(session = %key, "terminal inactive, closing session");
                    break;
                }
            }
        }
    }

    unregister(&key, &session);
    if let Ok(mut s) = session.shared.lock() {
        s.client = None;
    }
    if let Some(pid) = child_pid {
        kill_tree(pid);
    }
    tracing::info!(session = %key, "terminal session ended");
    LIVE_DRIVES.fetch_sub(1, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct TerminalQuery {
    session:    Option<String>,
    project_id: Option<String>,
    resume:     Option<String>,
    fork:       Option<bool>,
}

/// The line typed into a new shell to continue a Claude Code conversation. Only a UUID gets in.
fn startup_command(resume: Option<&str>, fork: bool) -> Result<Option<String>, &'static str> {
    let Some(id) = resume else { return Ok(None) };
    if !crate::routes::conversations::is_uuid(id) {
        return Err("invalid conversation id");
    }
    let fork_flag = if fork { " --fork-session" } else { "" };
    Ok(Some(format!("claude --resume {id}{fork_flag}\r")))
}

/// Where a project's terminal starts: its primary folder, if it still exists on disk.
pub(crate) fn primary_folder(project: &Project) -> Option<PathBuf> {
    let primary = project.roots.iter().find(|r| r.role == RootRole::Primary)?;
    let dir = PathBuf::from(&primary.path);
    dir.is_dir().then_some(dir)
}

pub async fn terminal_ws_handler(
    State(state): State<AppState>,
    Query(query): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
    headers: HeaderMap,
) -> Response {
    if !crate::local_only::is_loopback_host(&headers) {
        return (StatusCode::FORBIDDEN, "host not allowed").into_response();
    }
    // A client without a key gets a session of its own that nobody can reattach to.
    let key = match query.session {
        Some(k) if valid_key(&k) => k,
        Some(_) => return (StatusCode::BAD_REQUEST, "invalid session key").into_response(),
        None => format!("anonymous-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed)),
    };

    let startup = match startup_command(query.resume.as_deref(), query.fork.unwrap_or(false)) {
        Ok(command) => command,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let existing = SESSIONS.lock().ok().and_then(|map| map.get(&key).cloned());
    let session = if let Some(s) = existing { s } else {
        // An unknown project or a missing folder is not an error: the shell starts where it
        // always did, so a terminal never fails to open because of a stale project.
        let working_dir = match query.project_id.as_deref() {
            Some(id) => state.projects.get(id).await.ok().flatten().as_ref().and_then(primary_folder),
            None => None,
        };
        if startup.is_some() && working_dir.is_none() {
            return (StatusCode::BAD_REQUEST, "resuming a conversation needs the project's folder").into_response();
        }
        let Ok(mut map) = SESSIONS.lock() else {
            return (StatusCode::INTERNAL_SERVER_ERROR, "terminal registry unavailable").into_response();
        };
        if let Some(s) = map.get(&key) {
            Arc::clone(s)
        } else {
            if map.len() >= MAX_SESSIONS {
                tracing::warn!("terminal session limit ({MAX_SESSIONS}) reached, rejecting connection");
                return (StatusCode::SERVICE_UNAVAILABLE, "terminal session limit reached").into_response();
            }
            match start_session(&key, working_dir) {
                Ok(s) => {
                    if let Some(command) = startup {
                        // The shell reads it once it is ready: the terminal buffers input.
                        if s.input.try_send(command.into_bytes()).is_err() {
                            tracing::warn!(session = %key, "could not queue the command that resumes a conversation");
                        }
                    }
                    map.insert(key.clone(), Arc::clone(&s));
                    tracing::info!(session = %key, active = map.len(), "terminal session started");
                    s
                }
                Err(e) => {
                    tracing::error!("could not start a terminal: {e:#}");
                    return (StatusCode::INTERNAL_SERVER_ERROR, "could not start a terminal").into_response();
                }
            }
        }
    };
    ws.on_upgrade(move |socket| attach(socket, session))
}

/// Connects a WebSocket to a session until either side leaves. Leaving only detaches: the
/// shell keeps running.
async fn attach(mut socket: WebSocket, session: Arc<Session>) {
    let (tx, mut rx) = mpsc::channel::<Out>(CLIENT_CAPACITY);
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let replay = {
        let Ok(mut s) = session.shared.lock() else { return };
        // A newer attach replaces the previous client; its socket closes.
        s.client = Some(Client { id, tx });
        s.last_activity = Instant::now();
        let bytes: Vec<u8> = s.replay.iter().copied().collect();
        if s.trimmed {
            // Start at a line boundary so the replay does not open mid-sequence.
            let start = bytes.iter().position(|b| *b == b'\n').map_or(0, |i| i + 1);
            bytes[start..].to_vec()
        } else {
            bytes
        }
    };
    if !replay.is_empty() && socket.send(Message::Binary(replay.into())).await.is_err() {
        return;
    }

    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Some(Out::Data(data)) => {
                    if socket.send(Message::Binary(data.into())).await.is_err() {
                        break;
                    }
                }
                Some(Out::Exit(code)) => {
                    if let Ok(msg) = serde_json::to_string(&ServerMsg::Exit { code }) {
                        let _ = socket.send(Message::Text(msg.into())).await;
                    }
                    break;
                }
                // Replaced by a newer client, or the session ended.
                None => break,
            },
            frame = socket.recv() => match frame {
                Some(Ok(Message::Text(text))) => {
                    session.touch();
                    match serde_json::from_str::<ClientMsg>(&text) {
                        Ok(ClientMsg::Input { data }) => {
                            if data.len() > MAX_INPUT_BYTES {
                                tracing::warn!(bytes = data.len(), "PTY input frame exceeds limit, dropping");
                            } else {
                                let _ = session.input.send(data.into_bytes()).await;
                            }
                        }
                        Ok(ClientMsg::Resize { cols, rows }) => {
                            let size = PtySize {
                                rows: rows.clamp(1, MAX_ROWS),
                                cols: cols.clamp(1, MAX_COLS),
                                pixel_width: 0,
                                pixel_height: 0,
                            };
                            let _ = session.control.send(Control::Resize(size)).await;
                        }
                        Err(e) => tracing::warn!("unrecognised terminal message: {e}"),
                    }
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                _ => {}
            },
        }
    }

    if let Ok(mut s) = session.shared.lock() {
        if s.client.as_ref().is_some_and(|c| c.id == id) {
            s.client = None;
        }
    }
}

/// DELETE /api/v1/terminal/sessions/{key} — the user closed the widget: end its shell.
pub async fn close_session(Path(key): Path<String>) -> StatusCode {
    let session = SESSIONS.lock().ok().and_then(|map| map.get(&key).cloned());
    if let Some(session) = session {
        let _ = session.control.send(Control::Close).await;
    }
    StatusCode::NO_CONTENT
}

/// Ends every shell and everything it started, then waits (up to `CLOSE_ALL_TIMEOUT`) for the
/// kills to be done. Called when the server stops, so no Claude Code or shell outlives it.
pub async fn close_all_sessions() {
    let sessions: Vec<Arc<Session>> = SESSIONS
        .lock()
        .map(|map| map.values().cloned().collect())
        .unwrap_or_default();
    for session in &sessions {
        let _ = session.control.send(Control::Close).await;
    }
    let deadline = Instant::now() + CLOSE_ALL_TIMEOUT;
    while LIVE_DRIVES.load(Ordering::SeqCst) > 0 {
        if Instant::now() >= deadline {
            tracing::warn!(
                pending = LIVE_DRIVES.load(Ordering::SeqCst),
                "terminal sessions still closing at shutdown"
            );
            return;
        }
        tokio::time::sleep(CLOSE_ALL_POLL).await;
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Ends the shell and everything it started (best effort).
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    let result = std::process::Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .output()
        .map(|_| ());

    #[cfg(not(windows))]
    let result = std::process::Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map(|_| ());

    if let Err(e) = result {
        tracing::debug!("kill_tree({pid}) failed: {e}");
    }
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        const ALLOWED: &[&str] = &["cmd.exe", "powershell.exe", "pwsh.exe", "nu.exe"];
        let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string());
        let name = std::path::Path::new(&shell)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();
        if ALLOWED.contains(&name.as_str()) { shell } else { "cmd.exe".to_string() }
    }
    #[cfg(not(windows))]
    {
        const ALLOWED: &[&str] = &[
            "/bin/bash", "/bin/sh", "/bin/zsh",
            "/usr/bin/bash", "/usr/bin/zsh", "/usr/bin/fish",
            "/usr/local/bin/bash", "/usr/local/bin/zsh", "/usr/local/bin/fish",
        ];
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
        if ALLOWED.contains(&shell.as_str()) { shell } else { "/bin/bash".to_string() }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use elodyne_memory::project_roots::primary_root_from_path;
    use elodyne_memory::ProjectRoot;

    fn project_with(roots: Vec<ProjectRoot>) -> Project {
        Project {
            id: "p1".into(),
            user_id: "u1".into(),
            name: "Demo".into(),
            color: "#000000".into(),
            path: None,
            roots,
            description: None,
            stack: None,
            conventions: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn only_a_conversation_id_can_become_a_command() {
        const ID: &str = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
        assert_eq!(startup_command(None, false), Ok(None));
        assert_eq!(startup_command(None, true), Ok(None));
        assert_eq!(startup_command(Some(ID), false), Ok(Some(format!("claude --resume {ID}\r"))));
        assert_eq!(startup_command(Some(ID), true), Ok(Some(format!("claude --resume {ID} --fork-session\r"))));
        for bad in ["", "x", "claude; calc", "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa & calc", "$(whoami)", "..\\..\\x",
                    "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa\r"] {
            assert_eq!(startup_command(Some(bad), false), Err("invalid conversation id"), "{bad:?}");
        }
    }

    #[test]
    fn a_project_terminal_starts_in_the_primary_folder() {
        let dir = std::env::temp_dir();
        let project = project_with(vec![primary_root_from_path(dir.to_str().unwrap(), "Demo")]);
        assert_eq!(primary_folder(&project), Some(dir));
    }

    #[test]
    fn a_folder_that_no_longer_exists_falls_back_to_the_default_shell() {
        let gone = std::env::temp_dir().join("elodyne-terminal-test-no-such-folder");
        let project = project_with(vec![primary_root_from_path(gone.to_str().unwrap(), "Demo")]);
        assert_eq!(primary_folder(&project), None);
    }

    #[test]
    fn a_project_without_a_folder_falls_back_to_the_default_shell() {
        assert_eq!(primary_folder(&project_with(vec![])), None);
    }

    #[test]
    fn session_keys_are_short_and_plain() {
        assert!(valid_key("w-1a2b_C3"));
        for bad in ["", "a b", "../x", "x;y", &"k".repeat(65)] {
            assert!(!valid_key(bad), "{bad} should be refused");
        }
    }

    /// A session with no shell behind it, registered under `key`: enough to test what is noted.
    pub(crate) fn register_idle_session(key: &str) {
        let (input, _) = mpsc::channel(1);
        let (control, _) = mpsc::channel(1);
        let session = Arc::new(Session {
            input,
            control,
            shared: Mutex::new(Shared {
                replay: VecDeque::new(), trimmed: false, client: None,
                last_activity: Instant::now(), last_output: Instant::now(),
            }),
            conversations: Mutex::new(Vec::new()),
        });
        SESSIONS.lock().unwrap().insert(key.to_string(), session);
    }

    #[test]
    fn a_shell_that_runs_is_alive_and_one_that_does_not_is_not() {
        register_idle_session("status-alive");
        assert!(output_age_ms("status-alive").is_some());
        assert_eq!(output_age_ms("status-nobody-here"), None);
    }

    #[test]
    fn typing_does_not_make_a_shell_look_like_it_is_working() {
        register_idle_session("status-typing");
        let session = SESSIONS.lock().unwrap().get("status-typing").cloned().unwrap();
        session.shared.lock().unwrap().last_output = Instant::now() - Duration::from_secs(60);
        session.touch(); // input from the person: activity, but not output
        let age = output_age_ms("status-typing").unwrap();
        assert!(age >= 60_000, "typing must not reset the output age, got {age} ms");
    }

    const FIRST: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";
    const SECOND: &str = "11111111-2222-4333-8444-555555555555";

    #[test]
    fn a_terminal_remembers_its_conversations_newest_first() {
        register_idle_session("note-order");
        assert!(note_conversation("note-order", FIRST));
        assert!(!note_conversation("note-order", FIRST), "the same one again changes nothing");
        assert!(note_conversation("note-order", SECOND));
        assert_eq!(conversations_of("note-order"), [SECOND, FIRST]);
        // Going back to an earlier one (a resume) makes it the newest again, without a duplicate.
        assert!(note_conversation("note-order", FIRST));
        assert_eq!(conversations_of("note-order"), [FIRST, SECOND]);
    }

    #[test]
    fn nothing_is_noted_for_an_unknown_terminal_or_a_malformed_key_or_id() {
        register_idle_session("note-known");
        assert!(!note_conversation("note-nobody", FIRST), "no such shell");
        assert!(!note_conversation("$ELODYNE_TERMINAL", FIRST), "a variable the shell did not expand");
        assert!(!note_conversation("", FIRST));
        assert!(!note_conversation("note-known", "../../etc/passwd"));
        assert!(conversations_of("note-known").is_empty());
        assert!(conversations_of("note-nobody").is_empty());
    }

    #[test]
    fn a_terminal_forgets_the_oldest_conversation_past_the_limit() {
        register_idle_session("note-limit");
        for i in 0..=MAX_CONVERSATIONS_PER_TERMINAL {
            assert!(note_conversation("note-limit", &format!("00000000-0000-4000-8000-{i:012}")));
        }
        let kept = conversations_of("note-limit");
        assert_eq!(kept.len(), MAX_CONVERSATIONS_PER_TERMINAL);
        assert!(!kept.iter().any(|id| id.ends_with("000000000000")), "the first one was dropped");
    }
}
