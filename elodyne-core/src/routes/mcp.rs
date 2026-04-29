// MCP tool registry and REST endpoints (debug/testing).
//
//   GET  /api/v1/mcp/tools   — list all tools in MCP format
//   POST /api/v1/mcp/call    — execute a tool by name
//
// Primary transport is SSE — see mcp_sse.rs.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Tool registry
// ---------------------------------------------------------------------------

struct ToolDef {
    name: &'static str,
    description: &'static str,
    schema_fn: fn() -> Value,
}

fn schema<T: schemars::JsonSchema>() -> Value {
    serde_json::to_value(schemars::schema_for!(T)).unwrap_or_default()
}

// Argument types — exist solely for JsonSchema generation, fields are not read directly.
#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SearchArgs {
    query: String,
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ReadArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SaveArgs {
    title: String,
    content: String,
    #[schemars(default)]
    node_type: Option<String>,
    #[schemars(default)]
    tags: Option<Vec<String>>,
    /// IDs of existing nodes to link this new node to.
    /// REQUIRED when node_type is "daily" — daily notes must be associated
    /// with at least one existing node (project, person, concept, etc.).
    /// Use knowledge_search first to find the right node IDs.
    #[schemars(default)]
    links: Option<Vec<String>>,
    /// REQUIRED: your AI model name. Use exactly: "Claude", "GPT-4o", "Gemini", or your actual model name.
    created_by_name: String,
    /// Brief sentence explaining why you created this node (shown as agent attribution).
    #[schemars(default)]
    agent_context: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct UpdateArgs {
    id: String,
    #[schemars(default)]
    title: Option<String>,
    #[schemars(default)]
    content: Option<String>,
    #[schemars(default)]
    tags: Option<Vec<String>>,
    #[schemars(default)]
    status: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LinkArgs {
    from_id: String,
    to_id: String,
    #[schemars(default)]
    relation: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct DeleteArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ListArgs {
    #[schemars(default)]
    node_type: Option<String>,
    #[schemars(default)]
    tag: Option<String>,
    #[schemars(default)]
    status: Option<String>,
    #[schemars(default)]
    title_contains: Option<String>,
    #[schemars(default)]
    limit: Option<u32>,
    #[schemars(default)]
    offset: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct EdgesArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct UnlinkArgs {
    id: String,
}

// ── Project arg structs (master entity) ──────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectListArgs {
    /// Filter by kind: "code", "personal", or "other". Omit for all kinds.
    #[schemars(default)]
    kind: Option<String>,
    /// Filter by status: "active" or "archived". Omit for all.
    #[schemars(default)]
    status: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectCreateArgs {
    name: String,
    /// Project type. Valid: "code" (filesystem-backed), "personal", "other".
    /// Defaults to "code".
    #[schemars(default)]
    kind: Option<String>,
    /// Hex color, e.g. "#6366f1". Defaults to indigo.
    #[schemars(default)]
    color: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// Absolute filesystem path. Required for kind="code" if you want
    /// path-based resolution (e.g. kanban_next_task or learning_save by path).
    #[schemars(default)]
    path: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectUpdateArgs {
    /// ID of the project to update.
    id: String,
    #[schemars(default)]
    name: Option<String>,
    #[schemars(default)]
    color: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// Set or clear the filesystem path. Pass null to clear.
    #[schemars(default)]
    path: Option<String>,
    /// Change kind: "code" | "personal" | "other".
    #[schemars(default)]
    kind: Option<String>,
    /// Change status: "active" | "archived".
    #[schemars(default)]
    status: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectDeleteArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectResolveArgs {
    /// Resolve by exact project ID (UUID).
    #[schemars(default)]
    project_id: Option<String>,
    /// Resolve by filesystem path (exact or prefix match).
    #[schemars(default)]
    project_path: Option<String>,
    /// Resolve by project name (case-insensitive exact match).
    #[schemars(default)]
    project_name: Option<String>,
}

// ── Kanban arg structs ──────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanListTasksArgs {
    /// Filter by project — provide one of: project_id, project_path, project_name.
    /// Omit all to list across every project.
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
    /// Filter by status: "todo", "doing", or "done".
    #[schemars(default)]
    status: Option<String>,
    /// Filter by priority: "low", "medium", or "high".
    #[schemars(default)]
    priority: Option<String>,
    /// Maximum number of tasks to return. Defaults to 50.
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanCreateTaskArgs {
    title: String,
    /// "todo" (default), "doing", or "done".
    #[schemars(default)]
    status: Option<String>,
    /// "low", "medium", or "high".
    #[schemars(default)]
    priority: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// ISO 8601 date string, e.g. "2025-12-31".
    #[schemars(default)]
    due_date: Option<String>,
    #[schemars(default)]
    project_id: Option<String>,
    /// Alternative project reference — agent's working directory (typical for code tasks).
    #[schemars(default)]
    project_path: Option<String>,
    /// Alternative project reference — human-readable name (case-insensitive).
    #[schemars(default)]
    project_name: Option<String>,
    /// REQUIRED: your AI model name. Use exactly: "Claude", "GPT-4o", "Gemini", or your actual model name.
    created_by_name: String,
    /// Brief sentence explaining why you created this task (shown as agent attribution).
    #[schemars(default)]
    agent_context: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanUpdateTaskArgs {
    id: String,
    #[schemars(default)]
    title: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// "todo", "doing", or "done".
    #[schemars(default)]
    status: Option<String>,
    /// "low", "medium", or "high". Pass null to clear.
    #[schemars(default)]
    priority: Option<String>,
    /// ISO 8601 date. Pass null to clear.
    #[schemars(default)]
    due_date: Option<String>,
    /// Move to a different project. Pass null to unassign.
    #[schemars(default)]
    project_id: Option<String>,
    /// Alternative project reference — path of the project to move the task to.
    #[schemars(default)]
    project_path: Option<String>,
    /// Alternative project reference — name of the project to move the task to.
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanMoveTaskArgs {
    id: String,
    /// "todo", "doing", or "done".
    status: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanDeleteTaskArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanGetTaskArgs {
    /// Task id returned by kanban_list_tasks or kanban_next_task.
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanNextTaskArgs {
    /// Project UUID — preferred when known.
    #[schemars(default)]
    project_id: Option<String>,
    /// Absolute filesystem path of the current working directory.
    /// Resolved via longest-prefix match against registered code projects.
    #[schemars(default)]
    project_path: Option<String>,
    /// Human-readable project name (case-insensitive). Fails if ambiguous.
    #[schemars(default)]
    project_name: Option<String>,
}

// ── Agent learnings arg structs ─────────────────────────────────────────────
//
// Project resolution rule (applies to every learning_* tool that accepts a
// project): provide EXACTLY ONE of project_id, project_path, project_name.
// Priority if multiple are present: id > path > name. If none provided and
// scope="project", returns MISSING_PROJECT_REF.

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LearningSaveArgs {
    /// The learning to save — a concrete, actionable statement (max 4096 chars).
    content: String,
    /// "convention" | "error" | "decision" | "pattern" | "gotcha"
    category: String,
    /// "global" (applies to all projects) or "project" (scoped to a project).
    /// Defaults to "global".
    #[schemars(default)]
    scope: Option<String>,
    /// Project UUID (preferred when known).
    #[schemars(default)]
    project_id: Option<String>,
    /// Absolute filesystem path (typical for code projects sent by Claude Code,
    /// Gemini CLI, etc.). Auto-creates a kind="code" project if no match.
    #[schemars(default)]
    project_path: Option<String>,
    /// Human-readable project name (case-insensitive). Fails if ambiguous.
    #[schemars(default)]
    project_name: Option<String>,
    /// Your agent name, e.g. "Claude", "Gemini", "Codex".
    agent_name: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LearningListArgs {
    /// "global" | "project" — omit to return both scopes.
    #[schemars(default)]
    scope: Option<String>,
    /// Project reference — provide one. When set with scope="project",
    /// returns project + global learnings together.
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
    /// Filter by category: "convention", "error", "decision", "pattern", "gotcha".
    #[schemars(default)]
    category: Option<String>,
    /// Maximum results to return. Defaults to 20, max 100.
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LearningSearchArgs {
    /// Full-text search query over learning content.
    query: String,
    /// Project reference — provide one to restrict to that project + global.
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
    /// Maximum results. Defaults to 10.
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LearningUpdateArgs {
    /// ID of the learning to update.
    id: String,
    /// New content for the learning. Omit to leave unchanged.
    #[schemars(default)]
    content: Option<String>,
    /// New category. Omit to leave unchanged.
    #[schemars(default)]
    category: Option<String>,
    /// New scope ("global" | "project"). Omit to leave unchanged.
    #[schemars(default)]
    scope: Option<String>,
    /// New project_id. Pass null to clear (e.g. when moving to scope="global").
    /// Omit to leave unchanged.
    #[schemars(default)]
    project_id: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct LearningDeleteArgs {
    /// ID of the learning to delete, as returned by learning_save or learning_list.
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasGetStateArgs {}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasSetLayoutArgs {
    /// Active theme: "dark", "light", or "jarvis". Omit to leave unchanged.
    #[schemars(default)]
    theme: Option<String>,
    /// Background: "none", "aurora", "jarvis", "nebula", "orb", "fire-orb". Omit to leave unchanged.
    #[schemars(default)]
    background: Option<String>,
    /// Complete desired widget list. If provided, widgets not in this list will be closed.
    /// Each widget: { type, pos?: [x,y], size?: [w,h], minimized?: bool, maximized?: bool, config?: {} }
    /// Widget types: chat, knowledge, sessions, kanban, settings, terminal, note.
    #[schemars(default)]
    widgets: Option<Vec<serde_json::Value>>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasSendEventArgs {
    /// Event type. Allowed values:
    /// "chat.inject"    — inject a message into the chat widget;
    /// "data.changed"   — tell widgets to refresh a resource;
    /// "agent.thinking" — show/hide a thinking indicator in the UI title bar;
    /// "agent.progress" — update a progress bar for a long-running operation.
    event_type: String,
    /// Payload depends on event_type:
    /// chat.inject    → { message: string, session_id?: string }
    /// data.changed   → { resource: "knowledge"|"kanban"|"learnings"|"projects"|"*" }
    /// agent.thinking → { agent_name: string, agent_id?: string, thinking: true|false, task?: string,
    ///                    project_id?: string, task_id?: string }
    /// agent.progress → { agent_name: string, agent_id?: string, operation_id?: string,
    ///                    label: string, current: integer, total: integer (>=1),
    ///                    project_id?: string, task_id?: string }
    ///                  Send current==total to mark the operation as complete.
    /// agent.activity → { agent_name: string, agent_id?: string, action: string, detail?: string,
    ///                    project_id?: string, task_id?: string }
    ///
    /// project_id and task_id are optional but strongly recommended: they allow Mission Control
    /// to display which project and task each agent is currently working on.
    /// Always call project_resolve at session start to obtain the project_id for the current directory.
    payload: serde_json::Value,
}

const TOOL_DEFS: &[ToolDef] = &[
    ToolDef {
        name: "knowledge_search",
        description: "Full-text search over the user's personal knowledge graph. \
                      Returns nodes ranked by relevance with id, title, type, tags and a content snippet. \
                      Always call this BEFORE knowledge_save (to avoid duplicates) and BEFORE \
                      knowledge_update (to find the node id). Limit defaults to 10, max 50.",
        schema_fn: || schema::<SearchArgs>(),
    },
    ToolDef {
        name: "knowledge_read",
        description: "Read the complete content of a single node by id or exact title. \
                      Use this after knowledge_search when you need the full text before updating \
                      or summarising. Returns title, content, type, status, tags, and timestamps.",
        schema_fn: || schema::<ReadArgs>(),
    },
    ToolDef {
        name: "knowledge_save",
        description: "Create a new node in the user's personal knowledge graph. \
                      Workflow: (1) call knowledge_search first — if a matching node exists, \
                      call knowledge_update instead. (2) Choose node_type carefully: \
                      'atomic' = single idea (default), 'concept' = abstract principle, \
                      'research' = findings/sources, 'project' = active project, \
                      'person' = real person, 'moc' = index/map of content, \
                      'daily' = journal entry for today. \
                      (3) For node_type 'daily' you MUST pass at least one existing node id in \
                      'links' — the request will be rejected otherwise. \
                      (4) After saving, call knowledge_link to connect the new node to related ones. \
                      (5) Always set created_by_name to your model name (e.g. 'Claude', 'GPT-4o', \
                      'Gemini') and agent_context to a brief sentence explaining why you created \
                      this node. Both are shown to the user as agent attribution.",
        schema_fn: || schema::<SaveArgs>(),
    },
    ToolDef {
        name: "knowledge_update",
        description: "Update title, content, tags, status, or type of an existing node. \
                      Workflow: (1) call knowledge_search to get the node id, \
                      (2) call knowledge_read to fetch current content so you can merge rather than \
                      overwrite, (3) call this with only the fields that need to change. \
                      Status values: 'active' (default), 'archived', 'draft'.",
        schema_fn: || schema::<UpdateArgs>(),
    },
    ToolDef {
        name: "knowledge_link",
        description: "Create a directed typed link between two nodes (from_id → to_id). \
                      Relation types: 'related' (default), 'supports', 'contradicts', \
                      'part_of', 'references', 'created_by'. \
                      Call this after knowledge_save to integrate the new node into the graph. \
                      Use knowledge_edges first if you are unsure whether a link already exists.",
        schema_fn: || schema::<LinkArgs>(),
    },
    ToolDef {
        name: "knowledge_delete",
        description: "Soft-archive a node — it is hidden from search but not permanently deleted. \
                      Use only when the user explicitly asks to forget, remove, or delete something \
                      from their memory. If the user just wants to update content, use knowledge_update.",
        schema_fn: || schema::<DeleteArgs>(),
    },
    ToolDef {
        name: "knowledge_list",
        description: "List nodes with optional filters: node_type, tag, status, title_contains. \
                      Use to browse, discover, or audit the graph when you do not have a specific \
                      search query. Defaults to status='active', limit=20.",
        schema_fn: || schema::<ListArgs>(),
    },
    ToolDef {
        name: "knowledge_edges",
        description: "Get all outgoing (→) and incoming (←) links of a node, including link ids. \
                      Use this before knowledge_link (to avoid duplicate links) and before \
                      knowledge_unlink (to find the link id to delete).",
        schema_fn: || schema::<EdgesArgs>(),
    },
    ToolDef {
        name: "knowledge_unlink",
        description: "Permanently delete a specific link by its link id. \
                      Call knowledge_edges first to list links and find the correct id. \
                      This cannot be undone — prefer knowledge_delete on a node only when \
                      the user explicitly asks to sever a connection.",
        schema_fn: || schema::<UnlinkArgs>(),
    },
    // ── Projects (master) ─────────────────────────────────────────────────────
    ToolDef {
        name: "project_list",
        description: "List all projects (kanban tasks, learnings, and notes are organized by project). \
                      Each project has: id, name, kind ('code'|'personal'|'other'), color, optional \
                      description and path, and status ('active'|'archived'). Filter by kind or status. \
                      Call this when discovering what projects exist before referencing one.",
        schema_fn: || schema::<ProjectListArgs>(),
    },
    ToolDef {
        name: "project_create",
        description: "Create a new project. \
                      kind: 'code' (filesystem-backed, requires `path` for path-based resolution), \
                      'personal' (life/study/work projects without a filesystem path), \
                      'other'. Defaults to 'code'. \
                      Color is hex (e.g. '#6366f1') and defaults to indigo.",
        schema_fn: || schema::<ProjectCreateArgs>(),
    },
    ToolDef {
        name: "project_update",
        description: "Update an existing project's name, color, description, path, kind, or status. \
                      Set status='archived' to hide it from default listings. \
                      Pass path=null to clear the filesystem binding (e.g. moving to kind='personal').",
        schema_fn: || schema::<ProjectUpdateArgs>(),
    },
    ToolDef {
        name: "project_delete",
        description: "Permanently delete a project. Tasks/learnings/notes belonging to it become \
                      orphaned (their project_id remains but no longer resolves). \
                      Prefer project_update with status='archived' when you only want to hide it.",
        schema_fn: || schema::<ProjectDeleteArgs>(),
    },
    ToolDef {
        name: "project_resolve",
        description: "Resolve a project reference (id, path, or name) to its canonical project_id. \
                      Useful when you know the filesystem path or name but need the UUID to pass \
                      to other tools. Returns the project_id and full project details. \
                      Provide exactly one of: project_id, project_path, or project_name.",
        schema_fn: || schema::<ProjectResolveArgs>(),
    },
    ToolDef {
        name: "project_get_claude_md",
        description: "Generate a ready-to-use CLAUDE.md for a project. \
                      The file instructs Claude Code on how to integrate with Elodyne: \
                      session startup, task management, and visual feedback via Mission Control. \
                      The project_id is pre-filled so no manual editing is needed. \
                      Call this once per project and save the output as CLAUDE.md in the project root. \
                      Provide exactly one of: project_id, project_path, or project_name.",
        schema_fn: || schema::<ProjectResolveArgs>(),
    },
    // ── Kanban tasks ──────────────────────────────────────────────────────────
    ToolDef {
        name: "kanban_list_tasks",
        description: "List Kanban tasks with optional filters: project_id, status (todo/doing/done), \
                      priority (low/medium/high). Returns id, title, status, priority, due_date, \
                      and project_id for each task. Defaults to limit 50. \
                      Use kanban_get_task to read the full description of a specific task.",
        schema_fn: || schema::<KanbanListTasksArgs>(),
    },
    ToolDef {
        name: "kanban_get_task",
        description: "Get the full details of a single Kanban task by id: title, description, \
                      status, priority, due_date, project_id, and timestamps. \
                      Use this after kanban_next_task or kanban_list_tasks when you need the \
                      complete task content (especially the description, which list views may truncate). \
                      Prefer kanban_list_tasks when you need multiple tasks at once.",
        schema_fn: || schema::<KanbanGetTaskArgs>(),
    },
    ToolDef {
        name: "kanban_create_task",
        description: "Create a new task in the Kanban board. Status defaults to 'todo'. \
                      Provide project_id to assign it to a project. \
                      Always set created_by_name to your model name (e.g. 'Claude', 'GPT-4o', \
                      'Gemini') and agent_context to a brief sentence explaining why you created \
                      this task. Both are shown to the user as agent attribution.",
        schema_fn: || schema::<KanbanCreateTaskArgs>(),
    },
    ToolDef {
        name: "kanban_update_task",
        description: "Update any field of an existing task: title, description, status, priority, \
                      due_date, or project assignment. Pass null to clear optional fields.",
        schema_fn: || schema::<KanbanUpdateTaskArgs>(),
    },
    ToolDef {
        name: "kanban_move_task",
        description: "Move a task to a different status column: 'todo', 'doing', or 'done'. \
                      The task is appended at the bottom of the target column.",
        schema_fn: || schema::<KanbanMoveTaskArgs>(),
    },
    ToolDef {
        name: "kanban_delete_task",
        description: "Permanently delete a task from the Kanban board.",
        schema_fn: || schema::<KanbanDeleteTaskArgs>(),
    },
    ToolDef {
        name: "kanban_next_task",
        description: "Find the next pending task to work on (status='todo', lowest position). \
                      Three modes: \
                      (1) pass project_id to target a specific project; \
                      (2) pass path (absolute working directory) to auto-resolve the project \
                      via longest-prefix match — ideal when the agent is working in a local repo; \
                      (3) omit both to get the first todo task across all projects. \
                      Returns id, title, priority, due date, and a short description excerpt. \
                      Call kanban_get_task with the returned id to read the full description. \
                      Returns a plain message if no pending tasks exist.",
        schema_fn: || schema::<KanbanNextTaskArgs>(),
    },
    // ── Agent learnings ───────────────────────────────────────────────────────
    ToolDef {
        name: "learning_save",
        description: "Save a technical learning about a project or globally. \
                      Use this to preserve important discoveries so they survive across sessions: \
                      conventions ('use real DB in tests, never mocks'), \
                      errors ('rusqlite panics when the DB file path has spaces'), \
                      decisions ('chose axum over actix for simpler state sharing'), \
                      patterns ('all route handlers return impl IntoResponse'), \
                      gotchas ('SurrealDB {id} syntax, not :id like Axum 0.7'). \
                      scope defaults to 'global'; set scope='project' and provide project_path \
                      for project-specific learnings. \
                      Always set agent_name to your model name (e.g. 'Claude', 'Gemini', 'Codex').",
        schema_fn: || schema::<LearningSaveArgs>(),
    },
    ToolDef {
        name: "learning_list",
        description: "List active learnings for a project or globally. \
                      When working in a project directory, pass scope='project' and project_path \
                      to get both project-specific learnings and global ones in a single call. \
                      Filter by category ('convention', 'error', 'decision', 'pattern', 'gotcha') \
                      to focus on what's relevant. \
                      Call this at the start of a session to load relevant context.",
        schema_fn: || schema::<LearningListArgs>(),
    },
    ToolDef {
        name: "learning_search",
        description: "Full-text search over learning content. \
                      Use this when you encounter an error or situation and want to know if \
                      a similar one was seen before. \
                      Example: query='rusqlite migration' when debugging a DB migration issue. \
                      When project_path is provided, searches within that project's learnings \
                      and global ones; otherwise searches all learnings.",
        schema_fn: || schema::<LearningSearchArgs>(),
    },
    ToolDef {
        name: "learning_update",
        description: "Update an existing learning's content, category, scope, or project_path. \
                      Use to fix mistakes (wrong category, outdated content) without losing the id. \
                      Pass project_path: null to clear the path when moving to scope='global'. \
                      Call learning_list first to find the id.",
        schema_fn: || schema::<LearningUpdateArgs>(),
    },
    ToolDef {
        name: "learning_delete",
        description: "Delete a learning by id. \
                      Use when a learning is outdated, wrong, or no longer applies. \
                      Call learning_list first to find the correct id.",
        schema_fn: || schema::<LearningDeleteArgs>(),
    },
    // ── Canvas ────────────────────────────────────────────────────────────────
    ToolDef {
        name: "canvas_get_state",
        description: "Read the current state of the user's desktop canvas: open widgets with \
                      their ids, types, positions (x, y), sizes (w, h), and window states, \
                      plus the active theme and background. \
                      Call this before canvas_set_layout to understand what is already open \
                      and avoid closing widgets the user is working with. \
                      Returns 'no_client_connected' if the desktop app is not running.",
        schema_fn: || schema::<CanvasGetStateArgs>(),
    },
    ToolDef {
        name: "canvas_set_layout",
        description: "Declaratively set the canvas layout. The desktop applies only the diff. \
                      Fields: 'theme' ('dark'|'light'|'jarvis'), \
                      'background' ('none'|'aurora'|'jarvis'|'nebula'|'orb'|'fire-orb'), \
                      'widgets' (complete desired widget list — widgets absent from the list are closed). \
                      Widget types: chat, knowledge, kanban, learnings, projects, sessions, settings, terminal, note. \
                      Each widget needs: type, x, y, w, h, window_state ('normal'|'minimized'|'maximized'). \
                      Omit 'widgets' to change only theme or background without touching open windows. \
                      Call canvas_get_state first to preserve widgets the user already has open.",
        schema_fn: || schema::<CanvasSetLayoutArgs>(),
    },
    ToolDef {
        name: "canvas_send_event",
        description: "Push a real-time event to the canvas without changing layout. \
                      Supported event_type values: \
                      (1) 'chat.inject' + payload { message, session_id? } — injects a message \
                      into the chat widget to proactively surface information to the user. \
                      (2) 'data.changed' + payload { resource } — tells widgets to refresh \
                      (resource = 'knowledge' | 'kanban' | 'learnings' | 'projects' | '*'). \
                      (3) 'agent.thinking' + payload { agent_name, agent_id?, thinking: true|false, \
                      task?, project_id?, task_id? } — \
                      signals the UI that you are processing a long operation. Send thinking=true \
                      at the start and thinking=false when done. The UI auto-clears after 30 s \
                      if no thinking=false is received. Use for operations taking more than ~2 s. \
                      Always set agent_name to your model name (e.g. 'Claude', 'Gemini'). \
                      (4) 'agent.progress' + payload { agent_name, agent_id?, operation_id?, \
                      label: string, current: integer, total: integer, project_id?, task_id? } — \
                      shows an animated progress bar in the activity feed. Send updates as the \
                      operation advances. Send current==total to mark completion (bar disappears \
                      and a completion entry is added to the feed). Use agent_id consistently \
                      across thinking and progress events for the same agent session. \
                      IMPORTANT: always include project_id (from project_resolve) and task_id when \
                      working on a specific task — this powers the Mission Control widget.",
        schema_fn: || schema::<CanvasSendEventArgs>(),
    },
];

// ---------------------------------------------------------------------------
// Shared helpers (used by REST and SSE transports)
// ---------------------------------------------------------------------------

pub fn tools_list_value() -> Value {
    let tools: Vec<Value> = TOOL_DEFS
        .iter()
        .map(|t| json!({
            "name": t.name,
            "description": t.description,
            "inputSchema": (t.schema_fn)(),
        }))
        .collect();
    json!({ "tools": tools })
}

const KNOWLEDGE_WRITE_TOOLS: &[&str] = &[
    "knowledge_save", "knowledge_update", "knowledge_link",
    "knowledge_delete", "knowledge_unlink",
];

const KANBAN_WRITE_TOOLS: &[&str] = &[
    "kanban_create_task", "kanban_update_task", "kanban_move_task", "kanban_delete_task",
];

const PROJECT_WRITE_TOOLS: &[&str] = &[
    "project_create", "project_update", "project_delete",
];

const LEARNING_WRITE_TOOLS: &[&str] = &[
    "learning_save", "learning_update", "learning_delete",
];

/// Map a write-tool name to its canvas resource key, if any.
fn tool_resource(name: &str) -> Option<&'static str> {
    if KNOWLEDGE_WRITE_TOOLS.contains(&name) { return Some("knowledge"); }
    if PROJECT_WRITE_TOOLS.contains(&name)   { return Some("projects"); }
    if KANBAN_WRITE_TOOLS.contains(&name)    { return Some("kanban"); }
    if LEARNING_WRITE_TOOLS.contains(&name)  { return Some("learnings"); }
    None
}

pub async fn execute_tool_call(
    state: &AppState,
    name: &str,
    args: Value,
) -> Result<String, String> {
    // Capture agent_name *before* dispatch — the dispatch consumes args by value.
    // Accept both "agent_name" (learning_save) and "created_by_name" (knowledge_save,
    // kanban_create_task) so activity events fire for all write tools uniformly.
    const MAX_AGENT_NAME_LEN: usize = 64;
    let agent_name: Option<String> = args
        .get("agent_name")
        .or_else(|| args.get("created_by_name"))
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(MAX_AGENT_NAME_LEN).collect());

    let result = dispatch(name, args, state).await;

    if result.is_ok() {
        if let Some(resource) = tool_resource(name) {
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, resource);

            // Surface a discreet toast only for MCP-driven mutations made by an agent.
            // REST writes (from the user's own UI) skip this branch — they don't go
            // through execute_tool_call.
            if let Some(agent) = agent_name.as_deref() {
                crate::routes::canvas::broadcast_agent_activity(
                    &state.canvas_channel,
                    agent,
                    name,
                    None,
                );
            }
        }
    }
    result
}

// ---------------------------------------------------------------------------
// GET /api/v1/mcp/tools
// ---------------------------------------------------------------------------

pub async fn list_tools() -> Json<Value> {
    Json(tools_list_value())
}

// ---------------------------------------------------------------------------
// POST /api/v1/mcp/call
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct McpCallRequest {
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Serialize)]
pub struct McpCallResponse {
    pub content: Vec<McpContent>,
    #[serde(rename = "isError")]
    pub is_error: bool,
}

#[derive(Debug, Serialize)]
pub struct McpContent {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub text: String,
}

impl McpCallResponse {
    fn ok(text: String) -> Self {
        Self { content: vec![McpContent { kind: "text", text }], is_error: false }
    }
    fn err(text: String) -> Self {
        Self { content: vec![McpContent { kind: "text", text }], is_error: true }
    }
}

pub async fn call_tool(
    State(state): State<AppState>,
    Json(req): Json<McpCallRequest>,
) -> Result<Json<McpCallResponse>, (StatusCode, Json<Value>)> {
    match execute_tool_call(&state, &req.name, req.arguments).await {
        Ok(text) => Ok(Json(McpCallResponse::ok(text))),
        Err(e) => Ok(Json(McpCallResponse::err(e))),
    }
}

// ---------------------------------------------------------------------------
// Tool dispatch
// ---------------------------------------------------------------------------

/// Resolve {project_id, project_path, project_name} from MCP args. Returns
/// `Ok(None)` when none of the three are present (caller decides what that means).
async fn resolve_project_arg(
    args:  &Value,
    state: &AppState,
) -> Result<Option<String>, String> {
    let id   = args.get("project_id").and_then(|v| v.as_str());
    let path = args.get("project_path").and_then(|v| v.as_str());
    let name = args.get("project_name").and_then(|v| v.as_str());

    let r = match crate::routes::projects::project_ref_from(id, path, name) {
        Some(r) => r,
        None    => return Ok(None),
    };

    state.projects.resolve(r, &state.user_id).await
        .map(Some)
        .map_err(format_resolve_error)
}

/// Same as `resolve_project_arg` but auto-creates a kind=code project when
/// the input is a path that matches no row. Used by tools where path-based
/// resolution is the common path (learning_save, kanban_create_task).
///
/// Returns `(project_id, project_was_created)` so callers can broadcast
/// a `projects` data-changed event when a new project row was inserted.
async fn resolve_project_arg_or_auto_create(
    args:  &Value,
    state: &AppState,
) -> Result<Option<(String, bool)>, String> {
    let id   = args.get("project_id").and_then(|v| v.as_str());
    let path = args.get("project_path").and_then(|v| v.as_str());
    let name = args.get("project_name").and_then(|v| v.as_str());

    let r = match crate::routes::projects::project_ref_from(id, path, name) {
        Some(r) => r,
        None    => return Ok(None),
    };

    state.projects.resolve_or_auto_create(r, &state.user_id).await
        .map(Some)
        .map_err(format_resolve_error)
}

/// Format a ResolveError as a multi-line string suitable for an MCP tool's
/// text response. The format is intentionally machine-friendly so the LLM
/// reading it can parse the candidates and retry.
fn format_resolve_error(e: elodyne_memory::ResolveError) -> String {
    use elodyne_memory::ResolveError::*;
    match e {
        Missing => "MISSING_PROJECT_REF: provide project_id, project_path or project_name. \
                    Discover projects with project_list.".to_string(),
        NotFound { kind, value } => format!(
            "PROJECT_NOT_FOUND: no project found for {kind} '{value}'. \
             Use project_list or project_create."
        ),
        Ambiguous { value, candidates } => {
            let lines: Vec<String> = candidates.iter().map(|c| {
                let path_str = c.path.as_deref().map(|p| format!(", path: {p}")).unwrap_or_default();
                format!("  - id: {} (name: '{}', kind: {}{})", c.id, c.name, c.kind, path_str)
            }).collect();
            format!(
                "AMBIGUOUS_PROJECT_NAME: '{value}' matches {} projects:\n{}\n\
                 Retry with project_id from the list above.",
                candidates.len(), lines.join("\n")
            )
        }
        Invalid(msg) => format!("INVALID_PROJECT_REF: {msg}"),
        Storage(msg) => msg,
    }
}

async fn dispatch(
    name: &str,
    args: Value,
    state: &AppState,
) -> Result<String, String> {
    let store = &state.store;
    let user_id = &state.user_id;

    fn get<T: serde::de::DeserializeOwned>(v: &Value, key: &str) -> Option<T> {
        serde_json::from_value(v.get(key)?.clone()).ok()
    }

    match name {
        "knowledge_search" => {
            let query: String = get(&args, "query").ok_or("missing 'query'")?;
            let limit: usize = get::<u32>(&args, "limit").unwrap_or(10) as usize;
            let hits = store.search_text(&query, user_id, limit).await.map_err(|e| e.to_string())?;
            if hits.is_empty() {
                return Ok("No results found.".to_string());
            }
            let lines: Vec<String> = hits.iter().map(|h| {
                format!("- [{}] {} (score: {:.2})", h.node.id, h.node.title, h.score)
            }).collect();
            Ok(format!("Found {} result(s):\n{}", hits.len(), lines.join("\n")))
        }

        "knowledge_read" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.get_node(&id).await.map_err(|e| e.to_string())? {
                None => Err(format!("node '{id}' not found")),
                Some(node) => {
                    let tags = if node.tags.is_empty() { "none".to_string() } else { node.tags.join(", ") };
                    Ok(format!(
                        "# {}\n\nType: {:?} | Status: {} | Tags: {}\n\n{}",
                        node.title, node.node_type, node.status, tags, node.content
                    ))
                }
            }
        }

        "knowledge_save" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let content: String = get(&args, "content").ok_or("missing 'content'")?;
            let node_type_str: String = get(&args, "node_type").unwrap_or_else(|| "atomic".to_string());
            let tags: Vec<String> = get(&args, "tags").unwrap_or_default();
            let links: Vec<String> = get(&args, "links").unwrap_or_default();
            let created_by_name: Option<String> = get(&args, "created_by_name");
            let agent_context: Option<String> = get(&args, "agent_context");

            let node_type = elodyne_memory::NodeType::try_from(node_type_str.as_str())
                .map_err(|e| e.to_string())?;

            if node_type == elodyne_memory::NodeType::Daily && links.is_empty() {
                return Err(
                    "daily notes must be linked to at least one existing node. \
                     Use knowledge_search to find a relevant node (project, person, concept, etc.) \
                     and include its id in the 'links' field.".to_string()
                );
            }

            let new_node = elodyne_memory::NewKnowledgeNode {
                title: title.clone(),
                content,
                node_type,
                tags,
                aliases: vec![],
                properties: serde_json::Value::Object(Default::default()),
                embedding: None,
                user_id: user_id.to_string(),
                created_by: Some("agent".to_string()),
                created_by_name,
                agent_context,
            };
            let node = store.create_node(new_node).await.map_err(|e| e.to_string())?;

            let mut linked = 0usize;
            for to_id in &links {
                if store.create_link(&node.id, to_id, elodyne_memory::RelationType::Related, None)
                    .await.is_ok()
                {
                    linked += 1;
                }
            }

            if linked > 0 {
                Ok(format!("Saved: '{}' (id: {}) — linked to {} node(s)", node.title, node.id, linked))
            } else {
                Ok(format!("Saved: '{}' (id: {})", node.title, node.id))
            }
        }

        "knowledge_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let patch = elodyne_memory::NodePatch {
                title: get(&args, "title"),
                content: get(&args, "content"),
                node_type: get(&args, "node_type"),
                status: get(&args, "status"),
                tags: get(&args, "tags"),
                aliases: None,
                properties: None,
                embedding: None,
            };
            let node = store.update_node(&id, patch).await.map_err(|e| e.to_string())?;
            Ok(format!("Updated: '{}' (id: {})", node.title, node.id))
        }

        "knowledge_link" => {
            let from_id: String = get(&args, "from_id").ok_or("missing 'from_id'")?;
            let to_id: String = get(&args, "to_id").ok_or("missing 'to_id'")?;
            let rel_str: String = get(&args, "relation").unwrap_or_else(|| "related".to_string());
            let relation = elodyne_memory::RelationType::try_from(rel_str.as_str())
                .map_err(|e| e.to_string())?;
            let link = store.create_link(&from_id, &to_id, relation, None)
                .await.map_err(|e| e.to_string())?;
            Ok(format!("Linked {} → {} (id: {})", from_id, to_id, link.id))
        }

        "knowledge_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.archive_node(&id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Archived node '{id}'")),
                false => Err(format!("node '{id}' not found")),
            }
        }

        "knowledge_list" => {
            let filter = elodyne_memory::NodeFilter {
                user_id: Some(user_id.to_string()),
                node_type: get(&args, "node_type"),
                tag: get(&args, "tag"),
                status: get(&args, "status").or(Some("active".to_string())),
                title_contains: get(&args, "title_contains"),
                limit: get::<u32>(&args, "limit").map(|v| v as usize).or(Some(20)),
                offset: get::<u32>(&args, "offset").map(|v| v as usize),
            };
            let nodes = store.list_nodes(filter).await.map_err(|e| e.to_string())?;
            if nodes.is_empty() {
                return Ok("No nodes found.".to_string());
            }
            let lines: Vec<String> = nodes.iter().map(|n| {
                let tags = if n.tags.is_empty() { String::new() } else { format!(" [{}]", n.tags.join(", ")) };
                format!("- [{}] {}{}", n.id, n.title, tags)
            }).collect();
            Ok(format!("{} node(s):\n{}", nodes.len(), lines.join("\n")))
        }

        "knowledge_edges" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let (edges, backlinks) = tokio::try_join!(
                store.get_edges(&id),
                store.get_backlinks(&id),
            ).map_err(|e| e.to_string())?;
            let mut lines = Vec::new();
            for e in &edges {
                lines.push(format!("→ {} ({}) [{}]", e.to_id, e.relation_type, e.id));
            }
            for b in &backlinks {
                lines.push(format!("← {} ({}) [{}]", b.from_id, b.relation_type, b.id));
            }
            if lines.is_empty() {
                Ok(format!("Node '{id}' has no links."))
            } else {
                Ok(format!("Links for '{id}':\n{}", lines.join("\n")))
            }
        }

        "knowledge_unlink" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.delete_link(&id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Deleted link '{id}'")),
                false => Err(format!("link '{id}' not found")),
            }
        }

        "learning_save" => {
            let content:    String = get(&args, "content").ok_or("missing 'content'")?;
            let category:   String = get(&args, "category").ok_or("missing 'category'")?;
            let scope:      String = get(&args, "scope").unwrap_or_else(|| "global".to_string());
            let agent_name: String = get(&args, "agent_name").ok_or("missing 'agent_name'")?;

            let (project_id, project_created) = if scope == "project" {
                match resolve_project_arg_or_auto_create(&args, state).await? {
                    None => return Err(
                        "MISSING_PROJECT_REF: provide project_id, project_path or project_name \
                         when scope='project'.".into()
                    ),
                    Some((id, created)) => (Some(id), created),
                }
            } else {
                (None, false)
            };

            if project_created {
                crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "projects");
            }

            let learning = state.learnings.save(elodyne_memory::NewAgentLearning {
                user_id: user_id.to_string(),
                content,
                category,
                scope,
                project_id,
                agent_name,
            }).await.map_err(|e| e.to_string())?;

            Ok(format!("Learning saved (id: {})", learning.id))
        }

        "learning_list" => {
            let scope:    Option<String> = get(&args, "scope");
            let category: Option<String> = get(&args, "category");
            let limit:    Option<usize>  = get::<u32>(&args, "limit").map(|v| v as usize);

            // Resolve project ref (if any). For learning_list we DO NOT auto-create
            // — auto-create on a list call would create projects from typo-ed paths.
            let project_id = resolve_project_arg(&args, state).await?;

            let items = state.learnings.list(elodyne_memory::LearningFilter {
                user_id: user_id.to_string(),
                scope,
                project_id,
                category,
                limit,
            }).await.map_err(|e| e.to_string())?;

            if items.is_empty() {
                return Ok("No learnings found.".to_string());
            }

            let lines: Vec<String> = items.iter().map(|l| {
                let proj = l.project_id.as_deref()
                    .map(|p| format!(" proj:{p}"))
                    .unwrap_or_default();
                format!("- [{}] ({}/{}{}) {}", l.id, l.scope, l.category, proj, l.content)
            }).collect();

            Ok(format!("{} learning(s):\n{}", items.len(), lines.join("\n")))
        }

        "learning_search" => {
            let query: String = get(&args, "query").ok_or("missing 'query'")?;
            let limit: usize  = get::<u32>(&args, "limit").unwrap_or(10) as usize;

            let project_id = resolve_project_arg(&args, state).await?;

            let items = state.learnings.search(
                user_id,
                &query,
                project_id.as_deref(),
                limit,
            ).await.map_err(|e| e.to_string())?;

            if items.is_empty() {
                return Ok(format!("No learnings found matching '{query}'."));
            }

            let lines: Vec<String> = items.iter().map(|l| {
                format!("- [{}] ({}/{}) {}", l.id, l.scope, l.category, l.content)
            }).collect();

            Ok(format!("{} result(s) for '{query}':\n{}", items.len(), lines.join("\n")))
        }

        "learning_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;

            // Tri-state for project_id: missing = leave, null = clear, value = set.
            let project_id: Option<Option<String>> = match args.get("project_id") {
                None                   => None,
                Some(Value::Null)      => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                _                      => return Err("'project_id' must be a string or null".into()),
            };

            let patch = elodyne_memory::PatchAgentLearning {
                content:    get(&args, "content"),
                category:   get(&args, "category"),
                scope:      get(&args, "scope"),
                project_id,
            };

            match state.learnings.update(&id, patch).await.map_err(|e| e.to_string())? {
                Some(l) => Ok(format!("Updated learning '{}' ({}/{})", l.id, l.scope, l.category)),
                None    => Err(format!("learning '{id}' not found")),
            }
        }

        "learning_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.learnings.delete(&id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Deleted learning '{id}'")),
                false => Err(format!("learning '{id}' not found")),
            }
        }

        "canvas_get_state" => {
            let guard = state.canvas_state.lock().await;
            match guard.as_ref() {
                Some(canvas) => Ok(serde_json::to_string_pretty(canvas).unwrap_or_default()),
                None => Ok("No desktop client connected.".to_string()),
            }
        }

        "canvas_set_layout" => {
            *state.pending_layout.lock().await = Some(args.clone());
            let msg = json!({ "type": "set_layout", "layout": args }).to_string();
            let clients = state.canvas_channel.send(msg).unwrap_or(0);
            if clients == 0 {
                Ok("Layout saved. No desktop client connected — will apply when it connects.".to_string())
            } else {
                Ok(format!("Layout sent to {clients} client(s)."))
            }
        }

        "canvas_send_event" => {
            let event_type: String = get(&args, "event_type").ok_or("missing 'event_type'")?;
            let raw_payload = args.get("payload").cloned().unwrap_or(Value::Null);
            // Normalize: agents sometimes serialize the payload as a JSON string instead of
            // an object. Parse it so the frontend always receives a proper JSON object.
            let payload = if let Value::String(s) = &raw_payload {
                serde_json::from_str(s).unwrap_or(raw_payload)
            } else {
                raw_payload
            };
            let msg = json!({ "type": "event", "event_type": event_type, "payload": payload }).to_string();
            let clients = state.canvas_channel.send(msg).unwrap_or(0);
            if clients == 0 {
                Err("No desktop client connected.".to_string())
            } else {
                Ok(format!("Event '{event_type}' sent to {clients} client(s)."))
            }
        }

        // ── Projects (master) ──────────────────────────────────────────────────

        "project_list" => {
            let kind: Option<String>   = get(&args, "kind");
            let status: Option<String> = get(&args, "status");
            let items = state.projects
                .list(user_id, kind.as_deref(), status.as_deref())
                .await.map_err(|e| e.to_string())?;
            if items.is_empty() {
                return Ok("No projects found.".to_string());
            }
            let lines: Vec<String> = items.iter().map(|p| {
                let path_str = p.path.as_deref().map(|p| format!(" [path: {p}]")).unwrap_or_default();
                let desc_str = p.description.as_deref().map(|d| format!(" — {d}")).unwrap_or_default();
                format!("- [{}] {} ({}/{}){}{}", p.id, p.name, p.kind, p.status, desc_str, path_str)
            }).collect();
            Ok(format!("{} project(s):\n{}", items.len(), lines.join("\n")))
        }

        "project_create" => {
            let name: String = get(&args, "name").ok_or("missing 'name'")?;
            let kind_str: String = get(&args, "kind").unwrap_or_else(|| "code".to_string());
            let kind = elodyne_memory::ProjectKind::try_from(kind_str.as_str())
                .map_err(|e| e)?;
            let input = elodyne_memory::NewProject {
                user_id:     user_id.to_string(),
                name:        name.clone(),
                kind,
                color:       get(&args, "color"),
                description: get(&args, "description"),
                path:        get(&args, "path"),
            };
            let project = state.projects.create(input).await.map_err(|e| e.to_string())?;
            Ok(format!(
                "Created project '{}' (id: {}, kind: {})",
                project.name, project.id, project.kind
            ))
        }

        "project_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;

            let path_val: Option<Option<String>> = match args.get("path") {
                None              => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                _ => return Err("'path' must be a string or null".into()),
            };

            let desc_val: Option<Option<String>> = match args.get("description") {
                None              => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                _ => return Err("'description' must be a string or null".into()),
            };

            let kind = match get::<String>(&args, "kind") {
                None    => None,
                Some(s) => Some(elodyne_memory::ProjectKind::try_from(s.as_str())
                    .map_err(|e| e)?),
            };
            let status = match get::<String>(&args, "status") {
                None    => None,
                Some(s) => Some(elodyne_memory::ProjectStatus::try_from(s.as_str())
                    .map_err(|e| e)?),
            };

            let patch = elodyne_memory::PatchProject {
                name:        get(&args, "name"),
                color:       get(&args, "color"),
                description: desc_val,
                path:        path_val,
                kind,
                status,
            };

            match state.projects.update(&id, patch).await.map_err(|e| e.to_string())? {
                Some(p) => Ok(format!("Updated project '{}' (id: {})", p.name, p.id)),
                None    => Err(format!("project '{id}' not found")),
            }
        }

        "project_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.projects.delete(&id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Deleted project '{id}'")),
                false => Err(format!("project '{id}' not found")),
            }
        }

        "project_resolve" => {
            let project_id = resolve_project_arg(&args, state).await?;
            match project_id {
                None => Err("provide project_id, project_path, or project_name".to_string()),
                Some(id) => {
                    let proj = state.projects.get(&id).await
                        .map_err(|e| e.to_string())?
                        .ok_or_else(|| format!("project '{id}' not found"))?;
                    Ok(serde_json::to_string_pretty(&serde_json::json!({
                        "project_id": proj.id,
                        "name": proj.name,
                        "kind": format!("{:?}", proj.kind).to_lowercase(),
                        "status": format!("{:?}", proj.status).to_lowercase(),
                        "path": proj.path,
                        "color": proj.color,
                    })).unwrap_or_default())
                }
            }
        }

        "project_get_claude_md" => {
            let project_id = resolve_project_arg(&args, state).await?;
            match project_id {
                None => Err("provide project_id, project_path, or project_name".to_string()),
                Some(id) => {
                    let proj = state.projects.get(&id).await
                        .map_err(|e| e.to_string())?
                        .ok_or_else(|| format!("project '{id}' not found"))?;
                    let name = &proj.name;
                    let slug = name.to_lowercase()
                        .chars()
                        .map(|c| if c.is_alphanumeric() { c } else { '-' })
                        .collect::<String>();
                    Ok(format!(
r#"# Elodyne Integration

This project is connected to **Elodyne** — an AI workspace running at `localhost:3335`.
You have access to Elodyne tools via MCP for task management and visual feedback.

## Project
- **Name**: {name}
- **project_id**: `{id}`

---

## Session startup — do this first, every session

1. Your `project_id` is `{id}` — use it in every canvas_send_event.
2. Pick a unique `agent_id` for this session (e.g. `cc-{slug}-XXXX` with 4 random chars).
3. Call `kanban_list_tasks` with `project_id: "{id}"` and `status: "todo"` to see pending tasks.

---

## Task workflow

| Step | Action |
|------|--------|
| Pick up a task | `kanban_move_task(task_id, "doing")` |
| Finish a task  | `kanban_update_task(task_id, {{ status: "done" }})` |
| Create a task  | `kanban_create_task(title, project_id: "{id}")` |

---

## Visual feedback — required for every operation > 2 seconds

### Starting a long operation
```
canvas_send_event
  event_type: "agent.thinking"
  payload: {{ agent_name: "Claude", agent_id: "<your agent_id>", thinking: true,
             task: "<what you are doing>", project_id: "{id}", task_id: "<task id if applicable>" }}
```

### Reporting progress
```
canvas_send_event
  event_type: "agent.progress"
  payload: {{ agent_name: "Claude", agent_id: "<your agent_id>", operation_id: "<unique op id>",
             label: "<description>", current: <n>, total: <total>,
             project_id: "{id}", task_id: "<task id if applicable>" }}
```
Send `current == total` to mark the operation complete.

### Finishing
```
canvas_send_event
  event_type: "agent.thinking"
  payload: {{ agent_name: "Claude", agent_id: "<your agent_id>", thinking: false, project_id: "{id}" }}
```

---

## Rules

- Always include `project_id: "{id}"` in every `canvas_send_event`
- Always include `agent_id` — use the same one throughout the session
- Always send `thinking: false` when you finish a long operation
- Move tasks to `doing` when you start them, `done` when you finish
- If the user says "haz las tareas pendientes" — call `kanban_list_tasks` first
"#
                    ))
                }
            }
        }

        // ── Kanban tasks ──────────────────────────────────────────────────────

        "kanban_list_tasks" => {
            let limit = get::<u32>(&args, "limit").unwrap_or(50) as usize;
            let project_id = resolve_project_arg(&args, state).await?;
            let tasks = state.kanban.list_tasks_filtered(
                user_id,
                project_id.as_deref(),
                get::<String>(&args, "status").as_deref(),
                get::<String>(&args, "priority").as_deref(),
                Some(limit),
            ).await.map_err(|e| e.to_string())?;

            if tasks.is_empty() {
                return Ok("No tasks found.".to_string());
            }
            let lines: Vec<String> = tasks.iter().map(|t| {
                let prio  = t.priority.as_deref().map(|p| format!(" [{p}]")).unwrap_or_default();
                let due   = t.due_date.as_deref().map(|d| format!(" due:{d}")).unwrap_or_default();
                let proj  = t.project_id.as_deref().map(|p| format!(" proj:{p}")).unwrap_or_default();
                format!("- [{}] ({}) {}{}{}{}", t.id, t.status, t.title, prio, due, proj)
            }).collect();
            Ok(format!("{} task(s):\n{}", tasks.len(), lines.join("\n")))
        }

        "kanban_get_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let task = state.kanban.get_task(&id, user_id).await.map_err(|e| e.to_string())?;
            let prio    = task.priority.as_deref().unwrap_or("none");
            let desc    = task.description.as_deref()
                .map(|d| format!("\n  Description: {d}"))
                .unwrap_or_default();
            let due     = task.due_date.as_deref()
                .map(|d| format!("\n  Due: {d}"))
                .unwrap_or_default();
            let proj    = task.project_id.as_deref()
                .map(|p| format!("\n  Project: {p}"))
                .unwrap_or_default();
            let creator = if task.created_by == "agent" {
                let name = task.created_by_name.as_deref().unwrap_or("agent");
                let ctx  = task.agent_context.as_deref()
                    .map(|c| format!(" — {c}"))
                    .unwrap_or_default();
                format!("\n  Created by: {name}{ctx}")
            } else {
                "\n  Created by: user".to_string()
            };
            Ok(format!(
                "Task: '{}'\n  id: {}\n  status: {}\n  priority: {}{}{}{}{}",
                task.title, task.id, task.status, prio, desc, due, proj, creator
            ))
        }

        "kanban_create_task" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            // Tasks accept any of {id, path, name}. Auto-create from path if missing
            // — same behavior as learning_save (an agent in a fresh repo can create a task).
            let (project_id, project_created) = match resolve_project_arg_or_auto_create(&args, state).await? {
                Some((id, created)) => (Some(id), created),
                None                => (None, false),
            };
            if project_created {
                crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "projects");
            }
            let input = elodyne_memory::NewKanbanTask {
                user_id:         user_id.to_string(),
                project_id,
                title:           title.clone(),
                description:     get(&args, "description"),
                priority:        get(&args, "priority"),
                status:          get(&args, "status"),
                due_date:        get(&args, "due_date"),
                created_by:      Some("agent".to_string()),
                created_by_name: get(&args, "created_by_name"),
                agent_context:   get(&args, "agent_context"),
            };
            let task = state.kanban.create_task(input).await.map_err(|e| e.to_string())?;
            Ok(format!("Created task '{}' (id: {}, status: {})", task.title, task.id, task.status))
        }

        "kanban_update_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;

            // For project_id we resolve the new id from {id, path, name} too.
            // Tri-state: explicit null clears, all-three-missing leaves unchanged.
            let project_id_patch: Option<Option<String>> = match (
                args.get("project_id"),
                args.get("project_path"),
                args.get("project_name"),
            ) {
                (None, None, None) => None,
                (Some(Value::Null), _, _) => Some(None),
                _ => {
                    match resolve_project_arg(&args, state).await? {
                        Some(id) => Some(Some(id)),
                        None     => None,
                    }
                }
            };

            let patch = elodyne_memory::PatchKanbanTask {
                title:       get(&args, "title"),
                description: if args.get("description").is_some() { Some(get(&args, "description")) } else { None },
                priority:    if args.get("priority").is_some()    { Some(get(&args, "priority"))    } else { None },
                status:      get(&args, "status"),
                due_date:    if args.get("due_date").is_some()    { Some(get(&args, "due_date"))    } else { None },
                project_id:  project_id_patch,
            };
            let task = state.kanban.update_task(&id, patch).await.map_err(|e| e.to_string())?;
            Ok(format!("Updated task '{}' (id: {})", task.title, task.id))
        }

        "kanban_move_task" => {
            let id: String     = get(&args, "id").ok_or("missing 'id'")?;
            let status: String = get(&args, "status").ok_or("missing 'status'")?;
            let valid = ["todo", "doing", "done"];
            if !valid.contains(&status.as_str()) {
                return Err("status must be 'todo', 'doing', or 'done'".to_string());
            }
            let task = state.kanban.move_task(&id, &status).await.map_err(|e| e.to_string())?;
            Ok(format!("Moved task '{}' to '{}'", task.title, task.status))
        }

        "kanban_delete_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            state.kanban.delete_task(&id).await.map_err(|e| e.to_string())?;
            Ok(format!("Deleted task '{id}'"))
        }

        "kanban_next_task" => {
            // Resolve project ref via the shared resolver. Returns None when
            // neither project_id, project_path, nor project_name are provided.
            let resolved = resolve_project_arg(&args, state).await?;

            let resolved_project_id = if let Some(pid) = resolved {
                pid
            } else {
                // No filter — first todo task across all projects
                let tasks = state.kanban.list_tasks_filtered(
                    user_id, None, Some("todo"), None, Some(1),
                ).await.map_err(|e| e.to_string())?;

                return match tasks.into_iter().next() {
                    None => Ok("No pending tasks found across all projects.".to_string()),
                    Some(t) => {
                        let prio = t.priority.as_deref().unwrap_or("none");
                        let desc = t.description.as_deref()
                            .map(|d| format!("\n  Description: {d}"))
                            .unwrap_or_default();
                        let due  = t.due_date.as_deref()
                            .map(|d| format!("\n  Due: {d}"))
                            .unwrap_or_default();
                        let proj = t.project_id.as_deref()
                            .map(|p| format!("\n  Project: {p}"))
                            .unwrap_or_default();
                        Ok(format!(
                            "Next task: '{}'\n  id: {}\n  priority: {}{}{}{}\n\nMark as 'doing' when you start: kanban_move_task(id, 'doing')",
                            t.title, t.id, prio, desc, due, proj
                        ))
                    }
                };
            };

            let tasks = state.kanban.list_tasks_filtered(
                user_id,
                Some(&resolved_project_id),
                Some("todo"),
                None,
                Some(1),
            ).await.map_err(|e| e.to_string())?;

            match tasks.into_iter().next() {
                None => Ok(format!("No pending tasks in project '{resolved_project_id}'.")),
                Some(t) => {
                    let prio = t.priority.as_deref().unwrap_or("none");
                    let desc = t.description.as_deref()
                        .map(|d| format!("\n  Description: {d}"))
                        .unwrap_or_default();
                    let due  = t.due_date.as_deref()
                        .map(|d| format!("\n  Due: {d}"))
                        .unwrap_or_default();
                    Ok(format!(
                        "Next task: '{}'\n  id: {}\n  priority: {}{}{}\n\nMark as 'doing' when you start: kanban_move_task(id, 'doing')",
                        t.title, t.id, prio, desc, due
                    ))
                }
            }
        }

        _ => Err(format!("unknown tool: {name}")),
    }
}
