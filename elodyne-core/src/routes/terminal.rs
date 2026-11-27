// Terminal — PTY WebSocket bridge.
//
//   GET /api/v1/terminal/ws[?project_id=<id>]
//       WebSocket — one PTY session per connection. With a project id the shell starts in that
//       project's primary folder; the client sends an id, never a path.
//
// Messages (frontend → backend, JSON text frames):
//   { "type": "input",  "data": "<string>" }   keyboard input
//   { "type": "resize", "cols": N, "rows": M }  terminal resize
//
// Messages (backend → frontend):
//   Binary frame      raw PTY bytes — pass directly to xterm.js
//   { "type": "exit",  "code": N }   process exited
//   { "type": "error", "message": "..." }

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use elodyne_memory::{Project, RootRole};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};

use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio::time::{Duration, Instant, sleep_until};

const DEFAULT_COLS: u16   = 220;
const DEFAULT_ROWS: u16   = 50;
const PTY_BUF_SIZE: usize = 4096;
const CHANNEL_CAPACITY: usize = 128;
const MAX_INPUT_BYTES: usize  = 64 * 1024; // 64 KB per frame
const MAX_COLS: u16 = 500;
const MAX_ROWS: u16 = 300;
// How long to wait after the last resize message before applying it to the PTY.
// Coalesces bursts from ResizeObserver/widget-drag into a single SIGWINCH so
// TUI apps (Claude Code, vim, htop…) don't redraw on every animation frame.
const RESIZE_DEBOUNCE: Duration = Duration::from_millis(200);
const MAX_SESSIONS:       usize    = 5;
// A session is idle when neither side has said anything for this long. It must outlast a person
// reading a long answer or thinking between prompts of a coding agent: closing the PTY ends the
// agent and loses its conversation. Resources stay bounded by MAX_SESSIONS.
const INACTIVITY_TIMEOUT: Duration = Duration::from_secs(4 * 60 * 60); // 4 h

