// Claude Code integration on this machine, and what the session briefing reads.
//
// - One SessionStart hook in the user's own Claude Code settings (`~/.claude/settings.json`)
//   serves every folder: it sends Claude Code's event (with its `cwd`) to Elodyne, which finds
//   the project by folder and answers with its briefing — or with nothing outside a project.
//   Nothing is written into the projects, so a repository that versions its Claude settings
//   (and would carry a machine-specific hook into the team's commits) needs nothing either.
// - The hook is merged into the settings file: only Elodyne's own entry is replaced, every
//   other key and hook is kept. A file that isn't valid JSON is never overwritten. Writes are
//   atomic (temp file + rename).
// - Older versions installed hooks in each project (`.claude/settings.local.json`, or the
//   shared `.claude/settings.json` before that). `clean_project_folder` removes only those
//   entries; a personal file that git tracks belongs to the team and is left alone.

use std::path::{Path, PathBuf};

use elodyne_memory::{Entity, EntityFilter, MemoryError};
use serde_json::{json, Value};

/// Claude Code's personal settings file in a project, read on top of `settings.json`.
const CLAUDE_LOCAL_SETTINGS_PATH: &str = ".claude/settings.local.json";
/// Shared settings file in a project, which the oldest versions wrote to (cleanup only).
const CLAUDE_SHARED_SETTINGS_PATH: &str = ".claude/settings.json";
/// The user's own Claude Code settings, under their home folder.
const CLAUDE_USER_SETTINGS_PATH: &str = ".claude/settings.json";
/// Every Elodyne hook calls an endpoint under this path — how our own entries are recognized.
const ELODYNE_HOOK_MARKER: &str = "/api/v1/hooks/";
/// Hook events Elodyne installs now or did in older versions.
const HOOK_EVENTS: [&str; 3] = ["SessionStart", "PostToolUse", "SessionEnd"];
/// Name of Elodyne's MCP server entry in Claude Code configs.
const MCP_SERVER_NAME: &str = "elodyne";

// ---------------------------------------------------------------------------
// The global SessionStart hook
// ---------------------------------------------------------------------------

/// SessionStart runs only `command` hooks (not `http`), so the hook is one `curl` call — curl
/// ships with Windows 10+, macOS and Linux. It forwards Claude Code's event JSON on stdin and
/// prints the server's answer, already in Claude Code's hook output format. 127.0.0.1 and a
/// short connect timeout keep a stopped Elodyne from delaying Claude's start (Windows retries a
/// refused connection for ~2 s otherwise); the session then starts without the briefing.
///
/// `?terminal=$ELODYNE_TERMINAL` hands back the variable every Elodyne terminal sets, so the
/// server knows which terminal widget the conversation runs in. Outside an Elodyne terminal (VS
/// Code, another shell) it is empty — or, in a shell that does not expand it, literal text the
/// server ignores because it is not a valid key.
fn global_hook_command(port: u16) -> String {
    let env = crate::routes::terminal::TERMINAL_ENV;
    format!(
        "curl -sf --connect-timeout 0.3 --max-time 5 -X POST -H \"Content-Type: application/json\" \
         --data-binary @- \"http://127.0.0.1:{port}/api/v1/hooks/session-start?terminal=${env}\" || exit 0"
    )
}

fn global_hook_config(port: u16) -> Value {
    json!({ "hooks": { "SessionStart": [
        { "matcher": "", "hooks": [{ "type": "command", "command": global_hook_command(port) }] }
    ] } })
}

fn user_settings_path(home: &Path) -> PathBuf {
    home.join(CLAUDE_USER_SETTINGS_PATH)
}

/// Installs (or updates) the hook in the user's Claude Code settings, keeping everything else.
pub async fn install_global_hook(home: &Path, port: u16) -> Result<(), String> {
    let path = user_settings_path(home);
    let existing = read_json_object(&path).await?.unwrap_or_else(|| json!({}));
    let merged = merge_elodyne_hooks(existing, &global_hook_config(port))?;
    let content = serde_json::to_string_pretty(&merged).map_err(|e| e.to_string())?;
    write_atomic(&path, &content).await
}

