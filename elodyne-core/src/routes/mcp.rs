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
    serde_json::to_value(schemars::schema_for!(T))
        .expect("schemars failed to generate JSON schema — this is a programmer error, not a runtime failure")
}

// Argument types — exist solely for JsonSchema generation, fields are not read directly.
#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct EmptyArgs {}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SearchArgs {
    /// Only results authored by this person (id, email, name/alias, or "self").
    #[schemars(default)]
    author: Option<String>,
    /// Only results in this module (id or name; a name needs the project).
    #[schemars(default)]
    module: Option<String>,
    query: String,
    #[schemars(default)]
    limit: Option<u32>,
    /// Restrict results to this project. Preferred when known.
    #[schemars(default)]
    project_id: Option<String>,
    /// Absolute filesystem path — resolves to a project. Alternative to project_id.
    #[schemars(default)]
    project_path: Option<String>,
    /// Human-readable project name (case-insensitive). Alternative to project_id.
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ReadArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SaveArgs {
    /// Who DECIDED or DID it (not who records it): person id, email, name/alias, or
    /// "self" for the user. Unknown names create a person (merge duplicates with person_merge).
    /// Omit when unknown — never guess.
    #[schemars(default)]
    author: Option<String>,
    /// Modules of the node's project to put it in, by id or name (any number).
    /// Create them first with module_create. Requires the node to belong to a project.
    #[schemars(default)]
    modules: Option<Vec<String>>,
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
    /// REQUIRED: your AI model name, e.g. "Claude".
    created_by_name: String,
    /// Brief sentence explaining why you created this node (shown as agent attribution).
    #[schemars(default)]
    agent_context: Option<String>,
    /// ID of the parent node to attach this node to (creates a child link automatically).
    /// Get valid IDs from knowledge_get_tree or knowledge_search.
    /// If unsure, use the Inbox node id (from GET /api/v1/knowledge/inbox).
    #[schemars(default)]
    parent_id: Option<String>,
    /// Extra structured fields for this node_type. For node_type="decision":
    /// { "rationale": "...", "alternatives_considered": ["...", "..."] }.
    /// Must be a JSON object, max 20,000 bytes serialized.
    #[schemars(default)]
    properties: Option<serde_json::Value>,
    /// Project UUID to scope this node to (recommended for node_type="decision"
    /// so it can be found/injected per-project). Preferred when known.
    #[schemars(default)]
    project_id: Option<String>,
    /// Absolute filesystem path — resolves to a project, auto-creating a
    /// kind="code" project if no match. Alternative to project_id.
    #[schemars(default)]
    project_path: Option<String>,
    /// Human-readable project name (case-insensitive). Fails if ambiguous.
    /// Alternative to project_id.
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct UpdateArgs {
    /// Who DECIDED or DID it (not who records it): person id, email, name/alias, or
    /// "self" for the user. Unknown names create a person (merge duplicates with person_merge).
    /// Pass null to clear; omit to keep — never guess.
    #[schemars(default)]
    author: Option<String>,
    /// Replaces the node's modules (of its project), by id or name (any number).
    /// Create them first with module_create. Requires the node to belong to a project.
    #[schemars(default)]
    modules: Option<Vec<String>>,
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
    /// Only results authored by this person (id, email, name/alias, or "self").
    #[schemars(default)]
    author: Option<String>,
    /// Only results in this module (id or name; a name needs the project).
    #[schemars(default)]
    module: Option<String>,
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
    /// Restrict results to this project. Preferred when known.
    #[schemars(default)]
    project_id: Option<String>,
    /// Absolute filesystem path — resolves to a project. Alternative to project_id.
    #[schemars(default)]
    project_path: Option<String>,
    /// Human-readable project name (case-insensitive). Alternative to project_id.
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct EdgesArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct UnlinkArgs {
    /// Link id (UUID of the graph edge, NOT a node id). Obtain from knowledge_edges.
    link_id: String,
}

// ── Module arg structs ──────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ModulePathArg {
    /// Folder (root) id of the project, e.g. "main". See project_resolve for the list.
    root: String,
    /// Glob relative to that folder, e.g. "src/payments/**".
    glob: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ModuleListArgs {
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ModuleCreateArgs {
    /// Module name, unique within the project (case-insensitive).
    name: String,
    #[schemars(default)]
    description: Option<String>,
    /// Path globs whose files belong to this module (used to auto-assign documents).
    #[schemars(default)]
    paths: Option<Vec<ModulePathArg>>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ModuleUpdateArgs {
    /// Module id (from module_list).
    id: String,
    #[schemars(default)]
    name: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// Replaces all path globs.
    #[schemars(default)]
    paths: Option<Vec<ModulePathArg>>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ModuleDeleteArgs {
    /// Module id (from module_list).
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectFolderAddArgs {
    /// Absolute folder path. Not a whole drive and not the home directory itself.
    path: String,
    #[schemars(default)]
    label: Option<String>,
    /// Index .md/.txt/.html documents of this folder (default false).
    #[schemars(default)]
    index_documents: Option<bool>,
    /// Extra glob patterns to ignore, relative to the folder.
    #[schemars(default)]
    exclude: Option<Vec<String>>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectFolderUpdateArgs {
    /// Folder (root) id, e.g. "main" or "client-docs".
    root_id: String,
    #[schemars(default)]
    path: Option<String>,
    #[schemars(default)]
    label: Option<String>,
    #[schemars(default)]
    index_documents: Option<bool>,
    #[schemars(default)]
    exclude: Option<Vec<String>>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectFolderRemoveArgs {
    /// Folder (root) id to remove. Its documents are kept, never deleted.
    root_id: String,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

// ── Goal arg structs ────────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct GoalListArgs {
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct GoalCreateArgs {
    title: String,
    #[schemars(default)]
    description: Option<String>,
    /// Parent goal (id or exact title) to nest under, e.g. the phase an item belongs to.
    #[schemars(default)]
    parent: Option<String>,
    /// Words people use for this goal in commit messages, so commits link automatically
    /// (case-insensitive, whole words): e.g. ["Fase 3, punto 6", "F3-T6", "Ponderado"].
    #[schemars(default)]
    terms: Option<Vec<String>>,
    /// YYYY-MM-DD.
    #[schemars(default)]
    due_date: Option<String>,
    /// Who is responsible (person id, email, name/alias or "self").
    #[schemars(default)]
    owner: Option<String>,
    /// Where the goal comes from, e.g. "docs/plan.md" or "proposed by Claude".
    #[schemars(default)]
    source: Option<String>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct GoalUpdateArgs {
    /// Goal id (from goal_list).
    id: String,
    #[schemars(default)]
    title: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// New parent goal (id or exact title); null = top level.
    #[schemars(default)]
    parent: Option<String>,
    /// Replaces the terms.
    #[schemars(default)]
    terms: Option<Vec<String>>,
    /// todo | in_progress | done | blocked | dropped | auto (back to the computed status).
    #[schemars(default)]
    status: Option<String>,
    /// YYYY-MM-DD; null clears it.
    #[schemars(default)]
    due_date: Option<String>,
    /// Adds a responsible person (id, email, name/alias or "self").
    #[schemars(default)]
    owner: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct GoalDeleteArgs {
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct GoalLinkArgs {
    /// Goal id (from goal_list).
    goal: String,
    /// Commits that move this goal forward (full sha or a unique prefix of 7+ characters).
    #[schemars(default)]
    shas: Option<Vec<String>>,
    /// Tasks, decisions or notes that contribute to this goal (knowledge node ids).
    #[schemars(default)]
    node_ids: Option<Vec<String>>,
    /// true removes the links instead.
    #[schemars(default)]
    unlink: Option<bool>,
}

// ── Review inbox arg structs ────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ReviewListArgs {
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ReviewAddArgs {
    /// One line: what the user must look at, e.g. "Where does the retry queue belong?".
    title: String,
    /// What you know and what you are unsure about.
    #[schemars(default)]
    detail: Option<String>,
    /// A node you just saved that you could not place (knowledge node id). Omit for a plain
    /// question.
    #[schemars(default)]
    node_id: Option<String>,
    /// Your best guess of the goal it contributes to (id or exact title). The user confirms.
    #[schemars(default)]
    suggested_goal: Option<String>,
    /// Your best guess of its modules (ids or names). The user confirms.
    #[schemars(default)]
    suggested_modules: Option<Vec<String>>,
    /// REQUIRED: your AI model name, e.g. "Claude".
    created_by_name: String,
    /// Why it needs review: the evidence you saw (shown to the user as provenance).
    #[schemars(default)]
    agent_context: Option<String>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

// ── Activity arg structs ────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectActivityArgs {
    /// Only the last N days (default 14).
    #[schemars(default)]
    days: Option<u32>,
    /// Only this person's work (id, email, name/alias, or "self").
    #[schemars(default)]
    person: Option<String>,
    /// Only work touching this module (id or name).
    #[schemars(default)]
    module: Option<String>,
    /// Only commits linked to this goal (id or exact title).
    #[schemars(default)]
    goal: Option<String>,
    /// Only commits linked to no goal yet — what is left to classify with goal_link.
    #[schemars(default)]
    unlinked: Option<bool>,
    /// Max events (default 50, max 300).
    #[schemars(default)]
    limit: Option<u32>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectGitRefreshArgs {
    /// Also run `git fetch --all` first, to see colleagues' branches not pulled yet. It only
    /// updates refs under .git, never working files. Only when the user asks for it.
    #[schemars(default)]
    fetch: Option<bool>,
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

// ── People arg structs ──────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct PersonListArgs {
    /// Only people who participate in this project (authored or maintain something in it).
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct PersonUpsertArgs {
    /// Person id to update; omit to create a new person.
    #[schemars(default)]
    id: Option<String>,
    /// Display name (required when creating).
    #[schemars(default)]
    name: Option<String>,
    /// Other names / handles (replaces the list).
    #[schemars(default)]
    aliases: Option<Vec<String>>,
    /// Emails, e.g. the ones used in git commits (replaces the list). An email belongs
    /// to one person only.
    #[schemars(default)]
    emails: Option<Vec<String>>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct PersonMergeArgs {
    /// Duplicate person to merge away (deleted afterwards).
    from: String,
    /// Person that keeps everything (authorship, links, aliases, emails).
    into: String,
}

// ── Project arg structs (master entity) ──────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectListArgs {}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectCreateArgs {
    name: String,
    /// Hex color, e.g. "#6366f1". Defaults to indigo.
    #[schemars(default)]
    color: Option<String>,
    /// Absolute filesystem path. Required if you want path-based resolution
    /// (e.g. kanban_next_task or learning_save by path).
    #[schemars(default)]
    path: Option<String>,
    /// Project description (stored in the knowledge node).
    #[schemars(default)]
    description: Option<String>,
    /// Technology stack summary (stored in knowledge node, injected at session start).
    #[schemars(default)]
    stack: Option<String>,
    /// Authoritative project conventions (stored in knowledge node, injected at session start).
    #[schemars(default)]
    conventions: Option<String>,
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
    /// Set or clear the filesystem path. Pass null to clear.
    #[schemars(default)]
    path: Option<String>,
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

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectGetContextArgs {
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct ProjectSetupAgentsArgs {
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
}

// ── Kanban arg structs ──────────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanListTasksArgs {
    /// Only results authored by this person (id, email, name/alias, or "self").
    #[schemars(default)]
    author: Option<String>,
    /// Only results in this module (id or name; a name needs the project).
    #[schemars(default)]
    module: Option<String>,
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
    task_status: Option<String>,
    /// Filter by priority: "low", "medium", or "high".
    #[schemars(default)]
    priority: Option<String>,
    /// Filter by tags (comma-separated or array). Tasks must match ANY listed tag.
    #[schemars(default)]
    tags: Option<Vec<String>>,
    /// Maximum number of tasks to return. Defaults to 50.
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanCreateTaskArgs {
    /// Who DECIDED or DID it (not who records it): person id, email, name/alias, or
    /// "self" for the user. Unknown names create a person (merge duplicates with person_merge).
    /// Omit when unknown — never guess.
    #[schemars(default)]
    author: Option<String>,
    /// Modules of the task's project to put it in, by id or name (any number).
    /// Create them first with module_create. Requires the task to belong to a project.
    #[schemars(default)]
    modules: Option<Vec<String>>,
    title: String,
    /// "todo" (default), "doing", or "done".
    #[schemars(default)]
    task_status: Option<String>,
    /// "low", "medium", or "high".
    #[schemars(default)]
    priority: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// ISO 8601 date string, e.g. "2025-12-31T00:00:00Z".
    #[schemars(default)]
    due_date: Option<String>,
    /// Tags for filtering — any strings, e.g. ["backend", "urgent"].
    #[schemars(default)]
    tags: Option<Vec<String>>,
    #[schemars(default)]
    project_id: Option<String>,
    /// Alternative project reference — agent's working directory.
    #[schemars(default)]
    project_path: Option<String>,
    /// Alternative project reference — human-readable name (case-insensitive).
    #[schemars(default)]
    project_name: Option<String>,
    /// REQUIRED: your AI model name, e.g. "Claude".
    created_by_name: String,
    /// Brief sentence explaining why you created this task (shown as agent attribution).
    #[schemars(default)]
    agent_context: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct KanbanUpdateTaskArgs {
    /// Who DECIDED or DID it (not who records it): person id, email, name/alias, or
    /// "self" for the user. Unknown names create a person (merge duplicates with person_merge).
    /// Pass null to clear; omit to keep — never guess.
    #[schemars(default)]
    author: Option<String>,
    /// Replaces the task's modules (of its project), by id or name (any number).
    /// Create them first with module_create. Requires the task to belong to a project.
    #[schemars(default)]
    modules: Option<Vec<String>>,
    id: String,
    #[schemars(default)]
    title: Option<String>,
    #[schemars(default)]
    description: Option<String>,
    /// "todo", "doing", or "done".
    #[schemars(default)]
    task_status: Option<String>,
    /// "low", "medium", or "high". Pass null to clear.
    #[schemars(default)]
    priority: Option<String>,
    /// ISO 8601 date. Pass null to clear.
    #[schemars(default)]
    due_date: Option<String>,
    /// Replace all tags. Pass [] to clear.
    #[schemars(default)]
    tags: Option<Vec<String>>,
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
    task_status: String,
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
    /// "convention" | "error" | "pattern" | "gotcha" — for project decisions,
    /// use knowledge_save with node_type="decision" instead.
    category: String,
    /// "global" (applies to all projects) or "project" (scoped to a project).
    /// Defaults to "global".
    #[schemars(default)]
    scope: Option<String>,
    /// Project UUID (preferred when known).
    #[schemars(default)]
    project_id: Option<String>,
    /// Absolute filesystem path (typical for code projects sent by Claude Code).
    /// Auto-creates a kind="code" project if no match.
    #[schemars(default)]
    project_path: Option<String>,
    /// Human-readable project name (case-insensitive). Fails if ambiguous.
    #[schemars(default)]
    project_name: Option<String>,
    /// Your agent name, e.g. "Claude".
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
    /// Filter by category: "convention", "error", "pattern", "gotcha".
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

// ── Work sessions arg structs ─────────────────────────────────────────────────

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SessionSaveArgs {
    /// Markdown summary of what was accomplished in this session.
    /// Include: tasks completed, decisions made, code changes, pending items.
    summary: String,
    /// Your agent/model name, e.g. "Claude".
    agent_name: String,
    /// Project UUID. Use project_resolve to obtain it.
    #[schemars(default)]
    project_id: Option<String>,
    /// Alternative project reference — filesystem path.
    #[schemars(default)]
    project_path: Option<String>,
    /// Alternative project reference — human-readable name.
    #[schemars(default)]
    project_name: Option<String>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SessionListArgs {
    /// Filter by project. Provide one of: project_id, project_path, project_name.
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
    /// Maximum sessions to return. Defaults to 20, max 100.
    #[schemars(default)]
    limit: Option<u32>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SessionReadArgs {
    /// Session id as returned by session_list.
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct SessionDeleteArgs {
    /// Session id as returned by session_list.
    id: String,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct TerminalExecArgs {
    /// Shell command to execute. Runs via `sh -c` (Unix) or `cmd /C` (Windows).
    command: String,
    /// Working directory (absolute path). Defaults to server cwd.
    #[schemars(default)]
    cwd: Option<String>,
    /// Timeout in seconds. Defaults to 30, max 120.
    #[schemars(default)]
    timeout_secs: Option<u32>,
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
    /// Widget types: chat, knowledge, kanban, learnings, projects, sessions, settings, terminal, note.
    #[schemars(default)]
    widgets: Option<Vec<serde_json::Value>>,
}

#[allow(dead_code)]
#[derive(schemars::JsonSchema)]
struct CanvasOpenProjectArgs {
    #[schemars(default)]
    project_id: Option<String>,
    #[schemars(default)]
    project_path: Option<String>,
    #[schemars(default)]
    project_name: Option<String>,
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

/// (pattern, reason) — matched case-insensitively against the command string.
static BLOCKED_PATTERNS: &[(&str, &str)] = &[
    // Category 1: Mass deletion
    ("rm -rf",                   "mass recursive deletion"),
    ("rm -fr",                   "mass recursive deletion"),
    ("rmdir /s",                 "mass recursive deletion (Windows)"),
    ("shred ",                   "secure file deletion"),
    // Category 2: Disk formatting / raw device writes
    ("mkfs",                     "disk format"),
    ("fdisk",                    "disk partitioning"),
    ("gdisk",                    "disk partitioning"),
    ("parted",                   "disk partitioning"),
    ("diskpart",                 "disk partitioning (Windows)"),
    ("dd if=",                   "raw disk operation"),
    ("of=/dev/",                 "raw disk write"),
    ("> /dev/sd",                "raw disk write"),
    ("format c:",                "disk format (Windows)"),
    // Category 3: System shutdown / reboot
    ("shutdown",                 "system shutdown"),
    ("reboot",                   "system reboot"),
    ("halt",                     "system halt"),
    ("poweroff",                 "system power off"),
    ("init 0",                   "system halt"),
    ("init 6",                   "system reboot"),
    // Category 4: Privilege escalation
    ("sudo ",                    "privilege escalation"),
    ("sudo\t",                   "privilege escalation"),
    ("su -",                     "privilege escalation"),
    ("doas ",                    "privilege escalation"),
    ("runas ",                   "privilege escalation (Windows)"),
    // Category 5: Destructive git operations
    ("git push --force",         "force push (destructive git)"),
    ("git push -f ",             "force push (destructive git)"),
    ("git push -f\t",            "force push (destructive git)"),
    ("git push origin --delete", "remote branch deletion"),
    ("git reset --hard",         "hard reset (discards all uncommitted changes)"),
    // Category 6: Fork bombs
    (":(){ :|:",                 "fork bomb"),
    // Category 7: Credential exposure
    ("cat /etc/shadow",          "credential exposure"),
    ("cat ~/.ssh/id_",           "SSH key exposure"),
    ("cat ~/.aws/credentials",   "AWS credential exposure"),
];

fn check_command_blocked(cmd: &str) -> Option<&'static str> {
    let lower = cmd.to_lowercase();
    for (pattern, reason) in BLOCKED_PATTERNS {
        if lower.contains(pattern) {
            return Some(reason);
        }
    }
    None
}

const TOOL_DEFS: &[ToolDef] = &[
    // ── Knowledge graph ───────────────────────────────────────────────────────
    ToolDef {
        name: "knowledge_get_tree",
        description: "Get the top-level structure of the knowledge graph as a tree (max 3 levels). \
                      Call at session start and before creating nodes to know where to place them. \
                      Strategy: small graph → pick parent from tree; large graph (100+ nodes) → \
                      use knowledge_search to find the closest existing node; unsure → use Inbox node id.",
        schema_fn: || schema::<EmptyArgs>(),
    },
    ToolDef {
        name: "knowledge_search",
        description: "Search the knowledge graph: keyword (BM25) plus, when a local embedding model \
                      is configured, semantic similarity (finds notes phrased differently). Returns \
                      id/title/type/tags ranked by relevance. Call BEFORE knowledge_save (dedup) and knowledge_update (find id). \
                      node_type='workflow' finds project procedures. Default limit 10, max 50. \
                      Set project_id/project_path/project_name to scope results to one project — \
                      recommended when asked about a project decision, to avoid cross-project noise. \
                      Set module to search only one module of the project.",
        schema_fn: || schema::<SearchArgs>(),
    },
    ToolDef {
        name: "knowledge_read",
        description: "Read complete content of a node by id (obtain from knowledge_search). \
                      Use when you need full text before updating or summarizing a node.",
        schema_fn: || schema::<ReadArgs>(),
    },
    ToolDef {
        name: "knowledge_save",
        description: "Create a node in the knowledge graph. Call knowledge_search first (dedup). \
                      node_type: atomic (default)|concept|research|project|person|moc|daily|workflow|idea|decision \
                      ('task' is also valid here but prefer kanban_create_task instead — it also \
                      positions the task on the board and links it to its project correctly). \
                      Always set parent_id (use knowledge_get_tree or knowledge_search to choose). \
                      If unsure where to place the node, set parent_id to the Inbox node id. \
                      'daily' requires links[]. Set created_by_name (your model) and agent_context (why). \
                      For session learnings (conventions, errors, patterns, gotchas), use learning_save instead. \
                      For 'decision': set project_id/project_path/project_name so it is scoped to the right \
                      project (auto-creates the project from project_path if no match) — otherwise it will \
                      not appear in that project's session-start briefing or generated CLAUDE.md. Put the \
                      rationale in properties.rationale and rejected options in \
                      properties.alternatives_considered (array). Never edit a decision's substance with \
                      knowledge_update — instead create a new decision node, link it to the old one with \
                      knowledge_link(relation_type=\"supersedes\"), and set the old node's status to \
                      \"superseded\" via knowledge_update (it stays searchable, unlike \"archived\"). \
                      Set modules (ids or names) to file the node under any number of the project's \
                      modules, e.g. a decision that concerns both \"frontend\" and \"authentication\". \
                      To create a module use module_create, not node_type='module'. \
                      Set author to who DECIDED it when known (e.g. \"Ana\", an email, or \"self\" \
                      for the user) — created_by_name stays your model name (who recorded it).",
        schema_fn: || schema::<SaveArgs>(),
    },
    ToolDef {
        name: "knowledge_update",
        description: "Update title, content, tags, status, or type of an existing node. \
                      search → read → update only changed fields. status: active|archived|draft|superseded \
                      (\"superseded\" applies to decision nodes replaced by a newer one — see knowledge_save). \
                      modules replaces the node's module list (pass [] to remove it from every module).",
        schema_fn: || schema::<UpdateArgs>(),
    },
    ToolDef {
        name: "knowledge_link",
        description: "Create a directed link (from_id → to_id). \
                      relation_type: related (default)|supports|contradicts|parent|child|cites|tagged_with|supersedes|part_of|uses. \
                      Use \"supersedes\" from a new decision node to the decision it replaces. \
                      Between modules: \"part_of\" groups (a module may be part of several; cycles are \
                      rejected), \"uses\" means the source relies on the target (e.g. checkout uses a helper). \
                      \"maintains\" goes from a person to the module/node they look after. \
                      Check knowledge_edges first to avoid duplicates.",
        schema_fn: || schema::<LinkArgs>(),
    },
    ToolDef {
        name: "knowledge_delete",
        description: "Soft-archive a node (hidden from search, not deleted). \
                      Use only when user explicitly asks to forget/remove. Use knowledge_update otherwise.",
        schema_fn: || schema::<DeleteArgs>(),
    },
    ToolDef {
        name: "knowledge_list",
        description: "List nodes with optional filters: node_type, tag, status, title_contains. \
                      node_type='workflow' lists all project procedures. Default status=active, limit=20. \
                      Set project_id/project_path/project_name to scope results to one project — \
                      e.g. node_type='decision' + project_id to list a project's active decisions. \
                      Set module to list only one module's nodes.",
        schema_fn: || schema::<ListArgs>(),
    },
    ToolDef {
        name: "knowledge_edges",
        description: "Get outgoing (→) and incoming (←) links of a node with their ids. \
                      Call before knowledge_link (dedup) and before knowledge_unlink (find link id).",
        schema_fn: || schema::<EdgesArgs>(),
    },
    ToolDef {
        name: "knowledge_unlink",
        description: "Permanently delete a graph edge by its link_id (not a node id). \
                      Call knowledge_edges first to obtain the link_id from the edges list, \
                      then pass that id here. Returns an error if the link does not exist.",
        schema_fn: || schema::<UnlinkArgs>(),
    },
    // ── Modules ───────────────────────────────────────────────────────────────
    ToolDef {
        name: "module_list",
        description: "List a project's modules with their path globs and the relations between them \
                      (part_of / uses / related). A module is any named slice of a project the user \
                      cares about: a layer, a folder, an algorithm, a shared helper, a cross-cutting \
                      feature, a phase. Modules are optional and live only in Elodyne.",
        schema_fn: || schema::<ModuleListArgs>(),
    },
    ToolDef {
        name: "module_create",
        description: "Create a module in a project (name unique per project). paths: optional \
                      [{root, glob}] whose files belong to it. Only create modules the user asked for \
                      or agreed to — never invent a structure for someone else's project. \
                      Relate modules with knowledge_link (part_of / uses).",
        schema_fn: || schema::<ModuleCreateArgs>(),
    },
    ToolDef {
        name: "module_update",
        description: "Rename a module, change its description, or replace its path globs.",
        schema_fn: || schema::<ModuleUpdateArgs>(),
    },
    ToolDef {
        name: "module_delete",
        description: "Delete a module. Its member nodes and tasks are kept — they just stop \
                      belonging to it. Use only when the user asks.",
        schema_fn: || schema::<ModuleDeleteArgs>(),
    },
    // ── Goals ─────────────────────────────────────────────────────────────────
    ToolDef {
        name: "goal_list",
        description: "The project's goals as a tree (phase → item) with their status, computed from \
                      the work linked to them: commits, tasks, sub-goals. Flags: ⚠ overlap = two or \
                      more people committed to the same goal recently (possible duplicated work), \
                      ⏸ stalled = in progress but no activity for 14 days. Call it to answer \
                      \"where is the project / what is left / who is on what\".",
        schema_fn: || schema::<GoalListArgs>(),
    },
    ToolDef {
        name: "goal_create",
        description: "Create a goal (something the project must achieve), optionally under a parent. \
                      Build the goal map like this: if the project has a written plan in ANY form \
                      (doc, spreadsheet, README, issue list), read it and mirror its phases/items; if \
                      it has none, propose goals from project_activity and the code, and confirm them \
                      with the user. Give each goal the terms people actually use in commits so \
                      commits link by themselves. Look at project_activity first and use the words the \
                      team really writes in its commits (often English and Spanish mixed); a phase gets \
                      NO terms. The answer tells you how many commits the terms matched. Terms must be SPECIFIC to this goal: \"Phase 3, \
                      task 8\" or \"auditoria-automatica\", never a bare \"task 8\" or \"audit\" that \
                      other phases also use — a generic term links the wrong commits and raises \
                      false overlap alerts. goal_list first to avoid duplicates.",
        schema_fn: || schema::<GoalCreateArgs>(),
    },
    ToolDef {
        name: "goal_update",
        description: "Edit a goal: title, description, parent, terms (re-links commits), due date, \
                      add an owner, or set the status explicitly (status=auto returns to the \
                      computed one — prefer that; set it only when the user says so or the work is \
                      clearly finished/blocked).",
        schema_fn: || schema::<GoalUpdateArgs>(),
    },
    ToolDef {
        name: "goal_delete",
        description: "Delete a goal. Sub-goals move up to its parent; commits, tasks and notes are kept. \
                      Only when the user asks.",
        schema_fn: || schema::<GoalDeleteArgs>(),
    },
    ToolDef {
        name: "goal_link",
        description: "Link work to a goal: commits (shas) that the terms didn't catch, and tasks / \
                      decisions / notes (node_ids). Use project_activity with unlinked=true to find \
                      commits left to classify; link only when confident, otherwise leave it.",
        schema_fn: || schema::<GoalLinkArgs>(),
    },
    // ── Review inbox ──────────────────────────────────────────────────────────
    ToolDef {
        name: "review_list",
        description: "Items waiting for the user's decision in the project's \"to review\" inbox:                       possible duplicate people, things placed without certainty, open questions.                       Call it before review_add so you don't raise the same thing twice.",
        schema_fn: || schema::<ReviewListArgs>(),
    },
    ToolDef {
        name: "review_add",
        description: "Put something in the user's \"to review\" inbox when you are NOT sure where it                       belongs or what it means — never guess it into the map. Typical case: you saved                       a node (knowledge_save) but cannot tell its goal or module; pass node_id plus                       your best guess (suggested_goal / suggested_modules) and the user confirms with                       one click. Also for plain questions only the user can answer. Search first                       (knowledge_search, goal_list, review_list): don't add what already exists.",
        schema_fn: || schema::<ReviewAddArgs>(),
    },
    // ── Activity (git) ────────────────────────────────────────────────────────
    ToolDef {
        name: "project_activity",
        description: "What actually happened in a project, read from its git history: commits and \
                      merges by everyone (not only the user), newest first, with author, modules \
                      touched and the active branches (who is working on what). Use it to catch up \
                      (\"what changed since...\"), before starting work (\"is anyone already on \
                      this?\") and to see what a colleague did. Imports new commits automatically \
                      when the data is a few minutes old.",
        schema_fn: || schema::<ProjectActivityArgs>(),
    },
    ToolDef {
        name: "project_git_refresh",
        description: "Re-import a project's git history now. fetch=true also runs `git fetch --all` \
                      (refs under .git only) to see branches pushed by others — use only when the \
                      user asks to update or to see work not yet pulled.",
        schema_fn: || schema::<ProjectGitRefreshArgs>(),
    },
    // ── People ────────────────────────────────────────────────────────────────
    ToolDef {
        name: "person_list",
        description: "List people (name, aliases, emails). With a project reference, only the people \
                      who participate in it. People flagged auto_created came from an unknown author \
                      name — check them for duplicates (person_merge).",
        schema_fn: || schema::<PersonListArgs>(),
    },
    ToolDef {
        name: "person_upsert",
        description: "Create a person (omit id) or update one (name, aliases, emails). Use when the \
                      user tells you who someone is, e.g. their git email or nickname.",
        schema_fn: || schema::<PersonUpsertArgs>(),
    },
    ToolDef {
        name: "person_merge",
        description: "Merge a duplicate person into another: authorship and links move over, aliases \
                      and emails are combined, the duplicate is deleted. Confirm with the user first.",
        schema_fn: || schema::<PersonMergeArgs>(),
    },
    // ── Projects ──────────────────────────────────────────────────────────────
    ToolDef {
        name: "project_list",
        description: "List projects (id, name, color, path). \
                      Rich metadata (stack, conventions, description) is in the knowledge node with node_type='project'.",
        schema_fn: || schema::<ProjectListArgs>(),
    },
    ToolDef {
        name: "project_create",
        description: "Create a project. Optionally set color and path for path-based resolution. \
                      description/stack/conventions are stored in the project knowledge node.",
        schema_fn: || schema::<ProjectCreateArgs>(),
    },
    ToolDef {
        name: "project_update",
        description: "Update project fields: name, color, path. \
                      To update stack/conventions/description, use knowledge_update on the project node.",
        schema_fn: || schema::<ProjectUpdateArgs>(),
    },
    ToolDef {
        name: "project_delete",
        description: "Permanently hard-delete a project and all its data (graph edges, tasks, \
                      learnings, work sessions). This is irreversible. \
                      Prefer archiving individual tasks via kanban_update_task \
                      or removing them from scope rather than deleting the project.",
        schema_fn: || schema::<ProjectDeleteArgs>(),
    },
    ToolDef {
        name: "project_resolve",
        description: "Resolve any project reference → canonical project_id + details. \
                      Accepts project_id, project_path, or project_name; \
                      priority if multiple are provided: id > path > name. \
                      Call at session start to obtain the canonical project_id for your working directory.",
        schema_fn: || schema::<ProjectResolveArgs>(),
    },
    ToolDef {
        name: "project_get_claude_md",
        description: "Generate the CLAUDE.md context file for a project. \
                      Returns file content as string — save to project root.",
        schema_fn: || schema::<ProjectGetContextArgs>(),
    },
    ToolDef {
        name: "project_setup_agents",
        description: "Install Elodyne's Claude Code hooks into project.path, merged into the personal, \
                      non-shared .claude/settings.local.json (the project's shared .claude/settings.json \
                      is never written; anything not Elodyne's is kept), and register the Elodyne MCP \
                      server for that project. \
                      Does not write CLAUDE.md — use project_get_claude_md for that. \
                      Requires project.path set.",
        schema_fn: || schema::<ProjectSetupAgentsArgs>(),
    },
    ToolDef {
        name: "project_folder_add",
        description: "Add a documents folder to a project (e.g. client documents in a synced drive). \
                      Code lives only in the project's primary folder (its path); extra folders hold \
                      documents only. Elodyne never writes into these folders. Returns warnings, e.g. \
                      when the folder looks like a code repository.",
        schema_fn: || schema::<ProjectFolderAddArgs>(),
    },
    ToolDef {
        name: "project_folder_update",
        description: "Update a project folder: path, label, index_documents, exclude. Use root_id \
                      \"main\" (or the id shown by project_resolve) for the primary folder.",
        schema_fn: || schema::<ProjectFolderUpdateArgs>(),
    },
    ToolDef {
        name: "project_folder_remove",
        description: "Remove a folder from a project. Its indexed documents are kept. Use only when \
                      the user asks.",
        schema_fn: || schema::<ProjectFolderRemoveArgs>(),
    },
    // ── Kanban ────────────────────────────────────────────────────────────────
    ToolDef {
        name: "kanban_list_tasks",
        description: "List tasks with optional filters. \
                      Project filter: provide project_id, project_path, or project_name \
                      (priority: id > path > name); omit all to list across every project. \
                      task_status: todo|doing|done. priority: low|medium|high. module: one module. \
                      Default limit 50. Use kanban_get_task for full task description.",
        schema_fn: || schema::<KanbanListTasksArgs>(),
    },
    ToolDef {
        name: "kanban_get_task",
        description: "Get full task details by id: title, description, task_status, priority, due_date, project_id, tags.",
        schema_fn: || schema::<KanbanGetTaskArgs>(),
    },
    ToolDef {
        name: "kanban_create_task",
        description: "Create a task (task_status defaults to todo). \
                      Project is optional — provide project_id, project_path, or project_name \
                      (priority: id > path > name). If project_path is given and no project matches, \
                      a project is auto-created. \
                      Set created_by_name (your model name) and agent_context (why you created it). \
                      modules: ids or names of the project's modules the task belongs to.",
        schema_fn: || schema::<KanbanCreateTaskArgs>(),
    },
    ToolDef {
        name: "kanban_update_task",
        description: "Update task fields: title, description, task_status, priority, due_date, tags. \
                      Pass null to clear optional fields. \
                      To move a task to a different project, provide project_id, project_path, or \
                      project_name (priority: id > path > name); pass null to unassign \
                      (moving a task to another project clears its modules). modules replaces its modules.",
        schema_fn: || schema::<KanbanUpdateTaskArgs>(),
    },
    ToolDef {
        name: "kanban_move_task",
        description: "Move a task to todo|doing|done (field: task_status). Appended at bottom of target column.",
        schema_fn: || schema::<KanbanMoveTaskArgs>(),
    },
    ToolDef {
        name: "kanban_delete_task",
        description: "Permanently hard-delete a task by id (obtain id from kanban_list_tasks). \
                      This is irreversible — prefer kanban_move_task(id, 'done') to close tasks \
                      without losing history. Use delete only when the task was created by mistake \
                      or contains incorrect data.",
        schema_fn: || schema::<KanbanDeleteTaskArgs>(),
    },
    ToolDef {
        name: "kanban_next_task",
        description: "Get the next todo task (lowest position). Scope with project_id or path; \
                      omit for all projects. Returns id/title/priority/due/excerpt. \
                      Then call kanban_move_task(id, 'doing') to claim it before starting work.",
        schema_fn: || schema::<KanbanNextTaskArgs>(),
    },
    // ── Agent learnings ───────────────────────────────────────────────────────
    ToolDef {
        name: "learning_save",
        description: "Persist an agent-session learning (convention, error, pattern, gotcha) across sessions. \
                      For project decisions (with rationale, alternatives, and history), use knowledge_save \
                      with node_type=\"decision\" instead — do not save decisions here. \
                      category: convention|error|pattern|gotcha. \
                      scope: global (default) or project. \
                      Project resolution priority: project_id > project_path > project_name. \
                      If project_path is provided and no project matches, a project is auto-created. \
                      Set agent_name to your model name.",
        schema_fn: || schema::<LearningSaveArgs>(),
    },
    ToolDef {
        name: "learning_list",
        description: "List learnings. scope=project returns project + global combined. \
                      Project resolution priority: project_id > project_path > project_name. \
                      Filter by category: convention|error|pattern|gotcha. \
                      Call at session start to load context. Default limit 20, max 100.",
        schema_fn: || schema::<LearningListArgs>(),
    },
    ToolDef {
        name: "learning_search",
        description: "BM25 search over learnings. Use when encountering an error to find prior solutions. \
                      Project resolution priority: project_id > project_path > project_name; \
                      scopes to that project + globals when provided. Default limit 10, max 50.",
        schema_fn: || schema::<LearningSearchArgs>(),
    },
    ToolDef {
        name: "learning_update",
        description: "Update a learning's content, category, scope, or project_id \
                      (tri-state: omit=keep, null=clear, string=set). \
                      Call learning_list first to find the id.",
        schema_fn: || schema::<LearningUpdateArgs>(),
    },
    ToolDef {
        name: "learning_delete",
        description: "Delete a learning by id. Use when outdated or wrong.",
        schema_fn: || schema::<LearningDeleteArgs>(),
    },
    // ── Canvas ────────────────────────────────────────────────────────────────
    ToolDef {
        name: "canvas_get_state",
        description: "Read canvas state: widgets (id, type, x, y, w, h, window_state), theme, background. \
                      Call before canvas_set_layout to avoid closing user's open widgets.",
        schema_fn: || schema::<CanvasGetStateArgs>(),
    },
    ToolDef {
        name: "canvas_set_layout",
        description: "Declaratively set canvas layout — desktop applies only the diff. \
                      theme: dark|light|jarvis. background: none|aurora|jarvis|nebula|orb|fire-orb. \
                      widgets: complete desired list (absent = closed). \
                      Each widget: type (chat|knowledge|kanban|learnings|projects|sessions|settings|terminal|note), \
                      x, y, w, h, window_state (normal|minimized|maximized). \
                      Omit widgets to change only theme/background.",
        schema_fn: || schema::<CanvasSetLayoutArgs>(),
    },
    ToolDef {
        name: "canvas_open_project",
        description: "Show a project's desktop in Elodyne: every project has one desktop whose \
                      widgets (Kanban, knowledge graph) are scoped to it. The first time, it is \
                      created with the project's Kanban and graph; afterwards it reopens as the user \
                      left it. Use when the user asks to open or look at a project.",
        schema_fn: || schema::<CanvasOpenProjectArgs>(),
    },
    ToolDef {
        name: "canvas_send_event",
        description: "Push a real-time event to the canvas (no layout change). event_type options: \
                      'chat.inject'    → { message, session_id? } \
                      'data.changed'   → { resource: knowledge|kanban|learnings|projects|* } \
                      'agent.thinking' → { agent_name, thinking: true|false, task?, project_id?, task_id? } \
                      'agent.progress' → { agent_name, operation_id?, label, current, total, project_id?, task_id? } \
                      (current==total = done) \
                      'agent.activity' → { agent_name, action, detail?, project_id?, task_id? } \
                      Always include project_id (from project_resolve) and task_id when applicable.",
        schema_fn: || schema::<CanvasSendEventArgs>(),
    },
    // ── Work sessions ─────────────────────────────────────────────────────────
    ToolDef {
        name: "session_save",
        description: "Save a work session summary at the end of your work (or before context compaction). \
                      Write a markdown summary covering: tasks completed, key decisions, code changes, \
                      pending items. This persists across sessions so the user can review what was done. \
                      Call session_list at the start of a new session to load prior context.",
        schema_fn: || schema::<SessionSaveArgs>(),
    },
    ToolDef {
        name: "session_list",
        description: "List recent work sessions for a project, ordered by date (newest first). \
                      Call at session start to load prior work context. \
                      Provide project_id (preferred), project_path, or project_name to scope; \
                      omit all to list across all projects.",
        schema_fn: || schema::<SessionListArgs>(),
    },
    ToolDef {
        name: "session_read",
        description: "Read the full summary of a specific work session by id \
                      (obtain id from session_list).",
        schema_fn: || schema::<SessionReadArgs>(),
    },
    ToolDef {
        name: "session_delete",
        description: "Delete a work session record by id. \
                      Only deletes sessions owned by the current user. \
                      Use when a session was saved incorrectly or is no longer relevant.",
        schema_fn: || schema::<SessionDeleteArgs>(),
    },
    // ── Terminal ──────────────────────────────────────────────────────────────
    ToolDef {
        name: "terminal_exec",
        description: "Execute a shell command in the server environment and return stdout+stderr. \
                      cwd: working directory (absolute path, defaults to server cwd). \
                      timeout_secs: 1-120 (default 30). Output capped at 50 KB. \
                      Certain destructive operations are permanently blocked: mass deletion, \
                      disk formatting, system shutdown, privilege escalation, force-push, \
                      fork bombs, and credential exposure. \
                      Use for: build commands (cargo check, npm run build), tests, \
                      git status/log/diff, file inspection (ls, cat), directory creation, etc.",
        schema_fn: || schema::<TerminalExecArgs>(),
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
    "project_folder_add", "project_folder_update", "project_folder_remove",
];

const MODULE_WRITE_TOOLS: &[&str] = &[
    "module_create", "module_update", "module_delete",
];

const GOAL_WRITE_TOOLS: &[&str] = &[
    "goal_create", "goal_update", "goal_delete", "goal_link",
];

const REVIEW_WRITE_TOOLS: &[&str] = &["review_add"];

const PEOPLE_WRITE_TOOLS: &[&str] = &[
    "person_upsert", "person_merge",
];

const LEARNING_WRITE_TOOLS: &[&str] = &[
    "learning_save", "learning_update", "learning_delete",
];

const SESSION_WRITE_TOOLS: &[&str] = &[
    "session_save", "session_delete",
];

/// Map a write-tool name to its canvas resource key, if any.
fn tool_resource(name: &str) -> Option<&'static str> {
    if KNOWLEDGE_WRITE_TOOLS.contains(&name) { return Some("knowledge"); }
    if PROJECT_WRITE_TOOLS.contains(&name)   { return Some("projects"); }
    if MODULE_WRITE_TOOLS.contains(&name)    { return Some("modules"); }
    if PEOPLE_WRITE_TOOLS.contains(&name)    { return Some("people"); }
    if GOAL_WRITE_TOOLS.contains(&name)      { return Some("goals"); }
    if REVIEW_WRITE_TOOLS.contains(&name)    { return Some("reviews"); }
    if KANBAN_WRITE_TOOLS.contains(&name)    { return Some("kanban"); }
    if LEARNING_WRITE_TOOLS.contains(&name)  { return Some("learnings"); }
    if SESSION_WRITE_TOOLS.contains(&name)   { return Some("sessions"); }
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
        // project_delete cascades to tasks and learnings — invalidate those views too.
        if name == "project_delete" {
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "kanban");
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "learnings");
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
/// resolution is the common path (learning_save, kanban_create_task,
/// knowledge_save when node_type="decision").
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

/// Like `resolve_project_arg`, but a project reference is required.
async fn require_project_arg(args: &Value, state: &AppState) -> Result<String, String> {
    resolve_project_arg(args, state).await?
        .ok_or_else(|| "provide project_id, project_path or project_name".to_string())
}

/// Reads an optional array-of-strings arg (`modules`). `None` when absent.
fn string_list_arg(args: &Value, key: &str) -> Result<Option<Vec<String>>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => items.iter()
            .map(|v| v.as_str().map(str::to_string).ok_or_else(|| format!("'{key}' must be a list of strings")))
            .collect::<Result<Vec<_>, _>>()
            .map(Some),
        Some(_) => Err(format!("'{key}' must be a list of strings")),
    }
}

/// Resolves module references (ids or names) against `project_id`.
async fn resolve_modules(
    state:      &AppState,
    project_id: Option<&str>,
    refs:       &[String],
) -> Result<Vec<String>, String> {
    state.modules.resolve_module_refs(&state.user_id, project_id, refs).await.map_err(|e| e.to_string())
}

/// Resolves an optional `module` filter arg (id or name). A name needs the project;
/// an id finds its project on its own.
async fn resolve_module_filter(
    args:       &Value,
    state:      &AppState,
    project_id: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(raw) = args.get("module").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    let project = match project_id {
        Some(p) => p.to_string(),
        None => state.modules.get(&state.user_id, raw).await
            .map_err(|e| e.to_string())?
            .map(|m| m.project_id)
            .ok_or_else(|| format!(
                "module '{raw}' not found — to filter by module name, also pass project_id/project_path/project_name"
            ))?,
    };
    let ids = resolve_modules(state, Some(&project), &[raw.to_string()]).await?;
    Ok(ids.into_iter().next())
}

/// What a goal's terms matched, so the agent sees at once whether they fit the way the team
/// really words its commits. Empty for goals without terms (a phase gets its progress from its
/// items).
async fn goal_link_feedback(state: &AppState, user_id: &str, goal: &elodyne_memory::Goal) -> String {
    if goal.terms.is_empty() {
        return String::new();
    }
    if goal.commits == 0 {
        return " | its terms match no commit yet: if work on it is expected, read project_activity and adjust \
                 the terms (the team may word it differently, or in another language)".to_string();
    }
    let recent = state.activity
        .list(user_id, &goal.project_id, elodyne_memory::ActivityFilter {
            goal_id: Some(goal.id.clone()), limit: Some(3), ..Default::default()
        })
        .await
        .unwrap_or_default();
    let titles: Vec<String> = recent.iter()
        .map(|e| format!("\"{}\"", e.title.chars().take(70).collect::<String>()))
        .collect();
    format!(" | terms matched {} commit(s), latest: {}", goal.commits, titles.join("; "))
}

/// Makes a person responsible for a goal (`maintains` link), once.
async fn add_goal_owner(state: &AppState, goal_id: &str, owner: &str) -> Result<(), String> {
    let person = crate::routes::people::resolve_author_ref(state, owner).await.map_err(|e| e.to_string())?;
    let already = state.store.get_backlinks(goal_id).await.map_err(|e| e.to_string())?
        .iter().any(|l| l.from_id == person && l.relation_type == "maintains");
    if !already {
        state.store.create_link(&person, goal_id, elodyne_memory::RelationType::Maintains, None)
            .await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Resolves an optional `author` write arg (creates unknown people).
async fn author_arg(args: &Value, state: &AppState) -> Result<Option<String>, String> {
    match args.get("author") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(r)) => crate::routes::people::resolve_author_ref(state, r).await
            .map(Some).map_err(|e| e.to_string()),
        Some(_) => Err("'author' must be a string".to_string()),
    }
}

/// `author` on update tools: absent keeps, `null` clears, a string sets.
async fn author_patch_arg(args: &Value, state: &AppState) -> Result<Option<Option<String>>, String> {
    match args.get("author") {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(_) => author_arg(args, state).await.map(Some),
    }
}

/// Resolves an optional `author` filter arg without creating anyone.
async fn author_filter_arg(args: &Value, state: &AppState) -> Result<Option<String>, String> {
    let Some(raw) = args.get("author").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) else {
        return Ok(None);
    };
    crate::routes::people::find_author_ref(state, raw).await
        .map_err(|e| e.to_string())?
        .map(Some)
        .ok_or_else(|| format!("unknown person '{raw}' — see person_list"))
}

fn format_person(p: &elodyne_memory::Person) -> String {
    let mut extra = Vec::new();
    if p.is_self { extra.push("you".to_string()); }
    if p.auto_created { extra.push("auto-created".to_string()); }
    if !p.aliases.is_empty() { extra.push(format!("aliases: {}", p.aliases.join(", "))); }
    if !p.emails.is_empty() { extra.push(format!("emails: {}", p.emails.join(", "))); }
    let extra = if extra.is_empty() { String::new() } else { format!(" ({})", extra.join("; ")) };
    format!("- [{}] {}{extra}", p.id, p.name)
}

/// Parses the `paths` arg of module_create / module_update.
fn module_paths_arg(args: &Value) -> Result<Option<Vec<elodyne_memory::ModulePath>>, String> {
    match args.get("paths") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => serde_json::from_value(v.clone())
            .map(Some)
            .map_err(|e| format!("'paths' must be a list of {{root, glob}}: {e}")),
    }
}

fn format_roots(roots: &[elodyne_memory::ProjectRoot]) -> String {
    if roots.is_empty() {
        return "  (no folders)".to_string();
    }
    roots.iter().map(|r| {
        let role = match r.role {
            elodyne_memory::RootRole::Primary   => "primary (code)",
            elodyne_memory::RootRole::Documents => "documents",
        };
        let indexed = if r.index_documents { ", documents indexed" } else { "" };
        format!("  - {} [{role}{indexed}] {} — {}", r.id, r.label, r.path)
    }).collect::<Vec<_>>().join("\n")
}

fn format_folder_result(project: &elodyne_memory::Project, warnings: &[String]) -> String {
    let mut out = format!("Folders of '{}':\n{}", project.name, format_roots(&project.roots));
    for w in warnings {
        out.push_str(&format!("\nWARNING: {w}"));
    }
    out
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
                format!("  - id: {} (name: '{}'{})", c.id, c.name, path_str)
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
        let raw = v.get(key)?;
        serde_json::from_value(raw.clone()).map_err(|e| {
            tracing::debug!(key, %e, "tool arg present but failed to deserialize");
            e
        }).ok()
    }

    match name {
        "knowledge_search" => {
            let query: String = get(&args, "query").ok_or("missing 'query'")?;
            let limit: usize = get::<u32>(&args, "limit").unwrap_or(10).min(50) as usize;
            let project_id = resolve_project_arg(&args, state).await?;
            let module_id = resolve_module_filter(&args, state, project_id.as_deref()).await?;
            let author_id = author_filter_arg(&args, state).await?;
            let provider = state.embedding_provider.read().await.clone();
            let scope = elodyne_memory::SearchScope {
                project_id: project_id.as_deref(),
                module_id:  module_id.as_deref(),
                author_id:  author_id.as_deref(),
            };
            let hits = store.search_hybrid(&query, user_id, limit, scope, provider)
                .await.map_err(|e| e.to_string())?;
            if hits.is_empty() {
                return Ok("No results found.".to_string());
            }
            let lines: Vec<String> = hits.iter().map(|h| {
                let proj = h.node.project_id.as_deref()
                    .map(|p| format!(" project:{p}"))
                    .unwrap_or_default();
                format!("- [{}] {} [{}]{} (score: {:.2})", h.node.id, h.node.title, h.node.node_type, proj, h.score)
            }).collect();
            Ok(format!("Found {} result(s):\n{}", hits.len(), lines.join("\n")))
        }

        "knowledge_read" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match store.get_node(&id).await.map_err(|e| e.to_string())? {
                None => Err(format!("node '{id}' not found")),
                Some(node) => {
                    let tags = if node.tags.is_empty() { "none".to_string() } else { node.tags.join(", ") };
                    let proj = node.project_id.as_deref()
                        .map(|p| format!(" | Project: {p}"))
                        .unwrap_or_default();
                    let author = match node.author_id.as_deref() {
                        Some(aid) => state.people.get(user_id, aid).await.ok().flatten()
                            .map(|p| format!(" | Author: {} ({aid})", p.name))
                            .unwrap_or_default(),
                        None => String::new(),
                    };
                    let modules = if node.module_ids.is_empty() {
                        String::new()
                    } else {
                        format!(" | Modules: {}", node.module_ids.join(", "))
                    };
                    Ok(format!(
                        "# {}\n\nType: {} | Status: {} | Tags: {}{}{}{}\n\n{}",
                        node.title, node.node_type, node.status, tags, proj, author, modules, node.content
                    ))
                }
            }
        }

        "knowledge_get_tree" => {
            let user = state.users.get().await.map_err(|e| e.to_string())?;
            let root_id = user
                .and_then(|u| u.root_node_id)
                .ok_or("user has no root node — complete onboarding first")?;
            let inbox = state.store.get_inbox_node(user_id).await
                .ok().flatten();
            let tree = state.store.get_tree(&root_id, 3).await.map_err(|e| e.to_string())?;
            let inbox_info = inbox.map(|n| format!("\n\nInbox node id (for unclassified nodes): {}", n.id))
                .unwrap_or_default();
            Ok(format!("{}{inbox_info}", serde_json::to_string_pretty(&tree).unwrap_or_default()))
        }

        "knowledge_save" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let content: String = get(&args, "content").ok_or("missing 'content'")?;
            let node_type_str: String = get(&args, "node_type").unwrap_or_else(|| "atomic".to_string());
            let tags: Vec<String> = get(&args, "tags").unwrap_or_default();
            let links: Vec<String> = get(&args, "links").unwrap_or_default();
            let created_by_name: Option<String> = get(&args, "created_by_name");
            let agent_context: Option<String> = get(&args, "agent_context");
            let parent_id: Option<String> = get(&args, "parent_id");
            let properties_arg: Option<serde_json::Value> = get(&args, "properties");
            crate::routes::knowledge::validate_properties(&properties_arg)?;
            let properties = properties_arg.unwrap_or_else(|| serde_json::Value::Object(Default::default()));

            let node_type = elodyne_memory::NodeType::try_from(node_type_str.as_str())
                .map_err(|e| e.to_string())?;

            if node_type == elodyne_memory::NodeType::Module {
                return Err("use module_create to create modules".to_string());
            }
            if node_type == elodyne_memory::NodeType::Daily && links.is_empty() {
                return Err(
                    "daily notes must be linked to at least one existing node. \
                     Use knowledge_search to find a relevant node (project, person, concept, etc.) \
                     and include its id in the 'links' field.".to_string()
                );
            }

            // Only 'decision' auto-creates a project from project_path — mirrors learning_save's
            // scope="project" gate. Other node_types may still scope to an *existing* project,
            // but a stray project_path on an unrelated note (e.g. node_type="person") should not
            // silently spawn a new project.
            let project_id = if node_type == elodyne_memory::NodeType::Decision {
                resolve_project_arg_or_auto_create(&args, state).await?
                    .map(|(id, _auto_created)| id)
            } else {
                resolve_project_arg(&args, state).await?
            };

            let module_refs = string_list_arg(&args, "modules")?.unwrap_or_default();
            let module_ids = resolve_modules(state, project_id.as_deref(), &module_refs).await?;
            let author_id = author_arg(&args, state).await?;

            let embedding = crate::routes::knowledge::embed_node_text(state, &title, &content).await;
            let new_node = elodyne_memory::NewKnowledgeNode {
                title: title.clone(),
                content,
                node_type,
                tags,
                aliases: vec![],
                properties,
                embedding,
                user_id: user_id.to_string(),
                project_id,
                parent_id: parent_id.clone(),
                module_ids,
                author_id,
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

            let parent_info = parent_id.as_deref().map(|p| format!(" → parent: {p}")).unwrap_or_default();
            if linked > 0 {
                Ok(format!("Saved: '{}' (id: {}){parent_info} — linked to {} node(s)", node.title, node.id, linked))
            } else {
                Ok(format!("Saved: '{}' (id: {}){parent_info}", node.title, node.id))
            }
        }

        "knowledge_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let title_arg: Option<String> = get(&args, "title");
            let content_arg: Option<String> = get(&args, "content");
            let node_type_arg: Option<String> = get(&args, "node_type");
            if matches!(node_type_arg.as_deref(), Some("project" | "module")) {
                return Err("node_type 'project'/'module' cannot be set with knowledge_update".to_string());
            }

            let module_ids = match string_list_arg(&args, "modules")? {
                None => None,
                Some(refs) => {
                    let node = store.get_node(&id).await.map_err(|e| e.to_string())?
                        .ok_or_else(|| format!("node '{id}' not found"))?;
                    Some(resolve_modules(state, node.project_id.as_deref(), &refs).await?)
                }
            };

            let author_id = author_patch_arg(&args, state).await?;

            let embedding = crate::routes::knowledge::embed_for_update(
                state, &id, title_arg.as_deref(), content_arg.as_deref(),
            ).await;

            let patch = elodyne_memory::NodePatch {
                title: title_arg,
                content: content_arg,
                node_type: node_type_arg,
                status: get(&args, "status"),
                tags: get(&args, "tags"),
                aliases: None,
                properties: None,
                embedding,
                project_id: None,
                parent_id: get(&args, "parent_id"),
                module_ids,
                author_id,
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
            let project_id = resolve_project_arg(&args, state).await?;
            let module_id = resolve_module_filter(&args, state, project_id.as_deref()).await?;
            let author_id = author_filter_arg(&args, state).await?;
            let filter = elodyne_memory::NodeFilter {
                user_id: Some(user_id.to_string()),
                node_type: get(&args, "node_type"),
                tag: get(&args, "tag"),
                status: get(&args, "status").or(Some("active".to_string())),
                title_contains: get(&args, "title_contains"),
                project_id,
                module_id,
                author_id,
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
            let link_id: String = get(&args, "link_id").ok_or("missing 'link_id' (graph edge UUID, obtain from knowledge_edges)")?;
            match store.delete_link(&link_id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Deleted link '{link_id}'")),
                false => Err(format!("link '{link_id}' not found")),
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
                if let Some(ref pid) = project_id {
                    crate::routes::projects::link_project_to_hub(state.clone(), pid.clone()).await;
                }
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
            let limit: usize  = get::<u32>(&args, "limit").unwrap_or(10).min(50) as usize;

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

            match state.learnings.update(&id, &state.user_id, patch).await.map_err(|e| e.to_string())? {
                Some(l) => Ok(format!("Updated learning '{}' ({}/{})", l.id, l.scope, l.category)),
                None    => Err(format!("learning '{id}' not found")),
            }
        }

        "learning_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.learnings.delete(&id, &state.user_id).await.map_err(|e| e.to_string())? {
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

        "canvas_open_project" => {
            let project_id = require_project_arg(&args, state).await?;
            let project = state.projects.get(&project_id).await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("project '{project_id}' not found"))?;
            let msg = json!({
                "type": "event",
                "event_type": "project.open",
                "payload": { "project_id": project.id, "name": project.name },
            }).to_string();
            let clients = state.canvas_channel.send(msg).unwrap_or(0);
            if clients == 0 {
                Err("No desktop client connected.".to_string())
            } else {
                Ok(format!("Opened the desktop of '{}'.", project.name))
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

        "goal_list" => {
            let project_id = require_project_arg(&args, state).await?;
            let goals = state.goals.list(user_id, &project_id).await.map_err(|e| e.to_string())?;
            if goals.is_empty() {
                return Ok("This project has no goals yet. Build them with goal_create (from the \
                           project's plan if it has one, otherwise propose them).".to_string());
            }
            let people = state.people.list(user_id).await.map_err(|e| e.to_string())?;
            let name = |id: &str| people.iter().find(|p| p.id == id).map_or_else(|| id.to_string(), |p| p.name.clone());
            let depth_of = |g: &elodyne_memory::Goal| {
                let mut d = 0;
                let mut cur = g.parent_id.clone();
                while let Some(p) = cur {
                    d += 1;
                    cur = goals.iter().find(|x| x.id == p).and_then(|x| x.parent_id.clone());
                    if d > 8 { break; }
                }
                d
            };
            let lines: Vec<String> = goals.iter().map(|g| {
                let mut extra = Vec::new();
                if g.status_override.is_some() { extra.push("set by hand".to_string()); }
                if g.commits > 0 { extra.push(format!("{} commit(s)", g.commits)); }
                if let Some(last) = &g.last_activity_at { extra.push(format!("last {}", last.get(..10).unwrap_or(last))); }
                let t = &g.tasks;
                if t.todo + t.doing + t.done > 0 { extra.push(format!("tasks {}/{} done", t.done, t.todo + t.doing + t.done)); }
                if !g.owner_ids.is_empty() {
                    extra.push(format!("owner {}", g.owner_ids.iter().map(|o| name(o)).collect::<Vec<_>>().join(", ")));
                }
                if !g.contributor_ids.is_empty() {
                    extra.push(format!("by {}", g.contributor_ids.iter().map(|o| name(o)).collect::<Vec<_>>().join(", ")));
                }
                if let Some(d) = &g.due_date { extra.push(format!("due {d}")); }
                let flags = format!("{}{}", if g.overlap { " ⚠ overlap" } else { "" }, if g.stalled { " ⏸ stalled" } else { "" });
                format!("{}- [{}] {} — {}{flags}{}",
                    "  ".repeat(depth_of(g)), g.id, g.title, g.status.as_str(),
                    if extra.is_empty() { String::new() } else { format!(" · {}", extra.join(" · ")) })
            }).collect();
            Ok(format!("{} goal(s):\n{}", goals.len(), lines.join("\n")))
        }

        "goal_create" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let project_id = require_project_arg(&args, state).await?;
            let parent_id = match get::<String>(&args, "parent") {
                Some(r) => Some(state.goals.resolve_ref(user_id, &project_id, &r).await.map_err(|e| e.to_string())?),
                None => None,
            };
            let input = elodyne_memory::NewGoal {
                user_id: user_id.to_string(), project_id, parent_id, title,
                description: get(&args, "description"),
                terms: string_list_arg(&args, "terms")?.unwrap_or_default(),
                position: None, due_date: get(&args, "due_date"), source: get(&args, "source"),
                created_by: Some("agent".to_string()), created_by_name: get(&args, "created_by_name"),
            };
            let goal = state.goals.create(input).await.map_err(|e| e.to_string())?;
            if let Some(owner) = get::<String>(&args, "owner") {
                add_goal_owner(state, &goal.id, &owner).await?;
            }
            let feedback = goal_link_feedback(state, user_id, &goal).await;
            Ok(format!("Created goal '{}' (id: {}) — {}{feedback}", goal.title, goal.id, goal.status.as_str()))
        }

        "goal_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let current = state.goals.get(user_id, &id).await.map_err(|e| e.to_string())?
                .ok_or_else(|| format!("goal '{id}' not found"))?;
            let parent_id = match args.get("parent") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(r)) => Some(Some(
                    state.goals.resolve_ref(user_id, &current.project_id, r).await.map_err(|e| e.to_string())?,
                )),
                Some(_) => return Err("'parent' must be a string or null".to_string()),
            };
            let status_override = match get::<String>(&args, "status") {
                Some(s) => Some(crate::routes::goals::parse_status(Some(&s)).map_err(|e| e.to_string())?),
                None => None,
            };
            let due_date = match args.get("due_date") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(d)) => Some(Some(d.clone())),
                Some(_) => return Err("'due_date' must be a string or null".to_string()),
            };
            let patch = elodyne_memory::GoalPatch {
                title: get(&args, "title"), description: get(&args, "description"), parent_id,
                terms: string_list_arg(&args, "terms")?, status_override, position: None, due_date,
            };
            let goal = state.goals.update(user_id, &id, patch).await.map_err(|e| e.to_string())?
                .ok_or_else(|| format!("goal '{id}' not found"))?;
            if let Some(owner) = get::<String>(&args, "owner") {
                add_goal_owner(state, &goal.id, &owner).await?;
            }
            let feedback = goal_link_feedback(state, user_id, &goal).await;
            Ok(format!("Updated goal '{}' — {}{feedback}", goal.title, goal.status.as_str()))
        }

        "goal_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.goals.delete(user_id, &id).await.map_err(|e| e.to_string())? {
                true => Ok(format!("Deleted goal '{id}' (its work was kept)")),
                false => Err(format!("goal '{id}' not found")),
            }
        }

        "goal_link" => {
            let goal_ref: String = get(&args, "goal").ok_or("missing 'goal'")?;
            let unlink = get::<bool>(&args, "unlink").unwrap_or(false);
            let goal = state.goals.get(user_id, &goal_ref).await.map_err(|e| e.to_string())?
                .ok_or_else(|| format!("goal '{goal_ref}' not found — use its id from goal_list"))?;
            let mut done = Vec::new();
            if let Some(shas) = string_list_arg(&args, "shas")? {
                let n = state.goals.link_activity(user_id, &goal.id, &shas, unlink).await.map_err(|e| e.to_string())?;
                done.push(format!("{n} commit(s)"));
            }
            if let Some(nodes) = string_list_arg(&args, "node_ids")? {
                let mut n = 0;
                for node in &nodes {
                    if unlink {
                        for link in store.get_edges(node).await.map_err(|e| e.to_string())? {
                            if link.to_id == goal.id && link.relation_type == "contributes_to" {
                                store.delete_link(&link.id).await.map_err(|e| e.to_string())?;
                                n += 1;
                            }
                        }
                    } else {
                        store.create_link(node, &goal.id, elodyne_memory::RelationType::ContributesTo, None)
                            .await.map_err(|e| e.to_string())?;
                        n += 1;
                    }
                }
                done.push(format!("{n} node(s)"));
            }
            if done.is_empty() {
                return Err("give shas and/or node_ids".to_string());
            }
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "activity");
            Ok(format!("{} {} {} goal '{}'", if unlink { "Unlinked" } else { "Linked" }, done.join(" and "),
                if unlink { "from" } else { "to" }, goal.title))
        }

        "review_list" => {
            let project_id = require_project_arg(&args, state).await?;
            let items = state.reviews.list(user_id, &project_id, Some(elodyne_memory::ReviewState::Open))
                .await.map_err(|e| e.to_string())?;
            if items.is_empty() {
                return Ok("The review inbox is empty.".to_string());
            }
            let lines: Vec<String> = items.iter().map(|i| format!(
                "- [{}] {} (raised by {})", i.kind.as_str(), i.title,
                i.created_by_name.as_deref().unwrap_or(&i.created_by),
            )).collect();
            Ok(format!("{} item(s) waiting for the user:
{}", items.len(), lines.join("
")))
        }

        "review_add" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let project_id = require_project_arg(&args, state).await?;
            let node_id: Option<String> = get(&args, "node_id");
            let mut payload = serde_json::json!({});
            let kind = if let Some(node_id) = &node_id {
                let node = store.get_node(node_id).await.map_err(|e| e.to_string())?
                    .ok_or_else(|| format!("node '{node_id}' not found"))?;
                if node.project_id.as_deref() != Some(project_id.as_str()) {
                    return Err("that node doesn't belong to this project".to_string());
                }
                payload["node_id"] = serde_json::json!(node.id);
                if let Some(goal) = get::<String>(&args, "suggested_goal") {
                    let id = state.goals.resolve_ref(user_id, &project_id, &goal).await.map_err(|e| e.to_string())?;
                    payload["suggested_goal_id"] = serde_json::json!(id);
                }
                if let Some(modules) = string_list_arg(&args, "suggested_modules")? {
                    let ids = state.modules.resolve_module_refs(user_id, Some(&project_id), &modules)
                        .await.map_err(|e| e.to_string())?;
                    payload["suggested_module_ids"] = serde_json::json!(ids);
                }
                elodyne_memory::ReviewKind::Placement
            } else {
                elodyne_memory::ReviewKind::Question
            };
            let item = state.reviews.add(elodyne_memory::NewReview {
                user_id: user_id.to_string(), project_id, kind, title,
                detail: get(&args, "detail"), key: None, payload,
                created_by: "agent".to_string(), created_by_name: get(&args, "created_by_name"),
                agent_context: get(&args, "agent_context"),
            }).await.map_err(|e| e.to_string())?;
            Ok(format!("Added to the review inbox: '{}'. The user resolves it with one click.", item.title))
        }

        "project_activity" => {
            const DEFAULT_DAYS: u32 = 14;
            const DEFAULT_LIMIT: u32 = 50;
            const MAX_LIMIT: u32 = 300;
            const MAX_BRANCHES_SHOWN: usize = 15;

            let project_id = require_project_arg(&args, state).await?;
            let refresh = crate::routes::activity::refresh_if_stale(state, &project_id).await;
            let import_error = refresh.error;
            let importing = refresh.importing;

            let days = get::<u32>(&args, "days").unwrap_or(DEFAULT_DAYS).max(1);
            let since = (chrono::Utc::now() - chrono::Duration::days(i64::from(days))).to_rfc3339();
            let person_id = author_filter_arg(&args, state).await?;
            let module_id = resolve_module_filter(&args, state, Some(&project_id)).await?;
            let goal_id = match get::<String>(&args, "goal") {
                Some(r) => Some(state.goals.resolve_ref(user_id, &project_id, &r).await.map_err(|e| e.to_string())?),
                None => None,
            };
            let unlinked = get::<bool>(&args, "unlinked").unwrap_or(false);
            let limit = get::<u32>(&args, "limit").unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT) as usize;
            let filter = elodyne_memory::ActivityFilter {
                since: Some(since), until: None, person_id, module_id, goal_id, unlinked, limit: Some(limit),
            };
            let goals = state.goals.list(user_id, &project_id).await.map_err(|e| e.to_string())?;
            let goal_names = |ids: &[String]| ids.iter()
                .filter_map(|id| goals.iter().find(|g| &g.id == id).map(|g| g.title.clone()))
                .collect::<Vec<_>>();
            let events = state.activity.list(user_id, &project_id, filter).await.map_err(|e| e.to_string())?;
            let branches = state.activity.list_branches(user_id, &project_id).await.map_err(|e| e.to_string())?;
            let people = state.people.list(user_id).await.map_err(|e| e.to_string())?;
            let modules = state.modules.list(user_id, &project_id).await.map_err(|e| e.to_string())?;
            let who = |pid: &Option<String>, fallback: &str| pid.as_deref()
                .and_then(|id| people.iter().find(|p| p.id == id))
                .map_or_else(|| fallback.to_string(), |p| p.name.clone());
            let module_names = |ids: &[String]| ids.iter()
                .filter_map(|id| modules.iter().find(|m| &m.id == id).map(|m| m.title.clone()))
                .collect::<Vec<_>>();

            let mut out = Vec::new();
            if let Some(e) = &import_error {
                out.push(format!("(git import note: {e})"));
            }
            if importing {
                out.push("(the git history is still being read in the background: what follows may be \
                          incomplete — ask again in a minute before drawing conclusions)".to_string());
            }
            if events.is_empty() {
                out.push(format!("No commits in the last {days} day(s) with these filters."));
            } else {
                out.push(format!("{} event(s) in the last {days} day(s), newest first:", events.len()));
                let mut current_day = String::new();
                for e in &events {
                    let day = e.occurred_at.get(..10).unwrap_or(&e.occurred_at).to_string();
                    if day != current_day {
                        out.push(format!("\n{day}"));
                        current_day = day;
                    }
                    let mods = module_names(&e.module_ids);
                    let mods = if mods.is_empty() { String::new() } else { format!(" [{}]", mods.join(", ")) };
                    let gs = goal_names(&e.goal_ids);
                    let mods = if gs.is_empty() { mods } else { format!("{mods} → {}", gs.join(", ")) };
                    let merge = if e.kind == elodyne_memory::ACTIVITY_KIND_MERGE { " (merge)" } else { "" };
                    out.push(format!(
                        "  {} · {}{merge}: {}{mods} — {} file(s)",
                        &e.sha[..e.sha.len().min(if unlinked { 12 } else { 9 })], who(&e.person_id, &e.author_name), e.title, e.files_total
                    ));
                }
            }
            if !branches.is_empty() {
                out.push("\nActive branches (most recent first):".to_string());
                for b in branches.iter().take(MAX_BRANCHES_SHOWN) {
                    let day = b.last_commit_at.get(..10).unwrap_or(&b.last_commit_at);
                    out.push(format!("  {} — {} · {day} · {}", b.name, who(&b.person_id, &b.author_name), b.title));
                }
            }
            Ok(out.join("\n"))
        }

        "project_git_refresh" => {
            let project_id = require_project_arg(&args, state).await?;
            let fetch = get::<bool>(&args, "fetch").unwrap_or(false);
            let summary = crate::routes::activity::import_detached(state, &project_id, fetch).await?;
            Ok(format!(
                "Imported {} commit(s) and {} active branch(es){}.",
                summary.commits, summary.branches, if summary.fetched { " after git fetch" } else { "" }
            ))
        }

        "person_list" => {
            let project_id = resolve_project_arg(&args, state).await?;
            crate::routes::people::self_person_id(state).await.map_err(|e| e.to_string())?;
            let people = match project_id.as_deref() {
                Some(pid) => state.people.list_for_project(user_id, pid).await,
                None => state.people.list(user_id).await,
            }.map_err(|e| e.to_string())?;
            if people.is_empty() {
                return Ok("No people found.".to_string());
            }
            let lines: Vec<String> = people.iter().map(format_person).collect();
            Ok(format!("{} person(s):\n{}", people.len(), lines.join("\n")))
        }

        "person_upsert" => {
            let input = elodyne_memory::PersonUpsert {
                id:      get(&args, "id"),
                name:    get(&args, "name"),
                aliases: string_list_arg(&args, "aliases")?,
                emails:  string_list_arg(&args, "emails")?,
            };
            let creating = input.id.is_none();
            let person = state.people.upsert(user_id, input).await.map_err(|e| e.to_string())?;
            let verb = if creating { "Created" } else { "Updated" };
            Ok(format!("{verb} person:\n{}", format_person(&person)))
        }

        "person_merge" => {
            let from: String = get(&args, "from").ok_or("missing 'from'")?;
            let into: String = get(&args, "into").ok_or("missing 'into'")?;
            let person = state.people.merge(user_id, &from, &into).await.map_err(|e| e.to_string())?;
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "knowledge");
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "kanban");
            Ok(format!("Merged into:\n{}", format_person(&person)))
        }

        "module_list" => {
            let project_id = require_project_arg(&args, state).await?;
            let overview = state.modules.overview(user_id, &project_id).await.map_err(|e| e.to_string())?;
            if overview.modules.is_empty() {
                return Ok("This project has no modules.".to_string());
            }
            let people = state.people.list(user_id).await.map_err(|e| e.to_string())?;
            let person_name = |id: &str| people.iter()
                .find(|p| p.id == id)
                .map(|p| p.name.clone())
                .unwrap_or_else(|| id.to_string());
            let title_of = |id: &str| overview.modules.iter()
                .find(|m| m.id == id)
                .map(|m| m.title.clone())
                .unwrap_or_else(|| id.to_string());
            let lines: Vec<String> = overview.modules.iter().map(|m| {
                let paths = if m.paths.is_empty() {
                    String::new()
                } else {
                    let p: Vec<String> = m.paths.iter().map(|p| format!("{}:{}", p.root, p.glob)).collect();
                    format!(" paths: {}", p.join(", "))
                };
                let rels: Vec<String> = overview.relations.iter()
                    .filter(|r| r.from_id == m.id)
                    .map(|r| format!("{} → {}", r.relation_type, title_of(&r.to_id)))
                    .collect();
                let rels = if rels.is_empty() { String::new() } else { format!(" | {}", rels.join("; ")) };
                let maintainers: Vec<String> = overview.maintainers.iter()
                    .filter(|r| r.to_id == m.id)
                    .map(|r| person_name(&r.from_id))
                    .collect();
                let maintainers = if maintainers.is_empty() {
                    String::new()
                } else {
                    format!(" | maintained by {}", maintainers.join(", "))
                };
                format!("- [{}] {}{paths}{rels}{maintainers}", m.id, m.title)
            }).collect();
            Ok(format!("{} module(s):\n{}", overview.modules.len(), lines.join("\n")))
        }

        "module_create" => {
            let name: String = get(&args, "name").ok_or("missing 'name'")?;
            let project_id = require_project_arg(&args, state).await?;
            let input = elodyne_memory::NewModule {
                user_id:         user_id.to_string(),
                project_id,
                title:           name,
                description:     get(&args, "description"),
                paths:           module_paths_arg(&args)?.unwrap_or_default(),
                created_by:      Some("agent".to_string()),
                created_by_name: get(&args, "created_by_name"),
            };
            let module = state.modules.create(input).await.map_err(|e| e.to_string())?;
            Ok(format!("Created module '{}' (id: {})", module.title, module.id))
        }

        "module_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            let patch = elodyne_memory::ModulePatch {
                title:       get(&args, "name"),
                description: get(&args, "description"),
                paths:       module_paths_arg(&args)?,
            };
            match state.modules.update(user_id, &id, patch).await.map_err(|e| e.to_string())? {
                Some(m) => Ok(format!("Updated module '{}' (id: {})", m.title, m.id)),
                None    => Err(format!("module '{id}' not found")),
            }
        }

        "module_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.modules.delete(user_id, &id).await.map_err(|e| e.to_string())? {
                true  => {
                    crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "kanban");
                    Ok(format!("Deleted module '{id}' (its members were kept)"))
                }
                false => Err(format!("module '{id}' not found")),
            }
        }

        "project_folder_add" => {
            let path: String = get(&args, "path").ok_or("missing 'path'")?;
            let project_id = require_project_arg(&args, state).await?;
            let input = elodyne_memory::NewProjectRoot {
                id:              None,
                path,
                label:           get(&args, "label"),
                role:            elodyne_memory::RootRole::Documents,
                index_documents: get(&args, "index_documents").unwrap_or(false),
                exclude:         get(&args, "exclude").unwrap_or_default(),
            };
            match state.projects.add_root(&project_id, input).await.map_err(|e| e.to_string())? {
                Some((p, warnings)) => Ok(format_folder_result(&p, &warnings)),
                None => Err(format!("project '{project_id}' not found")),
            }
        }

        "project_folder_update" => {
            let root_id: String = get(&args, "root_id").ok_or("missing 'root_id'")?;
            let project_id = require_project_arg(&args, state).await?;
            let patch = elodyne_memory::ProjectRootPatch {
                path:            get(&args, "path"),
                label:           get(&args, "label"),
                index_documents: get(&args, "index_documents"),
                exclude:         get(&args, "exclude"),
            };
            match state.projects.update_root(&project_id, &root_id, patch).await.map_err(|e| e.to_string())? {
                Some((p, warnings)) => Ok(format_folder_result(&p, &warnings)),
                None => Err(format!("folder '{root_id}' not found in project '{project_id}'")),
            }
        }

        "project_folder_remove" => {
            let root_id: String = get(&args, "root_id").ok_or("missing 'root_id'")?;
            let project_id = require_project_arg(&args, state).await?;
            match state.projects.remove_root(&project_id, &root_id).await.map_err(|e| e.to_string())? {
                Some(p) => Ok(format_folder_result(&p, &[])),
                None => Err(format!("folder '{root_id}' not found in project '{project_id}'")),
            }
        }

        "project_list" => {
            let items = state.projects.list(user_id).await.map_err(|e| e.to_string())?;
            if items.is_empty() {
                return Ok("No projects found.".to_string());
            }
            let lines: Vec<String> = items.iter().map(|p| {
                let path_str = p.path.as_deref().map(|p| format!(" [path: {p}]")).unwrap_or_default();
                format!("- [{}] {}{}", p.id, p.name, path_str)
            }).collect();
            Ok(format!("{} project(s):\n{}", items.len(), lines.join("\n")))
        }

        "project_create" => {
            let name: String = get(&args, "name").ok_or("missing 'name'")?;
            let color: Option<String>      = get(&args, "color");
            let description: Option<String> = get(&args, "description");
            let stack: Option<String>       = get(&args, "stack");
            let conventions: Option<String> = get(&args, "conventions");
            let input = elodyne_memory::NewProject {
                user_id:     user_id.to_string(),
                name:        name.clone(),
                color:       color.clone(),
                path:        get(&args, "path"),
                description,
                stack,
                conventions,
            };
            let project = state.projects.create(input).await.map_err(|e| e.to_string())?;
            crate::routes::projects::link_project_to_hub(state.clone(), project.id.clone()).await;
            Ok(format!("Created project '{}' (id: {})", project.name, project.id))
        }

        "project_update" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;

            let path_val: Option<Option<String>> = match args.get("path") {
                None                   => None,
                Some(Value::Null)      => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                _                      => return Err("'path' must be a string or null".into()),
            };

            let patch = elodyne_memory::PatchProject {
                name:  get(&args, "name"),
                color: get(&args, "color"),
                path:  path_val,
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
                        "path": proj.path,
                        "color": proj.color,
                        "folders": proj.roots,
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

                    let learnings = state.learnings.list(elodyne_memory::LearningFilter {
                        user_id:    user_id.to_string(),
                        scope:      Some("project".to_string()),
                        project_id: Some(id.clone()),
                        category:   None,
                        limit:      Some(50),
                    }).await.map_err(|e| e.to_string())?;

                    let decisions = state.store.list_nodes(elodyne_memory::NodeFilter {
                        user_id:    Some(user_id.to_string()),
                        project_id: Some(id.clone()),
                        node_type:  Some(elodyne_memory::NodeType::Decision.as_str().to_string()),
                        status:     Some("active".to_string()),
                        limit:      Some(50),
                        ..Default::default()
                    }).await.map_err(|e| e.to_string())?;

                    let server_url = std::env::var("ELODYNE_SERVER_URL")
                        .unwrap_or_else(|_| "http://localhost:3335".to_string());

                    Ok(crate::agent_config::build_context_file(&proj, &learnings, &decisions, &server_url))
                }
            }
        }

        "project_setup_agents" => {
            let project_id = resolve_project_arg(&args, state).await?;
            match project_id {
                None => Err("provide project_id, project_path, or project_name".to_string()),
                Some(id) => {
                    let proj = state.projects.get(&id).await
                        .map_err(|e| e.to_string())?
                        .ok_or_else(|| format!("project '{id}' not found"))?;

                    if proj.path.is_none() {
                        return Err(format!(
                            "project '{}' has no registered path — set path via project_update first",
                            proj.name
                        ));
                    }
                    let path_str = proj.path.as_deref().unwrap(); // safe: just checked is_none()
                    if !std::path::Path::new(path_str).is_absolute() {
                        return Err(format!(
                            "project path '{}' is not absolute — update project with an absolute filesystem path",
                            path_str
                        ));
                    }

                    let server_url = std::env::var("ELODYNE_SERVER_URL")
                        .unwrap_or_else(|_| "http://localhost:3335".to_string());

                    let result = crate::agent_config::setup_agents(&proj, &server_url).await;

                    let mut lines: Vec<String> = Vec::new();
                    if !result.written.is_empty() {
                        lines.push(format!("✓ Written {} file(s):", result.written.len()));
                        for path in &result.written {
                            lines.push(format!("  {path}"));
                        }
                    }
                    for note in &result.skipped {
                        lines.push(format!("⚠ Skipped — {note}"));
                    }
                    // Partial or total write failures → propagate as Err so the agent retries.
                    if !result.write_errors.is_empty() {
                        let ok_count = result.written.len();
                        let errors   = result.write_errors.join("\n  ");
                        return Err(format!(
                            "{ok_count} file(s) written, {} error(s):\n  {errors}",
                            result.write_errors.len()
                        ));
                    }
                    if result.written.is_empty() && result.skipped.is_empty() {
                        lines.push("Generated (no path to write — set project path first):".to_string());
                        for f in &result.generated {
                            lines.push(format!("  {}:\n{}", f.relative_path, f.content));
                        }
                    }
                    Ok(lines.join("\n"))
                }
            }
        }

        // ── Kanban tasks (individual knowledge_node records with node_type='task') ──

        "kanban_list_tasks" => {
            let limit       = get::<u32>(&args, "limit").unwrap_or(50) as usize;
            let project_id  = resolve_project_arg(&args, state).await?;
            let task_status: Option<String> = get(&args, "task_status");
            let priority:    Option<String> = get(&args, "priority");
            let tags: Vec<String> = args.get("tags")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str()).map(String::from).collect())
                .unwrap_or_default();

            let module_id = resolve_module_filter(&args, state, project_id.as_deref()).await?;
            let author_id = author_filter_arg(&args, state).await?;

            let filter = elodyne_memory::TaskFilter {
                project_id:  project_id.as_deref(),
                task_status: task_status.as_deref(),
                priority:    priority.as_deref(),
                tags:        if tags.is_empty() { None } else { Some(&tags) },
                module_id:   module_id.as_deref(),
                author_id:   author_id.as_deref(),
                limit:       Some(limit),
            };
            let tasks = state.tasks.list_tasks_filtered(user_id, filter)
                .await.map_err(|e| e.to_string())?;

            if tasks.is_empty() {
                return Ok("No tasks found.".to_string());
            }
            let lines: Vec<String> = tasks.iter().map(|t| {
                let prio = t.priority.as_deref().map(|p| format!(" [{p}]")).unwrap_or_default();
                let due  = t.due_date.as_deref().map(|d| format!(" due:{d}")).unwrap_or_default();
                let tags = if t.tags.is_empty() { String::new() } else { format!(" tags:{}", t.tags.join(",")) };
                format!("- [{}] ({}) {}{}{}{}", t.id, t.task_status, t.title, prio, due, tags)
            }).collect();
            Ok(format!("{} task(s):\n{}", tasks.len(), lines.join("\n")))
        }

        "kanban_get_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.tasks.get_task(&id, user_id).await.map_err(|e| e.to_string())? {
                None => Err(format!("task '{id}' not found")),
                Some(t) => {
                    let prio = t.priority.as_deref().unwrap_or("none");
                    let desc = t.description.as_deref()
                        .map(|d| format!("\n  Description: {d}"))
                        .unwrap_or_default();
                    let due = t.due_date.as_deref()
                        .map(|d| format!("\n  Due: {d}"))
                        .unwrap_or_default();
                    let proj = t.project_id.as_deref()
                        .map(|p| format!("\n  Project: {p}"))
                        .unwrap_or_default();
                    let tags = if t.tags.is_empty() { String::new() } else { format!("\n  Tags: {}", t.tags.join(", ")) };
                    Ok(format!(
                        "Task: '{}'\n  id: {}\n  status: {}\n  priority: {}{}{}{}{}",
                        t.title, t.id, t.task_status, prio, desc, due, proj, tags
                    ))
                }
            }
        }

        "kanban_create_task" => {
            let title: String = get(&args, "title").ok_or("missing 'title'")?;
            let (project_id, project_created) = match resolve_project_arg_or_auto_create(&args, state).await? {
                Some((id, created)) => (Some(id), created),
                None                => (None, false),
            };
            if project_created {
                if let Some(ref pid) = project_id {
                    crate::routes::projects::link_project_to_hub(state.clone(), pid.clone()).await;
                }
                crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, "projects");
            }

            let tags: Vec<String> = args.get("tags")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str()).map(String::from).collect())
                .unwrap_or_default();

            let module_refs = string_list_arg(&args, "modules")?.unwrap_or_default();
            let module_ids = resolve_modules(state, project_id.as_deref(), &module_refs).await?;
            let author_id = author_arg(&args, state).await?;

            let input = elodyne_memory::NewKanbanTask {
                user_id:         user_id.to_string(),
                project_id,
                title:           title.clone(),
                description:     get(&args, "description"),
                tags,
                task_status:     get(&args, "task_status"),
                priority:        get(&args, "priority"),
                due_date:        get(&args, "due_date"),
                module_ids,
                author_id,
                created_by:      Some("agent".to_string()),
                created_by_name: get(&args, "created_by_name"),
                agent_context:   get(&args, "agent_context"),
            };

            let task = state.tasks.create_task(input)
                .await.map_err(|e| e.to_string())?;
            Ok(format!("Created task '{}' (id: {}, status: {})", task.title, task.id, task.task_status))
        }

        "kanban_update_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;

            let tags: Option<Vec<String>> = if args.get("tags").is_some() {
                Some(args.get("tags")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|v| v.as_str()).map(String::from).collect())
                    .unwrap_or_default())
            } else {
                None
            };

            // Resolve project: honour project_path / project_name aliases in addition to project_id.
            let resolved_project_id: Option<Option<String>> = if args.get("project_id").is_some()
                || args.get("project_path").is_some()
                || args.get("project_name").is_some()
            {
                match args.get("project_id") {
                    // Explicit null → clear the project assignment.
                    Some(Value::Null) => Some(None),
                    // String project_id → use directly without resolution.
                    Some(Value::String(s)) => Some(Some(s.clone())),
                    // No direct id — try path / name resolution.
                    _ => match resolve_project_arg(&args, state).await? {
                        Some(pid) => Some(Some(pid)),
                        None      => None,
                    },
                }
            } else {
                None
            };

            let module_ids = match string_list_arg(&args, "modules")? {
                None => None,
                Some(refs) => {
                    let project_id = match &resolved_project_id {
                        Some(new_project) => new_project.clone(),
                        None => state.tasks.get_task(&id, user_id).await.map_err(|e| e.to_string())?
                            .ok_or_else(|| format!("task '{id}' not found"))?
                            .project_id,
                    };
                    Some(resolve_modules(state, project_id.as_deref(), &refs).await?)
                }
            };

            let author_id = author_patch_arg(&args, state).await?;

            let patch = elodyne_memory::PatchKanbanTask {
                title:       get(&args, "title"),
                description: if args.get("description").is_some() { Some(get(&args, "description")) } else { None },
                tags,
                task_status: get(&args, "task_status"),
                priority:    if args.get("priority").is_some() { Some(get(&args, "priority")) } else { None },
                due_date:    if args.get("due_date").is_some() { Some(get(&args, "due_date")) } else { None },
                project_id:  resolved_project_id,
                module_ids,
                author_id,
            };
            match state.tasks.update_task(&id, user_id, patch)
                .await.map_err(|e| e.to_string())?
            {
                Some(t) => Ok(format!("Updated task '{}' (id: {})", t.title, t.id)),
                None    => Err(format!("task '{id}' not found")),
            }
        }

        "kanban_move_task" => {
            let id:          String = get(&args, "id").ok_or("missing 'id'")?;
            let task_status: String = get(&args, "task_status").ok_or("missing 'task_status'")?;
            match state.tasks.move_task(&id, user_id, &task_status)
                .await.map_err(|e| e.to_string())?
            {
                Some(t) => Ok(format!("Moved task '{}' to '{}'", t.title, t.task_status)),
                None    => Err(format!("task '{id}' not found")),
            }
        }

        "kanban_delete_task" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.tasks.delete_task(&id, user_id)
                .await.map_err(|e| e.to_string())?
            {
                true  => Ok(format!("Deleted task '{id}'")),
                false => Err(format!("task '{id}' not found")),
            }
        }

        "kanban_next_task" => {
            let project_id = resolve_project_arg(&args, state).await?;

            match state.tasks.next_task(user_id, project_id.as_deref())
                .await.map_err(|e| e.to_string())?
            {
                None => Ok(match project_id {
                    Some(pid) => format!("No pending tasks in project '{pid}'."),
                    None      => "No pending tasks found across all projects.".to_string(),
                }),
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
                        "Next task: '{}'\n  id: {}\n  status: {}\n  priority: {}{}{}{}",
                        t.title, t.id, t.task_status, prio, desc, due, proj
                    ))
                }
            }
        }

        "session_save" => {
            let summary:    String = get(&args, "summary").ok_or("missing 'summary'")?;
            let agent_name: String = get(&args, "agent_name").ok_or("missing 'agent_name'")?;

            if summary.trim().is_empty() {
                return Err("'summary' must not be empty".into());
            }
            if summary.len() > 50_000 {
                return Err("'summary' exceeds 50 000 character limit".into());
            }
            if agent_name.len() > 128 {
                return Err("'agent_name' exceeds 128 character limit".into());
            }

            // Resolve project (optional — sessions can be global)
            let project_id = resolve_project_arg(&args, state).await?;

            let session = state.work_sessions.create(elodyne_memory::NewWorkSession {
                user_id:          user_id.to_string(),
                project_id,
                agent_name,
                agent_session_id: None,
                agent_model:      None,
                summary:          Some(summary),
            }).await.map_err(|e| e.to_string())?;

            Ok(format!("Session saved (id: {}, created_at: {})", session.id, session.created_at))
        }

        "session_list" => {
            let project_id = resolve_project_arg(&args, state).await?;
            let limit = get::<u32>(&args, "limit").unwrap_or(20).clamp(1, 100) as usize;

            let sessions = state.work_sessions.list(user_id, elodyne_memory::SessionFilter {
                project_id,
                status: None,
                limit: Some(limit),
            }).await.map_err(|e| e.to_string())?;

            if sessions.is_empty() {
                return Ok("No sessions found.".to_string());
            }

            let lines: Vec<String> = sessions.iter().map(|s| {
                let proj = s.project_id.as_deref()
                    .map(|p| format!(" [proj:{p}]"))
                    .unwrap_or_default();
                // First line of summary as excerpt
                let excerpt = s.summary.as_deref().unwrap_or("").lines().next().unwrap_or("").chars().take(80).collect::<String>();
                format!("- [{}] {} | {}{} — {}", s.id, s.created_at, s.agent_name, proj, excerpt)
            }).collect();

            Ok(format!("{} session(s):\n{}", sessions.len(), lines.join("\n")))
        }

        "session_read" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.work_sessions.get(&id, user_id).await.map_err(|e| e.to_string())? {
                None => Err(format!("session '{id}' not found")),
                Some(s) => {
                    let proj = s.project_id.as_deref()
                        .map(|p| format!("Project: {p}\n"))
                        .unwrap_or_default();
                    Ok(format!(
                        "Session: {}\nAgent: {}\n{}Date: {}\n\n{}",
                        s.id, s.agent_name, proj, s.created_at,
                        s.summary.as_deref().unwrap_or("(no summary yet)")
                    ))
                }
            }
        }

        "session_delete" => {
            let id: String = get(&args, "id").ok_or("missing 'id'")?;
            match state.work_sessions.delete(&id, user_id).await.map_err(|e| e.to_string())? {
                true  => Ok(format!("Deleted session '{id}'")),
                false => Err(format!("session '{id}' not found")),
            }
        }

        "terminal_exec" => {
            let command: String = get(&args, "command").ok_or("missing 'command'")?;
            let cwd: Option<String> = get(&args, "cwd");
            let timeout_secs: u32 = get::<u32>(&args, "timeout_secs")
                .unwrap_or(30)
                .clamp(1, 120);

            if let Some(reason) = check_command_blocked(&command) {
                return Err(format!(
                    "BLOCKED: command matches a permanently blocked pattern ({reason}). \
                     This operation is not permitted via terminal_exec."
                ));
            }

            let mut cmd = if cfg!(target_os = "windows") {
                let mut c = tokio::process::Command::new("cmd");
                c.args(["/C", &command]);
                c
            } else {
                let mut c = tokio::process::Command::new("sh");
                c.args(["-c", &command]);
                c
            };

            if let Some(ref dir) = cwd {
                cmd.current_dir(dir);
            }
            cmd.stdout(std::process::Stdio::piped());
            cmd.stderr(std::process::Stdio::piped());

            let timeout = std::time::Duration::from_secs(timeout_secs as u64);

            match tokio::time::timeout(timeout, cmd.output()).await {
                Err(_) => Err(format!("Command timed out after {timeout_secs}s")),
                Ok(Err(e)) => Err(format!("Failed to spawn command: {e}")),
                Ok(Ok(output)) => {
                    const MAX_OUTPUT: usize = 50 * 1024;
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    let stderr = String::from_utf8_lossy(&output.stderr);

                    let exit_code = output.status.code().unwrap_or(-1);
                    let mut result = format!("exit_code: {exit_code}\n");

                    if !stdout.is_empty() {
                        result.push_str("--- stdout ---\n");
                        if stdout.len() > MAX_OUTPUT {
                            result.push_str(&stdout[..MAX_OUTPUT]);
                            result.push_str(&format!("\n[... truncated, {} bytes total]", stdout.len()));
                        } else {
                            result.push_str(&stdout);
                        }
                    }

                    if !stderr.is_empty() {
                        result.push_str("\n--- stderr ---\n");
                        let remaining = MAX_OUTPUT.saturating_sub(result.len());
                        if stderr.len() > remaining && remaining > 0 {
                            result.push_str(&stderr[..remaining]);
                            result.push_str("\n[... truncated]");
                        } else if remaining > 0 {
                            result.push_str(&stderr);
                        }
                    }

                    Ok(result)
                }
            }
        }

        _ => Err(format!("unknown tool: {name}")),
    }
}
