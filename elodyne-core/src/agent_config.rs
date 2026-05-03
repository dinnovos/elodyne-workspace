// Agent configuration generator.
//
// Generates ready-to-use config files for Claude Code, Gemini CLI, and Codex CLI
// so any agent can connect to Elodyne with zero manual setup.
//
// Each agent gets:
//   - A hook config file (settings.json / hooks.json) that calls /hooks/session-start
//   - A context file (CLAUDE.md / GEMINI.md / codex.md / AGENTS.md) with project conventions
//
// Files are written to project.path when available.

use std::path::Path;

use elodyne_memory::{AgentLearning, Project};

// ---------------------------------------------------------------------------
// Agent variants
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Agent {
    Claude,
    Gemini,
    Codex,
}

impl Agent {
    pub fn from_str(s: &str) -> Option<Self> {
        match s.to_lowercase().as_str() {
            "claude" => Some(Self::Claude),
            "gemini" => Some(Self::Gemini),
            "codex"  => Some(Self::Codex),
            _        => None,
        }
    }

    pub fn all() -> &'static [Agent] {
        &[Agent::Claude, Agent::Gemini, Agent::Codex]
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Gemini => "gemini",
            Self::Codex  => "codex",
        }
    }

    /// Relative path of the hook/settings config file within the project root.
    pub fn hook_config_path(self) -> &'static str {
        match self {
            Self::Claude => ".claude/settings.json",
            Self::Gemini => ".gemini/settings.json",
            Self::Codex  => ".codex/hooks.json",
        }
    }

    /// Relative path of the context file (CLAUDE.md / GEMINI.md / codex.md).
    pub fn context_file_path(self) -> &'static str {
        match self {
            Self::Claude => "CLAUDE.md",
            Self::Gemini => "GEMINI.md",
            Self::Codex  => "codex.md",
        }
    }
}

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
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Generate all config files for the requested agents.
/// If `project.path` is set, also write them to disk.
pub async fn setup_agents(
    project:    &Project,
    learnings:  &[AgentLearning],
    agents:     &[Agent],
    server_url: &str,
) -> SetupResult {
    let mut generated: Vec<GeneratedFile> = Vec::new();

    for &agent in agents {
        generated.push(GeneratedFile {
            relative_path: agent.hook_config_path().to_string(),
            content:       build_hook_config(agent, project, server_url),
        });
        generated.push(GeneratedFile {
            relative_path: agent.context_file_path().to_string(),
            content:       build_context_file(agent, project, learnings, server_url),
        });
    }

    // Also generate AGENTS.md (universal format, used by Crush and others)
    if !agents.is_empty() {
        generated.push(GeneratedFile {
            relative_path: "AGENTS.md".to_string(),
            content:       build_agents_md(project, learnings, server_url),
        });
    }

    let mut written:      Vec<String> = Vec::new();
    let mut write_errors: Vec<String> = Vec::new();

    if let Some(base_path) = &project.path {
        for file in &generated {
            match write_file(base_path, &file.relative_path, &file.content).await {
                Ok(abs_path) => written.push(abs_path),
                Err(e)       => write_errors.push(format!("{}: {e}", file.relative_path)),
            }
        }

        // Register elodyne MCP server in ~/.claude.json so Claude Code picks it up
        // without requiring the user to run `claude mcp add` manually.
        if let Err(e) = register_in_claude_json(base_path, server_url).await {
            write_errors.push(format!("~/.claude.json: {e}"));
        } else {
            written.push("~/.claude.json (elodyne MCP registered)".to_string());
        }
    }

    SetupResult { generated, written, write_errors }
}

/// Generate the hook config for a single agent (returns JSON content as String).
pub fn build_hook_config(agent: Agent, project: &Project, server_url: &str) -> String {
    let start_cmd = build_session_start_cmd(project, server_url);
    let tool_cmd  = build_post_tool_use_cmd(server_url);
    let end_cmd   = build_session_end_cmd(server_url);

    match agent {
        Agent::Claude => build_claude_settings(server_url, &start_cmd, &tool_cmd, &end_cmd),
        Agent::Gemini => build_gemini_settings(server_url, &start_cmd, &tool_cmd, &end_cmd),
        Agent::Codex  => build_codex_hooks(&start_cmd, &tool_cmd, &end_cmd),
    }
}