/// Brings the hook an earlier version installed for this port up to date. Nothing is installed
/// for someone who never connected Claude Code, and a hook for another port (another Elodyne,
/// a test server) is left alone. Returns whether the settings were rewritten.
pub async fn refresh_global_hook(home: &Path, port: u16) -> bool {
    if global_hook_installed(home, port).await || !hook_installed_for_port(home, port).await {
        return false;
    }
    match install_global_hook(home, port).await {
        Ok(()) => {
            tracing::info!("the Claude Code hook was brought up to date");
            true
        }
        Err(e) => {
            tracing::warn!(error = %e, "could not bring the Claude Code hook up to date");
            false
        }
    }
}

/// True when the user's settings hold an Elodyne SessionStart hook for `port`, whatever its text.
async fn hook_installed_for_port(home: &Path, port: u16) -> bool {
    let Ok(Some(settings)) = read_json_object(&user_settings_path(home)).await else { return false };
    let ours = format!("127.0.0.1:{port}{ELODYNE_HOOK_MARKER}");
    settings.get("hooks").and_then(|h| h.get("SessionStart")).and_then(Value::as_array).is_some_and(|groups| {
        groups.iter().any(|g| {
            g.get("hooks").and_then(Value::as_array).is_some_and(|hooks| {
                hooks.iter().any(|h| h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(&ours)))
            })
        })
    })
}

/// True when the user's Claude Code settings hold exactly the current hook.
pub async fn global_hook_installed(home: &Path, port: u16) -> bool {
    let Ok(Some(settings)) = read_json_object(&user_settings_path(home)).await else { return false };
    let wanted = global_hook_command(port);
    settings.get("hooks").and_then(|h| h.get("SessionStart")).and_then(Value::as_array).is_some_and(|groups| {
        groups.iter().any(|g| {
            g.get("hooks").and_then(Value::as_array).is_some_and(|hooks| {
                hooks.iter().any(|h| h.get("command").and_then(Value::as_str) == Some(wanted.as_str()))
            })
        })
    })
}

// ---------------------------------------------------------------------------
// Cleaning what older versions installed in a project folder
// ---------------------------------------------------------------------------

/// What `clean_project_folder` changed, and what it left alone on purpose.
#[derive(Default)]
pub struct CleanResult {
    pub changed: Vec<String>,
    pub errors:  Vec<String>,
}

/// Removes the hooks older versions installed in a project folder. Harmless when there is
/// nothing to remove.
pub async fn clean_project_folder(base: &Path) -> CleanResult {
    let mut result = CleanResult::default();
    if !tokio::fs::metadata(base).await.is_ok_and(|m| m.is_dir()) {
        return result;
    }

    // A personal file that git tracks is the team's: never touch it.
    if !crate::git_reader::is_tracked(base, CLAUDE_LOCAL_SETTINGS_PATH).await {
        match remove_elodyne_entries(&base.join(CLAUDE_LOCAL_SETTINGS_PATH)).await {
            Ok(Some(note)) => result.changed.push(note),
            Ok(None) => {}
            Err(e) => result.errors.push(e),
        }
    }
    match remove_elodyne_entries(&base.join(CLAUDE_SHARED_SETTINGS_PATH)).await {
        Ok(Some(note)) => result.changed.push(note),
        Ok(None) => {}
        Err(e) => result.errors.push(e),
    }
    result
}

/// Removes Elodyne's hooks and MCP entry from a project's Claude settings file, and deletes the
/// file when nothing else is left in it. `Ok(None)` = nothing of ours was there.
async fn remove_elodyne_entries(path: &Path) -> Result<Option<String>, String> {
    let Some(mut settings) = read_json_object(path).await? else { return Ok(None) };
    let before = settings.clone();

    strip_elodyne_hooks(&mut settings);
    if let Some(obj) = settings.as_object_mut() {
        let servers_empty = obj.get_mut("mcpServers").and_then(Value::as_object_mut).is_some_and(|servers| {
            servers.remove(MCP_SERVER_NAME);
            servers.is_empty()
        });
        if servers_empty {
            obj.remove("mcpServers");
        }
    }

    if settings == before {
        return Ok(None);
    }
    if settings.as_object().is_some_and(serde_json::Map::is_empty) {
        tokio::fs::remove_file(path).await.map_err(|e| format!("remove {}: {e}", path.display()))?;
        return Ok(Some(format!("{} (removed: it only held Elodyne's old config)", path.display())));
    }
    let content = serde_json::to_string_pretty(&settings).unwrap_or_default();
    write_atomic(path, &content).await?;
    Ok(Some(format!("{} (Elodyne's old entries removed, the rest kept)", path.display())))
}