static ACTIVE_SESSIONS: AtomicUsize = AtomicUsize::new(0);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMsg {
    Exit  { code: u32 },
    #[allow(dead_code)]
    Error { message: String },
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct TerminalQuery {
    project_id: Option<String>,
}

/// Where a project's terminal starts: its primary folder, if it still exists on disk.
fn primary_folder(project: &Project) -> Option<PathBuf> {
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
    // An unknown project or a missing folder is not an error: the shell just starts where it
    // always did, so a terminal never fails to open because of a stale project.
    let working_dir = match query.project_id.as_deref() {
        Some(id) => state.projects.get(id).await.ok().flatten().as_ref().and_then(primary_folder),
        None => None,
    };
    // Refuse new connections when the session limit is reached
    if ACTIVE_SESSIONS.load(Ordering::Relaxed) >= MAX_SESSIONS {
        tracing::warn!("terminal session limit ({MAX_SESSIONS}) reached, rejecting connection");
        return (StatusCode::SERVICE_UNAVAILABLE, "terminal session limit reached").into_response();
    }

    ws.on_upgrade(|socket| async move {
        let n = ACTIVE_SESSIONS.fetch_add(1, Ordering::Relaxed) + 1;
        tracing::info!(active = n, "terminal session opened");

        if let Err(e) = run_terminal(socket, working_dir).await {
            tracing::error!("terminal session error: {e:#}");
        }

        let n = ACTIVE_SESSIONS.fetch_sub(1, Ordering::Relaxed) - 1;
        tracing::info!(active = n, "terminal session closed");
    })
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

async fn run_terminal(mut socket: WebSocket, working_dir: Option<PathBuf>) -> anyhow::Result<()> {
    let pty_system = native_pty_system();

    let pair = pty_system.openpty(PtySize {
        rows: DEFAULT_ROWS,
        cols: DEFAULT_COLS,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    // Spawn the default shell.
    let mut cmd = CommandBuilder::new(default_shell());
    cmd.env("TERM", "xterm-256color");
    if let Some(dir) = working_dir {
        cmd.cwd(dir);
    }
    let mut child = pair.slave.spawn_command(cmd)?;

    // A1 — save PID before moving child into the exit-monitor thread.
    // Used for an explicit kill when the session ends, covering platforms
    // where dropping pair.master (PTY HUP) is not guaranteed to terminate
    // the child (e.g. Windows ConPTY edge cases).
    let child_pid = child.process_id();

    // PTY reader: blocking thread → async channel → WebSocket binary frames
    let mut reader = pair.master.try_clone_reader()?;
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(CHANNEL_CAPACITY);
    tokio::task::spawn_blocking(move || {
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

    // PTY writer: async channel → blocking thread → PTY stdin
    let mut writer = pair.master.take_writer()?;
    let (in_tx, mut in_rx) = mpsc::channel::<Vec<u8>>(CHANNEL_CAPACITY);
    tokio::task::spawn_blocking(move || {
        while let Some(bytes) = in_rx.blocking_recv() {
            if writer.write_all(&bytes).is_err() {
                break;
            }
        }
    });

    // Child exit monitor: blocking wait → async channel
    let (exit_tx, mut exit_rx) = mpsc::channel::<u32>(1);
    tokio::task::spawn_blocking(move || {
        let code = child
            .wait()
            .map(|s| if s.success() { 0u32 } else { 1u32 })
            .unwrap_or(1);
        let _ = exit_tx.blocking_send(code);
    });

    // Pending resize: store the latest dimensions and apply them after
    // RESIZE_DEBOUNCE ms of silence, so widget-drag bursts send only one
    // SIGWINCH to the child process instead of one per animation frame.
    let mut pending_resize: Option<PtySize> = None;
    // Start with an already-elapsed deadline so the guard prevents spurious fires.
    let mut resize_sleep      = Box::pin(sleep_until(Instant::now()));
    // Inactivity watchdog — reset on every client frame and every chunk of PTY output.
    let mut inactivity_sleep  = Box::pin(sleep_until(Instant::now() + INACTIVITY_TIMEOUT));

    // Main event loop: PTY output | child exit | debounced resize | inactivity | WebSocket input
    loop {
        tokio::select! {
            Some(data) = out_rx.recv() => {
                // Output is activity too: an agent working on a long task while the user only
                // watches must not be closed under it.
                inactivity_sleep.as_mut().reset(Instant::now() + INACTIVITY_TIMEOUT);
                if socket.send(Message::Binary(data.into())).await.is_err() {
                    break;
                }
            }
            Some(code) = exit_rx.recv() => {
                let msg = serde_json::to_string(&ServerMsg::Exit { code })?;
                let _ = socket.send(Message::Text(msg.into())).await;
                break;
            }
            // Apply the coalesced resize once the debounce window expires.
            () = &mut resize_sleep, if pending_resize.is_some() => {
                if let Some(size) = pending_resize.take() {
                    if let Err(e) = pair.master.resize(size) {
                        tracing::warn!("PTY resize failed: {e}");
                    }
                }
            }
            // Inactivity timeout — close sessions where neither the user nor the process has said anything.
            () = &mut inactivity_sleep => {
                tracing::info!("terminal PTY inactivity timeout, closing session");
                break;
            }
            frame = socket.recv() => {
                // Reset inactivity deadline on every client frame.
                inactivity_sleep.as_mut().reset(Instant::now() + INACTIVITY_TIMEOUT);
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        match serde_json::from_str::<ClientMsg>(&text) {
                            // A2 — drop oversized input frames silently
                            Ok(ClientMsg::Input { data }) => {
                                if data.len() > MAX_INPUT_BYTES {
                                    tracing::warn!(
                                        bytes = data.len(),
                                        "PTY input frame exceeds limit, dropping"
                                    );
                                } else {
                                    let _ = in_tx.send(data.into_bytes()).await;
                                }
                            }
                            // Store the resize and reset the debounce deadline.
                            Ok(ClientMsg::Resize { cols, rows }) => {
                                let cols = cols.clamp(1, MAX_COLS);
                                let rows = rows.clamp(1, MAX_ROWS);
                                pending_resize = Some(PtySize {
                                    rows,
                                    cols,
                                    pixel_width: 0,
                                    pixel_height: 0,
                                });
                                resize_sleep.as_mut().reset(Instant::now() + RESIZE_DEBOUNCE);
                            }
                            Err(e) => {
                                tracing::warn!("unrecognised terminal message: {e}");
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    // A1 — explicit kill after the session loop exits.
    // pair.master dropping (below, on return) sends HUP/ConPTY-close which
    // is usually sufficient, but this is a direct kill as a safety net.
    if let Some(pid) = child_pid {
        kill_by_pid(pid);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Send SIGTERM (Unix) or TASKKILL (Windows) to the given process.
/// Best-effort — failure is logged at debug level only.
fn kill_by_pid(pid: u32) {
    #[cfg(windows)]
    let result = std::process::Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .status()
        .map(|_| ());

    #[cfg(not(windows))]
    let result = std::process::Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map(|_| ());

    if let Err(e) = result {
        tracing::debug!("kill_by_pid({pid}) failed: {e}");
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
mod tests {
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
}