/// Generate the context file (CLAUDE.md / GEMINI.md / codex.md) for a single agent.
pub fn build_context_file(
    agent:      Agent,
    project:    &Project,
    learnings:  &[AgentLearning],
    server_url: &str,
) -> String {
    let slug = slugify(&project.name);

    let mut sections: Vec<String> = Vec::new();

    // Header
    let agent_label = match agent {
        Agent::Claude => "Claude Code",
        Agent::Gemini => "Gemini CLI",
        Agent::Codex  => "Codex CLI",
    };
    sections.push(format!(
        "# Elodyne Integration — {}\n\n\
         This project is connected to **Elodyne** (AI workspace at `{server_url}`).\n\
         Tools are available via MCP. The session-start hook injects project context automatically.",
        agent_label,
    ));

    // Project metadata
    let mut meta = format!("## Project\n- **Name**: {}\n- **project_id**: `{}`", project.name, project.id);
    if let Some(stack) = &project.stack {
        meta.push_str(&format!("\n- **Stack**: {stack}"));
    }
    if let Some(desc) = &project.description {
        meta.push_str(&format!("\n- **Description**: {desc}"));
    }
    sections.push(meta);

    // Conventions from project field (authoritative)
    if let Some(conv) = &project.conventions {
        sections.push(format!("## Conventions\n\n{conv}"));
    }

    // Learnings from agent sessions
    let learning_sections = format_learnings(learnings, project.conventions.is_some());
    if !learning_sections.is_empty() {
        sections.push(learning_sections);
    }

    // Session startup
    sections.push(format!(
        "## Session startup\n\n\
         1. `project_id` is `{}` — use it in kanban and canvas calls.\n\
         2. Pick a unique `agent_id` for this session (e.g. `{agent_name}-{slug}-XXXX`).\n\
         3. Call `kanban_next_task` with `project_id: \"{}\"` to pick up pending work.",
        project.id,
        project.id,
        agent_name = agent.name(),
    ));

    // Task workflow
    sections.push(
        "## Task workflow\n\n\
         | Step | Action |\n\
         |------|--------|\n\
         | Pick up | `kanban_move_task(id, \"doing\")` |\n\
         | Finish   | `kanban_move_task(id, \"done\")` |\n\
         | Create   | `kanban_create_task(title, project_id)` |\n\
         | Search knowledge | `knowledge_search(query)` |\n\
         | Save workflow | `knowledge_save(title, content, node_type: \"workflow\")` |\n\
         | **End of session** | `session_save(summary, agent_name)` — always call before finishing or before `/compact` |\n\
         | Resume session | `session_list(project_id)` — call at start to load prior context |"
            .to_string(),
    );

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

fn build_claude_settings(server_url: &str, start_cmd: &str, tool_cmd: &str, end_cmd: &str) -> String {
    let esc_start = start_cmd.replace('"', "\\\"");
    let esc_tool  = tool_cmd.replace('"', "\\\"");
    let esc_end   = end_cmd.replace('"', "\\\"");
    format!(
        r#"{{
  "mcpServers": {{
    "elodyne": {{
      "type": "sse",
      "url": "{server_url}/api/v1/mcp/sse"
    }}
  }},
  "hooks": {{
    "SessionStart": [
      {{
        "matcher": "",
        "hooks": [
          {{
            "type": "command",
            "command": "{esc_start}"
          }}
        ]
      }}
    ],
    "PostToolUse": [
      {{
        "matcher": "",
        "hooks": [
          {{
            "type": "command",
            "command": "{esc_tool}"
          }}
        ]
      }}
    ],
    "SessionEnd": [
      {{
        "matcher": "",
        "hooks": [
          {{
            "type": "command",
            "command": "{esc_end}"
          }}
        ]
      }}
    ]
  }}
}}"#,
        server_url = server_url,
        esc_start  = esc_start,
        esc_tool   = esc_tool,
        esc_end    = esc_end,
    )
}