// ---------------------------------------------------------------------------
// Settings files (merge, never overwrite)
// ---------------------------------------------------------------------------

/// True when a hook group contains one of Elodyne's hook commands.
fn is_elodyne_hook_group(group: &Value) -> bool {
    group.get("hooks").and_then(Value::as_array).is_some_and(|hooks| {
        hooks.iter().any(|h| {
            h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(ELODYNE_HOOK_MARKER))
        })
    })
}

/// Removes Elodyne's hook groups from a Claude Code settings object, dropping event lists
/// and the `hooks` object if they end up empty. Everything else is left as is.
fn strip_elodyne_hooks(settings: &mut Value) {
    let Some(hooks) = settings.get_mut("hooks").and_then(Value::as_object_mut) else { return };
    for event in HOOK_EVENTS {
        if let Some(groups) = hooks.get_mut(event).and_then(Value::as_array_mut) {
            groups.retain(|g| !is_elodyne_hook_group(g));
            if groups.is_empty() {
                hooks.remove(event);
            }
        }
    }
    if hooks.is_empty() {
        if let Some(obj) = settings.as_object_mut() {
            obj.remove("hooks");
        }
    }
}

/// Merges Elodyne's hooks into existing settings: previous Elodyne entries are replaced,
/// every other key and hook is kept. Idempotent.
fn merge_elodyne_hooks(mut existing: Value, ours: &Value) -> Result<Value, String> {
    if !existing.is_object() {
        return Err("settings file is not a JSON object".to_string());
    }
    strip_elodyne_hooks(&mut existing);
    let target = existing
        .as_object_mut()
        .and_then(|o| o.entry("hooks").or_insert_with(|| json!({})).as_object_mut())
        .ok_or("\"hooks\" is not a JSON object")?;
    if let Some(our_hooks) = ours.get("hooks").and_then(Value::as_object) {
        for (event, groups) in our_hooks {
            let list = target.entry(event.clone()).or_insert_with(|| json!([]));
            let list = list.as_array_mut().ok_or(format!("hooks.{event} is not a list"))?;
            list.extend(groups.as_array().into_iter().flatten().cloned());
        }
    }
    Ok(existing)
}

/// Reads a JSON object file. `Ok(None)` when it doesn't exist; an error when it exists but
/// can't be read or isn't a JSON object — callers must then leave it untouched.
async fn read_json_object(path: &Path) -> Result<Option<Value>, String> {
    let raw = match tokio::fs::read_to_string(path).await {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("cannot read {}: {e}", path.display())),
    };
    if raw.trim().is_empty() {
        return Ok(Some(json!({})));
    }
    match serde_json::from_str::<Value>(&raw) {
        Ok(v) if v.is_object() => Ok(Some(v)),
        _ => Err(format!("{} is not a valid JSON object — left untouched", path.display())),
    }
}

/// Writes through a sibling temp file + rename, so an interrupted write never leaves a
/// half-written file behind.
async fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let mut tmp: PathBuf = path.to_path_buf();
    tmp.set_extension("elodyne-tmp");
    tokio::fs::write(&tmp, content).await.map_err(|e| format!("write {}: {e}", tmp.display()))?;
    tokio::fs::rename(&tmp, path).await.map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("replace {}: {e}", path.display())
    })
}

// ---------------------------------------------------------------------------
// What the session briefing reads
// ---------------------------------------------------------------------------

/// The project's active entities of one kind (lessons also include the global ones), newest first.
pub async fn active_entities(state: &crate::state::AppState, project_id: &str, kind: &str) -> Result<Vec<Entity>, MemoryError> {
    state.entities.list(EntityFilter {
        user_id:     state.user_id.clone(),
        project_id:  Some(project_id.to_string()),
        with_global: kind == "lesson",
        kind:        Some(kind.to_string()),
        status:      Some("active".to_string()),
        limit:       Some(50),
        ..Default::default()
    }).await
}

