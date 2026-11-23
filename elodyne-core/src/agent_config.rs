// Claude Code configuration generator.
//
// Connects a project folder to Elodyne without interfering with it:
//
// - Elodyne's hooks (/hooks/session-start, /hooks/post-tool-use, /hooks/session-end) go to
//   `.claude/settings.local.json` — Claude Code's personal, non-shared settings file — and
//   are MERGED into it: only Elodyne's own hook entries are replaced, everything else in the
//   file is kept. The project's shared `.claude/settings.json` is never written.
// - Older Elodyne versions wrote `.claude/settings.json`; only Elodyne's own entries are
//   removed from it (and the file deleted if nothing else was in it).
// - The personal file is excluded from git locally (`.git/info/exclude`), never via the
//   project's `.gitignore`.
// - A file that exists but isn't valid JSON is never overwritten: the user's data wins and
//   the setup reports an error instead. Writes are atomic (temp file + rename).
// - A personal file that git TRACKS is shared with the team (some projects commit theirs):
//   writing machine-specific hooks into it would end up in someone's commit, and
//   `.git/info/exclude` doesn't apply to tracked files. It is left alone and reported.

use std::path::{Path, PathBuf};

use elodyne_memory::{AgentLearning, KnowledgeNode, Project};
use serde_json::{json, Value};

/// Claude Code's personal settings file, read on top of `settings.json` and not shared.
const CLAUDE_LOCAL_SETTINGS_PATH: &str = ".claude/settings.local.json";
/// Shared settings file older Elodyne versions wrote to (cleanup only).
const CLAUDE_SHARED_SETTINGS_PATH: &str = ".claude/settings.json";
/// Local, non-committed git ignore list of a repository.
const GIT_EXCLUDE_PATH: &str = ".git/info/exclude";
/// Every Elodyne hook calls an endpoint under this path — how our own entries are recognized.
const ELODYNE_HOOK_MARKER: &str = "/api/v1/hooks/";
/// Hook events Elodyne installs.
const HOOK_EVENTS: [&str; 3] = ["SessionStart", "PostToolUse", "SessionEnd"];
/// Name of Elodyne's MCP server entry in Claude Code configs.
const MCP_SERVER_NAME: &str = "elodyne";

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

pub struct GeneratedFile {
    pub relative_path: String,
    pub content:       String,
}