fn build_gemini_settings(server_url: &str, start_cmd: &str, tool_cmd: &str, end_cmd: &str) -> String {
    let esc_start = start_cmd.replace('"', "\\\"");
    let esc_tool  = tool_cmd.replace('"', "\\\"");
    let esc_end   = end_cmd.replace('"', "\\\"");
    format!(
        r#"{{
  "mcpServers": [
    {{
      "name": "elodyne",
      "transport": "sse",
      "url": "{server_url}/api/v1/mcp/sse"
    }}
  ],
  "hooks": {{
    "SessionStart": [
      {{
        "command": "{esc_start}"
      }}
    ],
    "PostToolUse": [
      {{
        "command": "{esc_tool}"
      }}
    ],
    "SessionEnd": [
      {{
        "command": "{esc_end}"
      }}
    ]
  }}
}}"#,
        server_url = server_url,
        esc_start  = esc_start,
        esc_tool   = esc_tool,
        esc_end    = esc_end,
    )
}

fn build_codex_hooks(start_cmd: &str, tool_cmd: &str, end_cmd: &str) -> String {
    let esc_start = start_cmd.replace('"', "\\\"");
    let esc_tool  = tool_cmd.replace('"', "\\\"");
    let esc_end   = end_cmd.replace('"', "\\\"");
    format!(
        r#"{{
  "hooks": [
    {{
      "event": "SessionStart",
      "command": "{esc_start}"
    }},
    {{
      "event": "PostToolUse",
      "command": "{esc_tool}"
    }},
    {{
      "event": "SessionEnd",
      "command": "{esc_end}"
    }}
  ]
}}"#,
        esc_start = esc_start,
        esc_tool  = esc_tool,
        esc_end   = esc_end,
    )
}

// ---------------------------------------------------------------------------
// AGENTS.md (universal format)
// ---------------------------------------------------------------------------

/// Public alias used by mcp.rs dispatch.
pub fn build_agents_md_pub(project: &Project, learnings: &[AgentLearning], server_url: &str) -> String {
    build_agents_md(project, learnings, server_url)
}