/// Why a decision was taken: its `rationale` (or `reason`) field, else its summary.
pub fn decision_reason(decision: &Entity) -> Option<String> {
    ["rationale", "reason"].iter()
        .find_map(|k| decision.fields.get(*k).and_then(|v| v.as_str()).map(str::to_string))
        .or_else(|| Some(decision.summary.clone()).filter(|s| !s.trim().is_empty()))
}

/// One line per item: the title, then its summary (or a decision's reason) when there is one.
pub fn memory_line(entity: &Entity) -> String {
    let detail = if entity.kind == "decision" {
        decision_reason(entity)
    } else {
        Some(entity.summary.clone()).filter(|s| !s.trim().is_empty())
    };
    match detail {
        Some(d) => format!("- {}: {}", entity.title, d),
        None    => format!("- {}", entity.title),
    }
}

/// The lesson groups, in the order they are shown: (subtype, heading).
pub const LESSON_GROUPS: [(&str, &str); 4] = [
    ("convention", "Conventions"),
    ("pattern",    "Patterns"),
    ("error_fix",  "Known errors"),
    ("gotcha",     "Gotchas"),
];

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    /// What an older version installed in a project: hooks for three events.
    fn old_project_hooks() -> Value {
        let group = |ep: &str| json!([{ "matcher": "", "hooks": [{ "type": "command",
            "command": format!("powershell ... http://localhost:3335/api/v1/hooks/{ep} ...") }] }]);
        json!({ "hooks": { "SessionStart": group("session-start"), "PostToolUse": group("post-tool-use"), "SessionEnd": group("session-end") } })
    }

    fn foreign_settings() -> Value {
        json!({
            "permissions": { "allow": ["Bash(npm test)"] },
            "hooks": { "PostToolUse": [{ "matcher": "Write", "hooks": [{ "type": "command", "command": "prettier --write" }] }] }
        })
    }

    async fn read(path: &Path) -> Value {
        serde_json::from_str(&tokio::fs::read_to_string(path).await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn the_global_hook_merges_into_the_users_settings_and_is_idempotent() {
        let home = TempDir::new().unwrap();
        let path = user_settings_path(home.path());
        write_atomic(&path, &foreign_settings().to_string()).await.unwrap();
        assert!(!global_hook_installed(home.path(), 3335).await);

        install_global_hook(home.path(), 3335).await.unwrap();
        install_global_hook(home.path(), 3335).await.unwrap();

        let merged = read(&path).await;
        assert_eq!(merged["permissions"], foreign_settings()["permissions"], "foreign keys kept");
        assert_eq!(merged["hooks"]["PostToolUse"], foreign_settings()["hooks"]["PostToolUse"], "the user's hooks kept");
        let start = merged["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(start.len(), 1, "exactly one Elodyne hook after two installs");
        let cmd = start[0]["hooks"][0]["command"].as_str().unwrap();
        assert!(cmd.starts_with("curl ") && cmd.ends_with("|| exit 0") && !cmd.contains("project_id"), "{cmd}");
        assert!(cmd.contains("http://127.0.0.1:3335/api/v1/hooks/session-start"));
        assert!(global_hook_installed(home.path(), 3335).await);
        assert!(!global_hook_installed(home.path(), 3399).await, "another port counts as not installed");
    }

    #[tokio::test]
    async fn the_hook_hands_back_the_terminal_the_session_runs_in() {
        let cmd = global_hook_command(3335);
        assert!(cmd.contains("session-start?terminal=$ELODYNE_TERMINAL\""), "{cmd}");
    }

    #[tokio::test]
    async fn an_older_hook_is_refreshed_for_its_own_port_only() {
        let home = TempDir::new().unwrap();
        let path = user_settings_path(home.path());

        // Never connected: nothing is installed for them.
        assert!(!refresh_global_hook(home.path(), 3335).await);
        assert!(!path.exists());

        // Connected by an earlier version: same endpoint, no terminal in the address.
        let mut old = foreign_settings();
        old["hooks"]["SessionStart"] = json!([{ "matcher": "", "hooks": [{ "type": "command",
            "command": "curl -sf -X POST --data-binary @- \"http://127.0.0.1:3335/api/v1/hooks/session-start\" || exit 0" }] }]);
        write_atomic(&path, &old.to_string()).await.unwrap();
        assert!(!global_hook_installed(home.path(), 3335).await);
        assert!(!refresh_global_hook(home.path(), 3399).await, "another Elodyne's hook is not ours to rewrite");
        assert!(refresh_global_hook(home.path(), 3335).await);
        assert!(global_hook_installed(home.path(), 3335).await);
        let merged = read(&path).await;
        assert_eq!(merged["hooks"]["PostToolUse"], foreign_settings()["hooks"]["PostToolUse"], "the user's hooks kept");
        assert_eq!(merged["hooks"]["SessionStart"].as_array().unwrap().len(), 1);

        // Already current: nothing is rewritten.
        assert!(!refresh_global_hook(home.path(), 3335).await);
    }

    #[tokio::test]
    async fn invalid_user_settings_are_left_untouched() {
        let home = TempDir::new().unwrap();
        let path = user_settings_path(home.path());
        write_atomic(&path, "{ not json").await.unwrap();
        assert!(install_global_hook(home.path(), 3335).await.is_err());
        assert_eq!(tokio::fs::read_to_string(&path).await.unwrap(), "{ not json");
    }

    #[tokio::test]
    async fn a_project_folder_loses_only_elodyne_entries() {
        let dir = TempDir::new().unwrap();
        let mut local = foreign_settings();
        local["hooks"]["SessionStart"] = old_project_hooks()["hooks"]["SessionStart"].clone();
        local["hooks"]["PostToolUse"].as_array_mut().unwrap()
            .extend(old_project_hooks()["hooks"]["PostToolUse"].as_array().unwrap().iter().cloned());
        let local_path = dir.path().join(CLAUDE_LOCAL_SETTINGS_PATH);
        write_atomic(&local_path, &local.to_string()).await.unwrap();

        let result = clean_project_folder(dir.path()).await;
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!(read(&local_path).await, foreign_settings(), "only Elodyne's entries removed");
        assert!(clean_project_folder(dir.path()).await.changed.is_empty(), "nothing left to do");
    }

    #[tokio::test]
    async fn a_settings_file_that_only_held_elodyne_is_removed() {
        let dir = TempDir::new().unwrap();
        let mut legacy = old_project_hooks();
        legacy["mcpServers"] = json!({ "elodyne": { "type": "sse", "url": "x" } });
        let shared = dir.path().join(CLAUDE_SHARED_SETTINGS_PATH);
        write_atomic(&shared, &legacy.to_string()).await.unwrap();

        clean_project_folder(dir.path()).await;
        assert!(!shared.exists());
    }

    /// Runs git in `dir` for a test; `None` when git isn't installed (the test is skipped).
    fn git_in(dir: &Path, args: &[&str]) -> Option<bool> {
        std::process::Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t.io"])
            .args(args).current_dir(dir).output().ok().map(|o| o.status.success())
    }

    #[tokio::test]
    async fn a_personal_settings_file_that_git_tracks_is_left_alone() {
        let dir = TempDir::new().unwrap();
        if git_in(dir.path(), &["init", "-q"]).is_none() {
            eprintln!("git not available: test skipped");
            return;
        }
        let mut team = foreign_settings();
        team["hooks"]["SessionStart"] = old_project_hooks()["hooks"]["SessionStart"].clone();
        let local = dir.path().join(CLAUDE_LOCAL_SETTINGS_PATH);
        write_atomic(&local, &team.to_string()).await.unwrap();
        assert_eq!(git_in(dir.path(), &["add", "-f", "."]), Some(true));
        assert_eq!(git_in(dir.path(), &["commit", "-q", "-m", "team settings"]), Some(true));
        let before = tokio::fs::read_to_string(&local).await.unwrap();

        let result = clean_project_folder(dir.path()).await;
        assert!(result.errors.is_empty() && result.changed.is_empty());
        assert_eq!(tokio::fs::read_to_string(&local).await.unwrap(), before, "the team's file is byte-identical");
    }
}