pub struct SetupResult {
    pub generated:     Vec<GeneratedFile>,
    pub written:       Vec<String>,
    pub write_errors:  Vec<String>,
    /// Things deliberately not done, with the reason (not errors).
    pub skipped:       Vec<String>,
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Generate the Claude Code config for a project and, when `project.path` is set, install it
/// (merged, never overwriting anything that isn't Elodyne's).
pub async fn setup_agents(project: &Project, server_url: &str) -> SetupResult {
    let hooks = build_hook_config(project, server_url);
    let generated = vec![GeneratedFile {
        relative_path: CLAUDE_LOCAL_SETTINGS_PATH.to_string(),
        content:       serde_json::to_string_pretty(&hooks).unwrap_or_default(),
    }];

    let mut written:      Vec<String> = Vec::new();
    let mut write_errors: Vec<String> = Vec::new();
    let mut skipped:      Vec<String> = Vec::new();

    if let Some(base_path) = &project.path {
        let (w, e, s) = install_project_config(Path::new(base_path), &hooks).await;
        written.extend(w);
        write_errors.extend(e);
        skipped.extend(s);

        // Claude Code reads per-project MCP servers from its own ~/.claude.json, not from the
        // settings files, so register Elodyne there (merged, see `register_mcp_server`).
        match dirs::home_dir() {
            Some(home) => match register_mcp_server(&home.join(".claude.json"), base_path, server_url).await {
                Ok(())  => written.push("~/.claude.json (elodyne MCP registered)".to_string()),
                Err(e)  => write_errors.push(format!("~/.claude.json: {e}")),
            },
            None => write_errors.push("~/.claude.json: cannot determine home directory".to_string()),
        }
    }

    SetupResult { generated, written, write_errors, skipped }
}

/// Elodyne's hook configuration for Claude Code: `{ "hooks": { <event>: [group] } }`.
pub fn build_hook_config(project: &Project, server_url: &str) -> Value {
    let start_cmd = build_session_start_cmd(project, server_url);
    let tool_cmd  = build_post_tool_use_cmd(server_url);
    let end_cmd   = build_session_end_cmd(server_url);
    let group = |cmd: &str| json!([{ "matcher": "", "hooks": [{ "type": "command", "command": cmd }] }]);
    json!({
        "hooks": {
            "SessionStart": group(&start_cmd),
            "PostToolUse":  group(&tool_cmd),
            "SessionEnd":   group(&end_cmd),
        }
    })
}

/// How Claude helps keep the project map current. Sent at every session start and included in
/// the generated CLAUDE.md. Every rule here is a guard against a noisy or wrong map, and none
/// of them asks Claude to edit the project's own files — Elodyne keeps the map.
pub const PROJECT_MAP_RULES: &str = "Keeping the project map (part of normal work; nobody has to ask):
- Search before adding (knowledge_search, goal_list, module_list, review_list). Never duplicate.
- A decision made in conversation -> knowledge_save node_type=\"decision\" with properties.rationale, `author` (who decided; \"self\" for the user) and `modules`; then goal_link(goal, node_ids=[id]) if it serves a goal.
- Something real that nobody recorded (a feature, a component, a constraint) -> knowledge_save with `modules` and `links`.
- A problem or a pending item -> kanban_create_task, linked to the goal it blocks or serves.
- A commit whose meaning is unclear -> goal_link(goal, shas=[...]) only when you are confident.
- NOT sure where something belongs or what it means -> review_add (pass node_id and your best guess). Never guess it into the map: the user confirms in one click.
- Never edit the project's own documents or config to do any of this. If a document looks stale, say so (review_add); the user decides.";

/// Generate the CLAUDE.md context file for a project.
pub fn build_context_file(
    project:    &Project,
    learnings:  &[AgentLearning],
    decisions:  &[KnowledgeNode],
    server_url: &str,
) -> String {
    let slug = slugify(&project.name);

    let mut sections: Vec<String> = Vec::new();

    // Header
    let agent_label = "Claude Code";
    sections.push(format!(
        "# Elodyne Integration — {}\n\n\
         This project is connected to **Elodyne** (AI workspace at `{server_url}`).\n\
         Tools are available via MCP. The session-start hook injects project context automatically.",
        agent_label,
    ));

    // Project metadata
    let meta = format!("## Project\n- **Name**: {}\n- **project_id**: `{}`", sanitize_md(&project.name), project.id);
    sections.push(meta);

    // Learnings from agent sessions + active project decisions
    let learning_sections = format_learnings(learnings, decisions);
    if !learning_sections.is_empty() {
        sections.push(learning_sections);
    }

    // Session startup
    sections.push(format!(
        "## Session startup\n\n\
         1. `project_id` is `{}` — use it in kanban and canvas calls.\n\
         2. Pick a unique `agent_id` for this session (e.g. `claude-{slug}-XXXX`).\n\
         3. Call `kanban_next_task` with `project_id: \"{}\"` to pick up pending work.",
        project.id,
        project.id,
    ));

    // Task workflow
    sections.push(
        "## Task workflow\n\n\
         | Step | Action |\n\
         |------|--------|\n\
         | Pick up | `kanban_move_task(id, task_status: \"doing\")` |\n\
         | Finish   | `kanban_move_task(id, task_status: \"done\")` |\n\
         | Create   | `kanban_create_task(title, project_id, created_by_name: \"Claude\")` |\n\
         | Search knowledge | `knowledge_search(query)` |\n\
         | Save workflow | `knowledge_save(title, content, node_type: \"workflow\")` |\n\
         | **End of session** | `session_save(summary, agent_name)` — always call before finishing or before `/compact` |\n\
         | Resume session | `session_list(project_id)` — call at start to load prior context |"
            .to_string(),
    );

    sections.push(format!("## Project map

{PROJECT_MAP_RULES}"));

    // Visual feedback
    sections.push(format!(
        "## Visual feedback\n\n\
         For any operation > 2 seconds:\n\
         ```\n\
         canvas_send_event\n\
           event_type: \"agent.thinking\"\n\
           payload: {{ agent_name: \"{agent_label}\", thinking: true, project_id: \"{pid}\" }}\n\
         ```\n\
         Send `thinking: false` when done.",
        agent_label = agent_label,
        pid = project.id,
    ));

    sections.join("\n\n---\n\n")
}

// ---------------------------------------------------------------------------
// Hook config builders
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Hook command builders — one per event type
// ---------------------------------------------------------------------------

fn build_session_start_cmd(project: &Project, server_url: &str) -> String {
    #[cfg(windows)]
    {
        // Reads stdin (Claude Code sends {session_id, transcript_path}), merges project_id,
        // POSTs to session-start, and writes additionalContext to stdout for context injection.
        format!(
            "powershell -NonInteractive -Command \
             \"try{{$b=[Console]::In.ReadToEnd();\
             $d=if($b){{$b|ConvertFrom-Json}}else{{[pscustomobject]@{{}}}};\
             $d|Add-Member -NotePropertyName project_id -NotePropertyValue '{pid}' -Force;\
             $r=Invoke-RestMethod -Method POST \
             -Uri '{url}/api/v1/hooks/session-start' \
             -ContentType 'application/json' \
             -Body ($d|ConvertTo-Json -Compress) -TimeoutSec 5;\
             if($r.additionalContext){{Write-Output $r.additionalContext}}}}catch{{}}\"",
            pid = project.id,
            url = server_url,
        )
    }
    #[cfg(not(windows))]
    {
        // Reads stdin, merges project_id, POSTs, prints additionalContext to stdout.
        format!(
            "python3 -c \"import sys,json,urllib.request as u;\
             b=sys.stdin.buffer.read();\
             d=json.loads(b) if b else {{}};\
             d['project_id']='{pid}';\
             q=u.Request('{url}/api/v1/hooks/session-start',json.dumps(d).encode(),{{'Content-Type':'application/json'}});\
             r=json.loads(u.urlopen(q,timeout=5).read());\
             print(r.get('additionalContext') or '',end='')\" 2>/dev/null",
            pid = project.id,
            url = server_url,
        )
    }
}

fn build_post_tool_use_cmd(server_url: &str) -> String {
    #[cfg(windows)]
    {
        // Reads stdin (tool event JSON) and forwards it as-is to the endpoint.
        format!(
            "powershell -NonInteractive -Command \
             \"try{{$b=[Console]::In.ReadToEnd();\
             if($b){{Invoke-RestMethod -Method POST \
             -Uri '{url}/api/v1/hooks/post-tool-use' \
             -ContentType 'application/json' \
             -Body $b -TimeoutSec 5}}}}catch{{}}\"",
            url = server_url,
        )
    }
    #[cfg(not(windows))]
    {
        format!(
            "python3 -c \"import sys,urllib.request as u;\
             b=sys.stdin.buffer.read();\
             b and u.urlopen(u.Request('{url}/api/v1/hooks/post-tool-use',b,\
             {{'Content-Type':'application/json'}}),timeout=5)\" 2>/dev/null",
            url = server_url,
        )
    }
}

fn build_session_end_cmd(server_url: &str) -> String {
    #[cfg(windows)]
    {
        format!(
            "powershell -NonInteractive -Command \
             \"try{{$b=[Console]::In.ReadToEnd();\
             if($b){{Invoke-RestMethod -Method POST \
             -Uri '{url}/api/v1/hooks/session-end' \
             -ContentType 'application/json' \
             -Body $b -TimeoutSec 5}}}}catch{{}}\"",
            url = server_url,
        )
    }
    #[cfg(not(windows))]
    {
        format!(
            "python3 -c \"import sys,urllib.request as u;\
             b=sys.stdin.buffer.read();\
             b and u.urlopen(u.Request('{url}/api/v1/hooks/session-end',b,\
             {{'Content-Type':'application/json'}}),timeout=5)\" 2>/dev/null",
            url = server_url,
        )
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MAX_LEARNINGS_PER_CATEGORY: usize = 10;
const MAX_FORMAT_LEARNINGS_CHARS: usize = 20_000;

fn format_learnings(learnings: &[AgentLearning], decisions: &[KnowledgeNode]) -> String {
    let categories: &[(&str, &str)] = &[
        ("convention", "## Learned Conventions"),
        ("pattern",    "## Patterns"),
        ("error",      "## Known Errors"),
        ("gotcha",     "## Gotchas"),
    ];

    let mut sections: Vec<String> = Vec::new();

    for (cat, header) in categories {
        let group: Vec<_> = learnings.iter().filter(|l| l.category == *cat).collect();
        if group.is_empty() {
            continue;
        }
        let items: Vec<String> = group
            .iter()
            .take(MAX_LEARNINGS_PER_CATEGORY)
            .map(|l| format!("- {}", l.content))
            .collect();
        sections.push(format!("{header}\n\n{}", items.join("\n")));
    }

    if !decisions.is_empty() {
        let items: Vec<String> = decisions
            .iter()
            .take(MAX_LEARNINGS_PER_CATEGORY)
            .map(|d| match d.properties.get("rationale").and_then(|v| v.as_str()) {
                Some(rationale) => format!("- {}: {}", d.title, rationale),
                None            => format!("- {}", d.title),
            })
            .collect();
        sections.push(format!("## Key Decisions\n\n{}", items.join("\n")));
    }

    let out = sections.join("\n\n");
    if out.len() > MAX_FORMAT_LEARNINGS_CHARS {
        out.chars().take(MAX_FORMAT_LEARNINGS_CHARS).collect()
    } else {
        out
    }
}

fn sanitize_md(name: &str) -> String {
    name.replace('`', "'").replace('[', "(").replace(']', ")")
}

fn slugify(name: &str) -> String {
    let raw: String = name.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();

    // Collapse consecutive dashes and trim from ends.
    let mut result = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for c in raw.chars() {
        if c == '-' {
            if !prev_dash { result.push(c); }
            prev_dash = true;
        } else {
            result.push(c);
            prev_dash = false;
        }
    }
    result.trim_matches('-').to_string()
}

// ---------------------------------------------------------------------------
// Installing into the project (merge, never overwrite)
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

/// Installs Elodyne's Claude Code hooks into a project folder. Returns (written, errors,
/// skipped); `skipped` explains what was deliberately left alone.
async fn install_project_config(base: &Path, hooks: &Value) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut written = Vec::new();
    let mut errors = Vec::new();
    let mut skipped = Vec::new();

    match tokio::fs::metadata(base).await {
        Ok(meta) if meta.is_dir() => {}
        _ => {
            errors.push(format!("project path does not exist or is not a directory: '{}'", base.display()));
            return (written, errors, skipped);
        }
    }

    // A tracked personal file is the team's: leave it, and don't bother excluding it.
    let shared_with_team = crate::git_reader::is_tracked(base, CLAUDE_LOCAL_SETTINGS_PATH).await;

    // 1. Personal settings: merge our hooks in.
    let local = base.join(CLAUDE_LOCAL_SETTINGS_PATH);
    if shared_with_team {
        skipped.push(format!(
            "{CLAUDE_LOCAL_SETTINGS_PATH}: git tracks it (it is shared with the team), so Elodyne did not \
             modify it and the Claude Code hooks were NOT installed"
        ));
    } else {
        match read_json_object(&local).await {
            Err(e) => errors.push(e),
            Ok(existing) => match merge_elodyne_hooks(existing.unwrap_or_else(|| json!({})), hooks) {
                Err(e) => errors.push(format!("{CLAUDE_LOCAL_SETTINGS_PATH}: {e}")),
                Ok(merged) => {
                    let content = serde_json::to_string_pretty(&merged).unwrap_or_default();
                    match write_atomic(&local, &content).await {
                        Ok(()) => written.push(local.to_string_lossy().into_owned()),
                        Err(e) => errors.push(e),
                    }
                }
            },
        }
    }

    // 2. Shared settings written by older versions: remove only what was ours.
    match cleanup_legacy_shared_settings(&base.join(CLAUDE_SHARED_SETTINGS_PATH)).await {
        Ok(Some(note)) => written.push(note),
        Ok(None) => {}
        Err(e) => errors.push(e),
    }

    // 3. Keep the personal file out of commits — locally, not via the project's .gitignore.
    if !shared_with_team {
        match exclude_from_git(base).await {
            Ok(true) => written.push(base.join(GIT_EXCLUDE_PATH).to_string_lossy().into_owned()),
            Ok(false) => {}
            Err(e) => errors.push(e),
        }
    }

    (written, errors, skipped)
}

/// Removes Elodyne's hooks and MCP entry from a `.claude/settings.json` older versions
/// wrote. Deletes the file when nothing else is left in it. `Ok(None)` = nothing to do.
async fn cleanup_legacy_shared_settings(path: &Path) -> Result<Option<String>, String> {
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

/// Adds the personal settings file to `.git/info/exclude` when the folder is a git
/// repository and it isn't listed yet. Returns whether the file was changed.
async fn exclude_from_git(base: &Path) -> Result<bool, String> {
    let git_dir = base.join(".git");
    if !tokio::fs::metadata(&git_dir).await.is_ok_and(|m| m.is_dir()) {
        return Ok(false); // not a repo (or a worktree/submodule whose .git is a file)
    }
    let exclude = base.join(GIT_EXCLUDE_PATH);
    let current = match tokio::fs::read_to_string(&exclude).await {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("cannot read {}: {e}", exclude.display())),
    };
    if current.lines().any(|l| l.trim() == CLAUDE_LOCAL_SETTINGS_PATH) {
        return Ok(false);
    }
    let separator = if current.is_empty() || current.ends_with('\n') { "" } else { "\n" };
    let updated = format!("{current}{separator}# Elodyne: personal Claude Code settings\n{CLAUDE_LOCAL_SETTINGS_PATH}\n");
    write_atomic(&exclude, &updated).await?;
    Ok(true)
}

/// Registers Elodyne's MCP server in Claude Code's `~/.claude.json` under the project's
/// path key, keeping everything else. If the file exists but isn't valid JSON it is left
/// untouched and an error is returned — it holds the user's whole Claude Code config.
async fn register_mcp_server(claude_json: &Path, project_path: &str, server_url: &str) -> Result<(), String> {
    let mut config = read_json_object(claude_json).await?.unwrap_or_else(|| json!({}));

    // Claude Code keys projects by forward-slash paths, on Windows too.
    let key = project_path.replace('\\', "/");

    let projects = config
        .as_object_mut()
        .ok_or("not a JSON object")?
        .entry("projects")
        .or_insert_with(|| json!({}));
    let project_entry = projects
        .as_object_mut()
        .ok_or("\"projects\" is not an object")?
        .entry(key)
        .or_insert_with(|| json!({ "allowedTools": [], "mcpContextUris": [], "mcpServers": {}, "enabledMcpjsonServers": [], "disabledMcpjsonServers": [] }));
    project_entry
        .as_object_mut()
        .ok_or("project entry is not an object")?
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("\"mcpServers\" is not an object")?
        .insert(
            MCP_SERVER_NAME.to_string(),
            json!({ "type": "sse", "url": format!("{server_url}/api/v1/mcp/sse") }),
        );

    let updated = serde_json::to_string_pretty(&config).map_err(|e| format!("serialize error: {e}"))?;
    write_atomic(claude_json, &updated).await
}

#[cfg(test)]
mod install_tests {
    use super::*;
    use tempfile::TempDir;

    fn ours() -> Value {
        let group = |ep: &str| json!([{ "matcher": "", "hooks": [{ "type": "command",
            "command": format!("curl http://localhost:3335/api/v1/hooks/{ep}") }] }]);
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
    async fn merges_into_existing_local_settings_and_is_idempotent() {
        let dir = TempDir::new().unwrap();
        let local = dir.path().join(CLAUDE_LOCAL_SETTINGS_PATH);
        write_atomic(&local, &foreign_settings().to_string()).await.unwrap();

        let (_, errors, _) = install_project_config(dir.path(), &ours()).await;
        assert!(errors.is_empty(), "{errors:?}");
        install_project_config(dir.path(), &ours()).await;

        let merged = read(&local).await;
        assert_eq!(merged["permissions"], foreign_settings()["permissions"], "foreign keys kept");
        let post = merged["hooks"]["PostToolUse"].as_array().unwrap();
        assert_eq!(post.len(), 2, "user's hook kept + exactly one Elodyne hook after two runs");
        assert_eq!(post[0]["hooks"][0]["command"], "prettier --write");
        assert_eq!(merged["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
        assert!(!dir.path().join(CLAUDE_SHARED_SETTINGS_PATH).exists(), "shared settings never created");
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
        // The team committed its own settings.local.json (forced: many machines ignore it globally).
        let local = dir.path().join(CLAUDE_LOCAL_SETTINGS_PATH);
        write_atomic(&local, &foreign_settings().to_string()).await.unwrap();
        assert_eq!(git_in(dir.path(), &["add", "-f", "."]), Some(true));
        assert_eq!(git_in(dir.path(), &["commit", "-q", "-m", "team settings"]), Some(true));
        let before = tokio::fs::read_to_string(&local).await.unwrap();

        let (written, errors, skipped) = install_project_config(dir.path(), &ours()).await;

        assert!(errors.is_empty(), "{errors:?}");
        assert!(written.is_empty(), "nothing written: {written:?}");
        assert!(skipped.iter().any(|s| s.contains("git tracks it")), "{skipped:?}");
        assert_eq!(tokio::fs::read_to_string(&local).await.unwrap(), before, "the team's file is byte-identical");
        let exclude = tokio::fs::read_to_string(dir.path().join(GIT_EXCLUDE_PATH)).await.unwrap_or_default();
        assert!(!exclude.contains(CLAUDE_LOCAL_SETTINGS_PATH), "no pointless exclude entry");
        assert_eq!(git_in(dir.path(), &["diff", "--quiet"]), Some(true), "git sees no change");
    }

    #[tokio::test]
    async fn invalid_json_is_left_untouched() {
        let dir = TempDir::new().unwrap();
        let local = dir.path().join(CLAUDE_LOCAL_SETTINGS_PATH);
        write_atomic(&local, "{ not json").await.unwrap();

        let (written, errors, _) = install_project_config(dir.path(), &ours()).await;
        assert!(errors.iter().any(|e| e.contains("left untouched")), "{errors:?}");
        assert!(!written.iter().any(|w| w.ends_with("settings.local.json")));
        assert_eq!(tokio::fs::read_to_string(&local).await.unwrap(), "{ not json");
    }

    #[tokio::test]
    async fn legacy_shared_settings_lose_only_elodyne_entries() {
        let dir = TempDir::new().unwrap();
        // Shared file mixing the user's config with what an older Elodyne wrote.
        let mut shared = foreign_settings();
        shared["mcpServers"] = json!({ "elodyne": { "type": "sse", "url": "x" }, "other": { "type": "sse", "url": "y" } });
        shared["hooks"]["SessionStart"] = ours()["hooks"]["SessionStart"].clone();
        let shared_path = dir.path().join(CLAUDE_SHARED_SETTINGS_PATH);
        write_atomic(&shared_path, &shared.to_string()).await.unwrap();

        install_project_config(dir.path(), &ours()).await;

        let cleaned = read(&shared_path).await;
        assert_eq!(cleaned["permissions"], foreign_settings()["permissions"]);
        assert_eq!(cleaned["hooks"], foreign_settings()["hooks"], "user's hooks kept, ours removed");
        assert!(cleaned["mcpServers"].get("elodyne").is_none());
        assert!(cleaned["mcpServers"].get("other").is_some());
    }

    #[tokio::test]
    async fn legacy_shared_settings_with_only_elodyne_content_are_removed() {
        let dir = TempDir::new().unwrap();
        let mut legacy = ours();
        legacy["mcpServers"] = json!({ "elodyne": { "type": "sse", "url": "x" } });
        let shared_path = dir.path().join(CLAUDE_SHARED_SETTINGS_PATH);
        write_atomic(&shared_path, &legacy.to_string()).await.unwrap();

        install_project_config(dir.path(), &ours()).await;
        assert!(!shared_path.exists());
    }

    #[tokio::test]
    async fn git_exclude_is_appended_once_and_gitignore_is_never_touched() {
        let dir = TempDir::new().unwrap();
        tokio::fs::create_dir_all(dir.path().join(".git/info")).await.unwrap();
        tokio::fs::write(dir.path().join(".git/info/exclude"), "*.log").await.unwrap();

        install_project_config(dir.path(), &ours()).await;
        install_project_config(dir.path(), &ours()).await;

        let exclude = tokio::fs::read_to_string(dir.path().join(GIT_EXCLUDE_PATH)).await.unwrap();
        assert!(exclude.starts_with("*.log\n"), "existing rules kept");
        assert_eq!(exclude.matches(CLAUDE_LOCAL_SETTINGS_PATH).count(), 1);
        assert!(!dir.path().join(".gitignore").exists());
    }

    #[tokio::test]
    async fn claude_json_is_merged_and_never_clobbered() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join(".claude.json");

        tokio::fs::write(&path, r#"{"theme":"dark","projects":{"D:/other":{"mcpServers":{}}}}"#).await.unwrap();
        register_mcp_server(&path, r"D:\work\shop", "http://localhost:3335").await.unwrap();
        let cfg = read(&path).await;
        assert_eq!(cfg["theme"], "dark");
        assert!(cfg["projects"]["D:/other"].is_object());
        assert_eq!(cfg["projects"]["D:/work/shop"]["mcpServers"]["elodyne"]["url"], "http://localhost:3335/api/v1/mcp/sse");

        tokio::fs::write(&path, "{ broken").await.unwrap();
        assert!(register_mcp_server(&path, "D:/work/shop", "http://localhost:3335").await.is_err());
        assert_eq!(tokio::fs::read_to_string(&path).await.unwrap(), "{ broken", "left untouched");
    }
}