fn build_agents_md(project: &Project, learnings: &[AgentLearning], server_url: &str) -> String {
    let mut sections: Vec<String> = Vec::new();

    sections.push(format!(
        "# Agent Instructions — {}\n\n\
         Connected to **Elodyne** (AI workspace at `{server_url}`).\n\
         MCP tools available via SSE at `{server_url}/api/v1/mcp/sse`.",
        project.name,
        server_url = server_url,
    ));

    let mut meta = format!("## Project\n- **project_id**: `{}`", project.id);
    if let Some(stack) = &project.stack {
        meta.push_str(&format!("\n- **Stack**: {stack}"));
    }
    if let Some(desc) = &project.description {
        meta.push_str(&format!("\n- **Description**: {desc}"));
    }
    sections.push(meta);

    if let Some(conv) = &project.conventions {
        sections.push(format!("## Conventions\n\n{conv}"));
    }

    let learning_sections = format_learnings(learnings, project.conventions.is_some());
    if !learning_sections.is_empty() {
        sections.push(learning_sections);
    }

    sections.push(
        "## Tools\n\n\
         - `knowledge_search` — search project knowledge and workflows\n\
         - `kanban_next_task` — get next pending task\n\
         - `kanban_move_task` — update task status\n\
         - `learning_save` — persist new conventions discovered this session\n\
         - `canvas_send_event` — send visual feedback to the workspace"
            .to_string(),
    );

    sections.join("\n\n---\n\n")
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn format_learnings(learnings: &[AgentLearning], skip_conventions: bool) -> String {
    let categories: &[(&str, &str)] = &[
        ("convention", "## Learned Conventions"),
        ("pattern",    "## Patterns"),
        ("decision",   "## Key Decisions"),
        ("error",      "## Known Errors"),
        ("gotcha",     "## Gotchas"),
    ];

    let mut sections: Vec<String> = Vec::new();

    for (cat, header) in categories {
        if *cat == "convention" && skip_conventions {
            continue;
        }
        let group: Vec<_> = learnings.iter().filter(|l| l.category == *cat).collect();
        if group.is_empty() {
            continue;
        }
        let items: Vec<String> = group.iter().map(|l| format!("- {}", l.content)).collect();
        sections.push(format!("{header}\n\n{}", items.join("\n")));
    }

    sections.join("\n\n")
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

/// Register the Elodyne MCP server in `~/.claude.json` under the project's path key.
///
/// Claude Code stores per-project MCP servers in its own internal config rather than
/// reading them from `.claude/settings.json`. This function writes directly to that
/// config so the server appears immediately without requiring `claude mcp add`.
async fn register_in_claude_json(project_path: &str, server_url: &str) -> Result<(), String> {
    let home = dirs::home_dir()
        .ok_or_else(|| "cannot determine home directory".to_string())?;
    let claude_json_path = home.join(".claude.json");

    // Read existing config (or start with an empty object).
    let raw = match tokio::fs::read_to_string(&claude_json_path).await {
        Ok(s)  => s,
        Err(_) => "{}".to_string(),
    };
    let mut config: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or(serde_json::json!({}));

    // Normalize project path to forward slashes (Claude Code uses forward slashes on Windows too).
    let key = project_path.replace('\\', "/");

    // Ensure projects[key].mcpServers.elodyne is set.
    let projects = config
        .as_object_mut()
        .ok_or("~/.claude.json is not a JSON object")?
        .entry("projects")
        .or_insert(serde_json::json!({}));

    let project_entry = projects
        .as_object_mut()
        .ok_or("projects is not an object")?
        .entry(key)
        .or_insert(serde_json::json!({ "allowedTools": [], "mcpContextUris": [], "mcpServers": {}, "enabledMcpjsonServers": [], "disabledMcpjsonServers": [] }));

    let mcp_servers = project_entry
        .as_object_mut()
        .ok_or("project entry is not an object")?
        .entry("mcpServers")
        .or_insert(serde_json::json!({}));

    mcp_servers
        .as_object_mut()
        .ok_or("mcpServers is not an object")?
        .insert(
            "elodyne".to_string(),
            serde_json::json!({ "type": "sse", "url": format!("{server_url}/api/v1/mcp/sse") }),
        );

    let updated = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("serialize error: {e}"))?;

    tokio::fs::write(&claude_json_path, updated)
        .await
        .map_err(|e| format!("write error: {e}"))?;

    Ok(())
}

/// Write `content` to `{base_path}/{relative_path}`, creating parent dirs as needed.
/// Returns the absolute path written, or an error message.
async fn write_file(base_path: &str, relative_path: &str, content: &str) -> Result<String, String> {
    // Guard: base_path must exist and be a directory before we write anything.
    let base_meta = tokio::fs::metadata(base_path).await
        .map_err(|_| format!("project path does not exist or is not accessible: '{base_path}'"))?;
    if !base_meta.is_dir() {
        return Err(format!("project path is not a directory: '{base_path}'"));
    }

    // Guard: reject relative_path components that would escape the project root.
    if Path::new(relative_path).components().any(|c| c == std::path::Component::ParentDir) {
        return Err(format!("path traversal rejected: '{relative_path}' contains '..'"));
    }

    let abs = Path::new(base_path).join(relative_path);

    if let Some(parent) = abs.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("create_dir_all failed: {e}"))?;
    }

    tokio::fs::write(&abs, content)
        .await
        .map_err(|e| format!("write failed: {e}"))?;

    Ok(abs.to_string_lossy().into_owned())
}
