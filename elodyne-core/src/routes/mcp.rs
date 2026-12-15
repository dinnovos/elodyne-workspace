// MCP tools: the twelve actions Claude uses on the project memory, plus two REST endpoints
// for the app and for debugging.
//
//   GET  /api/v1/mcp/tools   — the tools in MCP format
//   POST /api/v1/mcp/call    — run one tool
//
// Agents connect through POST /mcp (see mcp_http.rs). Design: docs/requirements-draft.md §4.5.
// Answers are short text for a model to read: one line per item, names next to ids, and
// errors that say how to fix the call.

use std::collections::{HashMap, HashSet, VecDeque};

use axum::extract::State;
use axum::response::Json;
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use elodyne_memory::{
    ActivityEvent, ActivityFilter, Anchor, ComponentPatch, Confirmation, Connection, CreateOutcome,
    Direction, Entity, EntityFilter, EntityPatch, MemoryError, NewComponent, NewEntity, NewProject,
    NewProjectRoot, NewRelation, NewReview, PatchProject, Person, PersonUpsert, Project, ProjectRef,
    ResolveError, ReviewKind, ReviewState, RootRole,
};

use crate::routes::conversations;
use crate::routes::reviews::{resolve_item, ReviewAction};
use crate::state::AppState;

/// Who the memory records as the author of what an agent saves.
const AGENT_NAME: &str = "Claude";

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Access {
    Read,
    Write,
    Destructive,
}

struct ToolDef {
    name:        &'static str,
    title:       &'static str,
    description: &'static str,
    access:      Access,
    /// Visible to Claude from the start instead of found through tool search.
    always_load: bool,
    schema_fn:   fn() -> Value,
}

/// The JSON schema of a tool's arguments, with nested types inlined and no root metadata.
fn schema<T: JsonSchema>() -> Value {
    let settings = schemars::r#gen::SchemaSettings::draft07().with(|s| {
        s.inline_subschemas = true;
        s.meta_schema = None;
    });
    let mut value = serde_json::to_value(settings.into_generator().into_root_schema_for::<T>())
        .expect("schemars generates a serializable schema");
    if let Some(obj) = value.as_object_mut() {
        obj.remove("title");
        obj.remove("definitions");
    }
    value
}

const TOOL_DEFS: &[ToolDef] = &[
    ToolDef {
        name: "entity_save",
        title: "Save to the project memory",
        description: "Create or update anything in the project memory: a decision, task, plan, requirement, \
                      error, idea, question, lesson, diagram (content is its JSON spec: follow the make-diagram skill), source \
                      (meeting, email, document, conversation), person or component. Can connect it to other entities in the same call (links). Warns instead of \
                      duplicating when the title already exists. When you are not sure, pass doubt: it is saved \
                      unconfirmed and waits in the user's review inbox.",
        access: Access::Write,
        always_load: true,
        schema_fn: schema::<EntitySaveArgs>,
    },
    ToolDef {
        name: "entity_find",
        title: "Search the project memory",
        description: "Search the project memory by words and filters (type, person, component, date, \
                      unconfirmed). Use it before answering why/who/when questions about a project and before \
                      saving, to avoid duplicates. Returns one line per entity with its id.",
        access: Access::Read,
        always_load: true,
        schema_fn: schema::<EntityFindArgs>,
    },
    ToolDef {
        name: "entity_get",
        title: "Read an entity and its connections",
        description: "One entity with its fields and connections (and recent commits for a person or a \
                      component). depth 2-3 follows the chain — decision → reason → source → people → commits — \
                      to answer \"why did X change?\".",
        access: Access::Read,
        always_load: false,
        schema_fn: schema::<EntityGetArgs>,
    },
    ToolDef {
        name: "entity_delete",
        title: "Archive an entity",
        description: "Archive an entity that is wrong or obsolete (it stays findable with status=archived). \
                      permanently=true deletes it, only for unconfirmed items you saved by mistake; confirmed \
                      items are deleted by the user in the app.",
        access: Access::Destructive,
        always_load: false,
        schema_fn: schema::<EntityDeleteArgs>,
    },
    ToolDef {
        name: "entity_link",
        title: "Connect two things",
        description: "Connect two entities, or an entity and a commit, with a relation from catalog_list \
                      (decided_by, affects, came_from, part_of, related_to...). remove=true disconnects; \
                      confirm=true confirms a suggested connection.",
        access: Access::Write,
        always_load: false,
        schema_fn: schema::<EntityLinkArgs>,
    },
    ToolDef {
        name: "catalog_list",
        title: "Types and relations",
        description: "The entity types with their subtypes, and the relation types with the kinds each one \
                      may connect.",
        access: Access::Read,
        always_load: false,
        schema_fn: schema::<EmptyArgs>,
    },
    ToolDef {
        name: "catalog_add",
        title: "Add a type or relation",
        description: "Add an entity type, a subtype (with parent) or a relation type when nothing in \
                      catalog_list fits. A name and a description of when to use it are required. Prefer \
                      the existing types.",
        access: Access::Write,
        always_load: false,
        schema_fn: schema::<CatalogAddArgs>,
    },
    ToolDef {
        name: "review_list",
        title: "Review inbox",
        description: "What waits for the user in a project's review inbox: things saved with a doubt and \
                      where they might belong.",
        access: Access::Read,
        always_load: false,
        schema_fn: schema::<ReviewListArgs>,
    },
    ToolDef {
        name: "review_resolve",
        title: "Resolve a review item",
        description: "Accept or dismiss an inbox item, only when the user said so. Accepting confirms the \
                      entity and the links it was saved with, and connects it to the chosen components \
                      (default: the suggested ones); dismissing archives a doubtful entity and removes \
                      those links.",
        access: Access::Write,
        always_load: false,
        schema_fn: schema::<ReviewResolveArgs>,
    },
    ToolDef {
        name: "commit_list",
        title: "Project commits",
        description: "A project's git commits, newest first, filtered by person, component and date. Each \
                      line shows who, what, the components it touched and a commit ref to use in entity_link.",
        access: Access::Read,
        always_load: false,
        schema_fn: schema::<CommitListArgs>,
    },
    ToolDef {
        name: "project_list",
        title: "Projects",
        description: "The user's projects with their ids and folders.",
        access: Access::Read,
        always_load: false,
        schema_fn: schema::<EmptyArgs>,
    },
    ToolDef {
        name: "project_save",
        title: "Create or update a project",
        description: "Create a project (name and its code folder) or update one: description, stack, \
                      conventions, extra folders. A code folder belongs to one project only.",
        access: Access::Write,
        always_load: false,
        schema_fn: schema::<ProjectSaveArgs>,
    },
];

/// True when `name` is one of the tools this server offers.
pub fn is_known_tool(name: &str) -> bool {
    TOOL_DEFS.iter().any(|t| t.name == name)
}

pub fn tools_list_value() -> Value {
    let tools: Vec<Value> = TOOL_DEFS.iter().map(|t| {
        let mut tool = json!({
            "name": t.name,
            "title": t.title,
            "description": t.description,
            "inputSchema": (t.schema_fn)(),
            "annotations": {
                "title": t.title,
                "readOnlyHint": t.access == Access::Read,
                "destructiveHint": t.access == Access::Destructive,
                "idempotentHint": t.access == Access::Read,
                "openWorldHint": false,
            },
        });
        if t.always_load {
            tool["_meta"] = json!({ "anthropic/alwaysLoad": true });
        }
        tool
    }).collect();
    json!({ "tools": tools })
}

// ---------------------------------------------------------------------------
// Arguments (one struct per tool: it is both the schema and the parser)
// ---------------------------------------------------------------------------

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EmptyArgs {}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct LinkArg {
    /// Relation name from catalog_list, e.g. decided_by, affects, came_from, assigned_to — or its
    /// inverse (had_participant, origin_of...), which reverses the direction.
    relation: String,
    /// The other end: entity:<id>, a commit ref from commit_list, or "me" for the user.
    to:       String,
    /// Why they are connected.
    note:     Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct IdentityArg {
    /// "email" or "alias".
    kind:  String,
    value: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct AnchorArg {
    /// Glob relative to the folder, e.g. "src/billing/**" or "app/Screens/Login.tsx".
    glob:   String,
    /// Folder id or label from project_list. Default: the project's code folder.
    folder: Option<String>,
    /// Class or function inside the matched file.
    symbol: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EntitySaveArgs {
    /// Id of the entity to update (entity:<uuid>). Omit to create.
    id:                   Option<String>,
    /// Type to create: decision, task, plan, requirement, error, idea, question, lesson, diagram, source, person, component, or one from catalog_list.
    kind:                 Option<String>,
    /// e.g. meeting|email|conversation|document for a source; convention|error_fix|pattern|gotcha for a lesson; module|screen|class|helper|submodule for a component.
    subtype:              Option<String>,
    /// One line. Required to create (a person's full name).
    title:                Option<String>,
    /// One or two sentences: what it is and why it matters.
    summary:              Option<String>,
    /// Full text, only when the original is not a file (notes pasted in the chat, an email body).
    content:              Option<String>,
    /// Project id, name or folder path — pass the folder you are working in. Not needed for people and global lessons.
    project:              Option<String>,
    /// When it happened — not when you save it: YYYY-MM-DD, or RFC 3339 with the time and offset when known (2026-11-10T11:15:00-05:00). Leave it out if nobody knows.
    occurred_at:          Option<String>,
    /// active (default), done (attended to: a task finished, a question answered), superseded or archived.
    status:               Option<String>,
    /// Type-specific fields, merged on update (null removes one), e.g. {"rationale": "...", "alternatives": "..."} for a decision, {"priority": "high", "state": "todo"} for a task.
    fields:               Option<Value>,
    /// Where it comes from, e.g. {"kind": "file", "ref": "docs/decisions.md"} or {"kind": "meeting", "ref": "weekly 2026-11-20"}.
    origin:               Option<Value>,
    /// Connections from this entity, e.g. [{"relation": "decided_by", "to": "entity:<id>"}].
    links:                Option<Vec<LinkArg>>,
    /// Set when you are not sure what it is, where it belongs or whether it is right: the question for the user. It is saved unconfirmed and waits in the review inbox.
    doubt:                Option<String>,
    /// With doubt: the components you think it belongs to (ids or names).
    suggested_components: Option<Vec<String>>,
    /// Person: emails that identify them (git authors use them).
    emails:               Option<Vec<String>>,
    /// Person: other names they go by.
    aliases:              Option<Vec<String>>,
    /// Person update: take this email or alias from whoever has it, to join two records of the same human.
    take_identity:        Option<IdentityArg>,
    /// Component: where it lives. Replaces every anchor on update.
    anchors:              Option<Vec<AnchorArg>>,
    /// Save even though something with the same title exists.
    #[serde(default)]
    allow_duplicate:      bool,
    /// The session id of this conversation (the session-start briefing gives it). A decision, task, plan, error, idea, question or lesson is tied to that conversation; with kind=source subtype=conversation it saves the conversation's own summary.
    session:              Option<String>,
    /// With session (or with id, to add it to an item already saved): the words from the conversation that justify this, 8 to 200 characters copied exactly, ideally the person's own words from an earlier message (not the turn you are writing: it may not be in the conversation's copy yet). Whitespace is collapsed. Elodyne uses them to take the person to the message where it was said. Not for people, components or the conversation's own summary.
    quote:                Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EntityFindArgs {
    /// Words to look for in titles, summaries and content.
    query:       Option<String>,
    kind:        Option<String>,
    subtype:     Option<String>,
    /// Project id, name or folder path. Results also include people and global lessons.
    project:     Option<String>,
    /// active, done, superseded or archived. Default: everything except archived.
    status:      Option<String>,
    /// Only what is connected to this person (name, email, id, or "me").
    person:      Option<String>,
    /// Only what is connected to this component (name or id); needs project.
    component:   Option<String>,
    /// Only what changed since this date (YYYY-MM-DD).
    since:       Option<String>,
    /// Only unconfirmed items (saved with a doubt).
    #[serde(default)]
    unconfirmed: bool,
    /// Default 20, max 100.
    limit:       Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EntityGetArgs {
    /// entity:<uuid>
    id:    String,
    /// 1 = the entity and its direct connections (default); 2-3 = follow the chain further.
    depth: Option<usize>,
    /// Show the whole content instead of the first 1,500 characters.
    #[serde(default)]
    full:  bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EntityDeleteArgs {
    /// entity:<uuid>
    id:          String,
    /// Delete instead of archiving; only for unconfirmed items.
    #[serde(default)]
    permanently: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EntityLinkArgs {
    /// Where the relation starts: entity:<id>.
    from:     String,
    /// Relation name from catalog_list, or its inverse (which reverses the direction).
    relation: String,
    /// The other end: entity:<id> or a commit ref from commit_list.
    to:       String,
    /// Why they are connected.
    note:     Option<String>,
    /// Disconnect instead.
    #[serde(default)]
    remove:   bool,
    /// Mark an existing suggested connection as confirmed.
    #[serde(default)]
    confirm:  bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CatalogAddArgs {
    /// "entity_type" (a type, or a subtype with parent) or "relation".
    what:        String,
    /// lowercase_with_underscores, 2-40 characters.
    name:        String,
    /// 10-300 characters: what it is and when to use it.
    description: String,
    /// entity_type: make it a subtype of this type.
    parent:      Option<String>,
    /// relation: its name read from the other end, e.g. "decided" for "decided_by".
    inverse:     Option<String>,
    /// relation: allowed "from>to" kinds, e.g. ["decision>component"]; "*" means any kind.
    pairs:       Option<Vec<String>>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ReviewListArgs {
    /// Project id, name or folder path.
    project: String,
    /// open (default), accepted, dismissed or all.
    state:   Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ReviewResolveArgs {
    /// Review item id from review_list.
    id:         String,
    /// "accept" or "dismiss".
    action:     String,
    /// accept: components to connect it to (ids or names). Default: the suggested ones.
    components: Option<Vec<String>>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CommitListArgs {
    /// Project id, name or folder path.
    project:   String,
    /// Only this person's commits (name, email, id, or "me").
    person:    Option<String>,
    /// Only commits touching this component's files (name or id).
    component: Option<String>,
    /// YYYY-MM-DD, or a number of days back like "90d". Default: 30 days.
    since:     Option<String>,
    /// YYYY-MM-DD.
    until:     Option<String>,
    /// Default 30, max 200.
    limit:     Option<usize>,
    /// Read the latest history first, including git fetch.
    #[serde(default)]
    refresh:   bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct FolderArg {
    /// Absolute path.
    path:  String,
    label: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ProjectSaveArgs {
    /// Project to update (id, name or folder path). Omit to create one.
    project:        Option<String>,
    /// Required to create.
    name:           Option<String>,
    /// The project's code folder (absolute path).
    folder:         Option<String>,
    description:    Option<String>,
    /// e.g. "Rust + React".
    stack:          Option<String>,
    /// How things are done in this project, in a few lines.
    conventions:    Option<String>,
    /// More folders to link (documents, another repository).
    add_folders:    Option<Vec<FolderArg>>,
    /// Folder ids to unlink (files are not touched).
    remove_folders: Option<Vec<String>>,
}

// ---------------------------------------------------------------------------
// Running a tool
// ---------------------------------------------------------------------------

/// Canvas resources a successful call changes, so open widgets refresh.
fn changed_resources(name: &str) -> &'static [&'static str] {
    match name {
        "entity_save" => &["memory", "people", "reviews"],
        "entity_delete" | "entity_link" | "catalog_add" => &["memory"],
        "project_save" => &["projects"],
        // review_resolve broadcasts itself (the app's REST route shares it).
        _ => &[],
    }
}

pub async fn execute_tool_call(state: &AppState, name: &str, args: Value) -> Result<String, String> {
    let result = dispatch(state, name, args).await;
    if result.is_ok() {
        let resources = changed_resources(name);
        for resource in resources {
            crate::routes::canvas::broadcast_data_changed(&state.canvas_channel, resource);
        }
        if !resources.is_empty() {
            crate::routes::canvas::broadcast_agent_activity(&state.canvas_channel, AGENT_NAME, name, None);
        }
    }
    result
}

fn parse<T: DeserializeOwned>(name: &str, args: Value) -> Result<T, String> {
    let args = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(args).map_err(|e| format!("invalid arguments for {name}: {e}"))
}

async fn dispatch(state: &AppState, name: &str, args: Value) -> Result<String, String> {
    match name {
        "entity_save"    => entity_save(state, parse(name, args)?).await,
        "entity_find"    => entity_find(state, parse(name, args)?).await,
        "entity_get"     => entity_get(state, parse(name, args)?).await,
        "entity_delete"  => entity_delete(state, parse(name, args)?).await,
        "entity_link"    => entity_link(state, parse(name, args)?).await,
        "catalog_list"   => { parse::<EmptyArgs>(name, args)?; catalog_list(state).await }
        "catalog_add"    => catalog_add(state, parse(name, args)?).await,
        "review_list"    => review_list(state, parse(name, args)?).await,
        "review_resolve" => review_resolve(state, parse(name, args)?).await,
        "commit_list"    => commit_list(state, parse(name, args)?).await,
        "project_list"   => { parse::<EmptyArgs>(name, args)?; project_list(state).await }
        "project_save"   => project_save(state, parse(name, args)?).await,
        other => Err(format!("unknown tool '{other}'")),
    }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

fn err(e: MemoryError) -> String {
    e.to_string()
}

fn short_date(s: &str) -> &str {
    s.get(..10).unwrap_or(s)
}

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

fn kind_label(e: &Entity) -> String {
    match &e.subtype {
        Some(st) => format!("{}/{st}", e.kind),
        None => e.kind.clone(),
    }
}

/// `- [decision] Title — summary · 2026-11-20 · entity:<id>`
fn entity_line(e: &Entity) -> String {
    let summary = if e.summary.trim().is_empty() { String::new() } else { format!(" — {}", clip(&e.summary, 120)) };
    let date = e.occurred_at.as_deref().unwrap_or(&e.updated_at);
    let mut marks = Vec::new();
    if e.confirmation == Confirmation::Suggested.as_str() {
        marks.push("unconfirmed");
    }
    if e.status != "active" {
        marks.push(e.status.as_str());
    }
    let marks = if marks.is_empty() { String::new() } else { format!(" ({})", marks.join(", ")) };
    format!("- [{}] {}{summary} · {} · {}{marks}", kind_label(e), e.title, short_date(date), e.id)
}

fn looks_like_uuid(s: &str) -> bool {
    s.len() == 36 && s.chars().enumerate().all(|(i, c)| {
        if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() }
    })
}

/// What a link points at: "me" is the user's own person, a bare uuid an entity, anything else
/// (entity:<id>, commit:<sha>) is used as given.
async fn link_target(state: &AppState, raw: &str) -> Result<String, String> {
    if ["me", "self"].iter().any(|m| raw.trim().eq_ignore_ascii_case(m)) {
        return crate::routes::people::self_person_id(state).await.map_err(err);
    }
    Ok(normalize_ref(raw))
}

/// A relation as the catalog stores it. Its inverse name is accepted too ("had_participant"
/// from a meeting is "took_part_in" from the person), and then the two ends swap.
async fn canonical_relation(state: &AppState, name: &str, from: String, to: String) -> Result<(String, String, String), String> {
    let name = name.trim();
    let types = state.entities.catalog().relation_types().await.map_err(err)?;
    if types.iter().any(|r| r.name == name) {
        return Ok((name.to_string(), from, to));
    }
    match types.iter().find(|r| r.inverse == name) {
        Some(r) => Ok((r.name.clone(), to, from)),
        None => Ok((name.to_string(), from, to)),
    }
}

/// `entity:<uuid>` for a bare uuid; anything else unchanged.
fn normalize_ref(raw: &str) -> String {
    let raw = raw.trim();
    if looks_like_uuid(raw) { format!("entity:{raw}") } else { raw.to_string() }
}

fn format_resolve_error(e: ResolveError) -> String {
    match e {
        ResolveError::Missing => "pass project: its id, name or folder path (project_list shows them)".to_string(),
        ResolveError::NotFound { kind, value } => {
            format!("no project with {kind} '{value}'. project_list shows the projects; project_save creates one")
        }
        ResolveError::Ambiguous { value, candidates } => {
            let lines: Vec<String> = candidates.iter().map(|c| format!("  - {} ({})", c.name, c.id)).collect();
            format!("'{value}' matches several projects; pass one of these ids:\n{}", lines.join("\n"))
        }
        ResolveError::Invalid(msg) => format!("invalid project reference: {msg}"),
        ResolveError::Storage(msg) => msg,
    }
}

/// A project from its id, its folder path or its name.
async fn resolve_project(state: &AppState, raw: &str) -> Result<Project, String> {
    let raw = raw.trim();
    let reference = if looks_like_uuid(raw) {
        ProjectRef::Id(raw)
    } else if raw.contains('/') || raw.contains('\\') {
        ProjectRef::Path(raw)
    } else {
        ProjectRef::Name(raw)
    };
    let id = state.projects.resolve(reference, &state.user_id).await.map_err(format_resolve_error)?;
    state.projects.get(&id).await.map_err(err)?.ok_or_else(|| format!("project '{id}' not found"))
}

async fn find_person(state: &AppState, reference: &str) -> Result<Person, String> {
    let self_name = crate::routes::people::self_name(state).await;
    state.people.find(&state.user_id, reference, &self_name).await.map_err(err)?
        .ok_or_else(|| format!("no person matches '{reference}'; entity_find kind=person lists them"))
}

async fn resolve_component(state: &AppState, project_id: &str, reference: &str) -> Result<String, String> {
    let ids = state.components.resolve_refs(&state.user_id, project_id, &[reference.to_string()]).await.map_err(err)?;
    ids.into_iter().next().ok_or_else(|| format!("no component '{reference}' in this project"))
}

/// `YYYY-MM-DD` becomes the start of that day; RFC 3339 passes through.
fn to_datetime(date: &str) -> String {
    let date = date.trim();
    if date.len() == 10 { format!("{date}T00:00:00Z") } else { date.to_string() }
}

/// The titles of the entities at the other end of `refs`, for readable answers.
async fn titles_of(state: &AppState, refs: &[String]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for r in refs {
        if let Ok(Some(e)) = state.entities.get(&state.user_id, r).await {
            out.insert(r.clone(), format!("[{}] {}", kind_label(&e), e.title));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// entity_save
// ---------------------------------------------------------------------------

/// The project's folder for an anchor: by id or label, default the code folder.
fn anchor_root(project: &Project, folder: Option<&str>) -> Result<String, String> {
    match folder.map(str::trim).filter(|f| !f.is_empty()) {
        Some(f) => project.roots.iter()
            .find(|r| r.id == f || r.label.eq_ignore_ascii_case(f))
            .map(|r| r.id.clone())
            .ok_or_else(|| format!("the project has no folder '{f}'; project_list shows its folders")),
        None => project.roots.iter().find(|r| r.role == RootRole::Primary)
            .map(|r| r.id.clone())
            .ok_or_else(|| "the project has no code folder; give each anchor a folder".to_string()),
    }
}

fn anchors_for(project: &Project, args: &[AnchorArg]) -> Result<Vec<Anchor>, String> {
    args.iter().map(|a| Ok(Anchor {
        root: anchor_root(project, a.folder.as_deref())?,
        glob: a.glob.clone(),
        symbol: a.symbol.clone(),
    })).collect()
}

fn optional_text(v: &Option<String>) -> Option<Option<String>> {
    v.as_ref().map(|s| Some(s.trim().to_string()).filter(|t| !t.is_empty()))
}

/// The part of an update every kind shares.
fn generic_patch(a: &EntitySaveArgs, with_identity_fields: bool) -> EntityPatch {
    EntityPatch {
        subtype: if with_identity_fields { a.subtype.as_ref().map(|s| Some(s.clone())) } else { None },
        title: if with_identity_fields { a.title.clone() } else { None },
        summary: a.summary.clone(),
        content: optional_text(&a.content),
        status: a.status.clone(),
        confirmation: None,
        occurred_at: optional_text(&a.occurred_at),
        origin: a.origin.clone(),
        fields: a.fields.clone(),
    }
}

fn patch_is_empty(p: &EntityPatch) -> bool {
    p.subtype.is_none() && p.title.is_none() && p.summary.is_none() && p.content.is_none()
        && p.status.is_none() && p.occurred_at.is_none() && p.origin.is_none() && p.fields.is_none()
}

enum Saved {
    Entity(Entity, bool),
    Similar(Vec<Entity>),
}

async fn create_entity(state: &AppState, a: &EntitySaveArgs, project: Option<&Project>, quote: Option<String>) -> Result<Saved, String> {
    let uid = &state.user_id;
    let kind = a.kind.as_deref().map(str::trim).filter(|k| !k.is_empty())
        .ok_or("kind is required to create (decision, task, person, component...; catalog_list shows all)")?;
    let title = a.title.as_deref().map(str::trim).filter(|t| !t.is_empty()).ok_or("title is required to create")?;
    let confirmation = if a.doubt.is_some() { Confirmation::Suggested } else { Confirmation::Confirmed };

    match kind {
        "person" => {
            if !a.allow_duplicate {
                let existing = existing_person(state, title, a.emails.as_deref().unwrap_or_default()).await?;
                if let Some(person) = existing {
                    let entity = state.entities.get(uid, &person.id).await.map_err(err)?;
                    return Ok(Saved::Similar(entity.into_iter().collect()));
                }
            }
            let person = state.people.upsert(uid, PersonUpsert {
                id: None,
                name: Some(title.to_string()),
                aliases: a.aliases.clone(),
                emails: a.emails.clone(),
            }).await.map_err(err)?;
            let mut patch = generic_patch(a, false);
            if a.doubt.is_some() {
                patch.confirmation = Some(confirmation);
            }
            let entity = if patch_is_empty(&patch) && patch.confirmation.is_none() {
                state.entities.get(uid, &person.id).await.map_err(err)?
            } else {
                state.entities.update(uid, &person.id, patch).await.map_err(err)?
            };
            entity.map(|e| Saved::Entity(e, true)).ok_or_else(|| "the person could not be read back".to_string())
        }
        "component" => {
            let project = project.ok_or("a component needs project")?;
            let component = state.components.create(NewComponent {
                user_id: uid.clone(),
                project_id: project.id.clone(),
                subtype: a.subtype.clone(),
                title: title.to_string(),
                summary: a.summary.clone().unwrap_or_default(),
                anchors: anchors_for(project, a.anchors.as_deref().unwrap_or_default())?,
                created_by: "agent".to_string(),
                created_by_name: Some(AGENT_NAME.to_string()),
                agent_context: None,
            }).await.map_err(err)?;
            let mut patch = generic_patch(a, false);
            patch.summary = None;
            if a.doubt.is_some() {
                patch.confirmation = Some(confirmation);
            }
            let entity = if patch_is_empty(&patch) && patch.confirmation.is_none() {
                state.entities.get(uid, &component.id).await.map_err(err)?
            } else {
                state.entities.update(uid, &component.id, patch).await.map_err(err)?
            };
            entity.map(|e| Saved::Entity(e, true)).ok_or_else(|| "the component could not be read back".to_string())
        }
        _ => {
            let global_ok = kind == "lesson";
            if project.is_none() && !global_ok {
                return Err(format!("pass project (the folder you work in) to save a {kind}"));
            }
            let outcome = state.entities.create(NewEntity {
                user_id: uid.clone(),
                project_id: project.map(|p| p.id.clone()),
                kind: kind.to_string(),
                subtype: a.subtype.clone(),
                title: title.to_string(),
                summary: a.summary.clone().unwrap_or_default(),
                content: a.content.clone(),
                status: a.status.clone(),
                confirmation,
                occurred_at: a.occurred_at.clone(),
                origin: origin_with_quote(a.origin.clone(), quote)?
                    .unwrap_or_else(|| json!({ "kind": "conversation" })),
                fields: a.fields.clone().unwrap_or_else(|| json!({})),
                created_by: "agent".to_string(),
                created_by_name: Some(AGENT_NAME.to_string()),
                agent_context: None,
            }, a.allow_duplicate).await.map_err(err)?;
            Ok(match outcome {
                CreateOutcome::Created(e) => Saved::Entity(e, true),
                CreateOutcome::Similar(existing) => Saved::Similar(existing),
            })
        }
    }
}

/// The person a new one would duplicate: same name or alias, or one of the same emails.
async fn existing_person(state: &AppState, name: &str, emails: &[String]) -> Result<Option<Person>, String> {
    let uid = &state.user_id;
    let wanted = name.trim().to_lowercase();
    let people = state.people.list(uid).await.map_err(err)?;
    let emails: Vec<String> = emails.iter().map(|e| e.trim().to_lowercase()).collect();
    Ok(people.into_iter().find(|p| {
        p.name.to_lowercase() == wanted
            || p.aliases.iter().any(|a| a.to_lowercase() == wanted)
            || p.emails.iter().any(|e| emails.contains(e))
    }))
}

async fn update_entity(state: &AppState, id: &str, a: &EntitySaveArgs, quote: Option<String>) -> Result<Entity, String> {
    let uid = &state.user_id;
    let current = state.entities.get(uid, id).await.map_err(err)?
        .ok_or_else(|| format!("no entity '{id}'; entity_find gives the ids"))?;
    if a.kind.as_deref().is_some_and(|k| k != current.kind) {
        return Err(format!("'{}' is a {}; the kind cannot change (archive it and save a new one)", current.title, current.kind));
    }
    // With a session, the project only says where the conversation lives (see `save_conversation`).
    if a.project.is_some() && a.session.is_none() {
        return Err("an entity cannot move to another project; leave project out when updating".to_string());
    }
    if quote.is_some() && !kind_takes_quote(&current.kind) {
        return Err(format!("a {} takes no quote: it is for what was said in a conversation", current.kind));
    }

    match current.kind.as_str() {
        "person" => {
            if a.title.is_some() || a.emails.is_some() || a.aliases.is_some() {
                state.people.upsert(uid, PersonUpsert {
                    id: Some(current.id.clone()),
                    name: a.title.clone(),
                    aliases: a.aliases.clone(),
                    emails: a.emails.clone(),
                }).await.map_err(err)?;
            }
            if let Some(identity) = &a.take_identity {
                state.people.move_identity(uid, &identity.kind, &identity.value, &current.id).await.map_err(err)?;
            }
            let patch = generic_patch(a, false);
            if !patch_is_empty(&patch) {
                state.entities.update(uid, &current.id, patch).await.map_err(err)?;
            }
        }
        "component" => {
            let project_id = current.project_id.clone().ok_or("this component has no project")?;
            let anchors = match &a.anchors {
                Some(list) => {
                    let project = state.projects.get(&project_id).await.map_err(err)?
                        .ok_or("the component's project no longer exists")?;
                    Some(anchors_for(&project, list)?)
                }
                None => None,
            };
            if a.subtype.is_some() || a.title.is_some() || a.summary.is_some() || anchors.is_some() {
                state.components.update(uid, &current.id, ComponentPatch {
                    subtype: a.subtype.clone(),
                    title: a.title.clone(),
                    summary: a.summary.clone(),
                    anchors,
                }).await.map_err(err)?;
            }
            let mut patch = generic_patch(a, false);
            patch.summary = None;
            if !patch_is_empty(&patch) {
                state.entities.update(uid, &current.id, patch).await.map_err(err)?;
            }
        }
        _ => {
            if a.take_identity.is_some() || a.emails.is_some() || a.aliases.is_some() || a.anchors.is_some() {
                return Err("emails, aliases and take_identity are for people; anchors are for components".to_string());
            }
            let mut patch = generic_patch(a, true);
            // A quote joins what the origin already says (session, place) instead of replacing it.
            if quote.is_some() {
                let base = a.origin.clone().or_else(|| Some(current.origin.clone()));
                patch.origin = origin_with_quote(base, quote)?;
            }
            if !patch_is_empty(&patch) {
                state.entities.update(uid, &current.id, patch).await.map_err(err)?;
            }
        }
    }
    state.entities.get(uid, &current.id).await.map_err(err)?
        .ok_or_else(|| format!("'{id}' could not be read back"))
}

/// The session id a call carries, checked: it is the only text that identifies a conversation.
fn session_of(a: &EntitySaveArgs) -> Result<Option<&str>, String> {
    match a.session.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) if elodyne_memory::is_session_id(s) => Ok(Some(s)),
        Some(_) => Err("session is the conversation's id from the session-start briefing (8-4-4-4-12 hexadecimal digits); leave it out if you do not have it".to_string()),
    }
}

/// Shortest and longest `quote` kept: under the first it matches almost any message; the second is
/// what the conversation search accepts.
const MIN_QUOTE_CHARS: usize = 8;
const MAX_QUOTE_CHARS: usize = elodyne_memory::MAX_TRANSCRIPT_QUERY_CHARS;

/// The `quote` of a call, checked and trimmed. It is text an agent wrote: it is only ever stored and
/// searched for, never shown as markup or typed anywhere.
fn quote_of(a: &EntitySaveArgs) -> Result<Option<String>, String> {
    let Some(raw) = a.quote.as_deref() else { return Ok(None) };
    let quote = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let length = quote.chars().count();
    if length < MIN_QUOTE_CHARS || length > MAX_QUOTE_CHARS {
        return Err(format!("quote is the exact words that justify this, {MIN_QUOTE_CHARS} to {MAX_QUOTE_CHARS} characters (it has {length}); leave it out if you have none"));
    }
    if a.id.is_none() && session_of(a)?.is_none() {
        return Err("quote points into a conversation: pass session too".to_string());
    }
    if a.kind.as_deref().map(str::trim).is_some_and(|k| !kind_takes_quote(k)) || is_conversation_summary(a) {
        return Err("quote is for what was said in a conversation (decision, task, plan, error, idea, question, lesson), not for people, components or the conversation's own summary".to_string());
    }
    Ok(Some(quote))
}

/// `origin` with the quote added, over what the call said or, when updating, what the entity had.
fn origin_with_quote(base: Option<Value>, quote: Option<String>) -> Result<Option<Value>, String> {
    let Some(quote) = quote else { return Ok(base) };
    let mut origin = match base {
        Some(Value::Object(map)) => map,
        Some(_) => return Err("origin must be an object, like {\"kind\": \"conversation\"}".to_string()),
        None => serde_json::Map::new(),
    };
    origin.entry("kind").or_insert_with(|| json!("conversation"));
    origin.insert("quote".to_string(), Value::String(quote));
    Ok(Some(Value::Object(origin)))
}

/// What carries a quote: the things said in a conversation. People and components are not.
fn kind_takes_quote(kind: &str) -> bool {
    !matches!(kind, "person" | "component")
}

/// True when the call saves the conversation's own summary.
fn is_conversation_summary(a: &EntitySaveArgs) -> bool {
    a.kind.as_deref().map(str::trim) == Some("source") && a.subtype.as_deref().map(str::trim) == Some("conversation")
}

async fn entity_save(state: &AppState, a: EntitySaveArgs) -> Result<String, String> {
    let uid = &state.user_id;
    let session = session_of(&a)?;
    let quote = quote_of(&a)?;
    let project = match &a.project {
        Some(p) if a.id.is_none() || session.is_some() => Some(resolve_project(state, p).await?),
        _ => None,
    };
    // The summary of a conversation belongs to the entity the conversation already has (the
    // session-start hook made it): saving it updates that one instead of creating a second.
    let conversation_id = match session {
        Some(session) if a.id.is_none() && is_conversation_summary(&a) => {
            let project = project.as_ref().ok_or("pass project (the folder you work in) to save a conversation")?;
            let entity = conversations::conversation_entity(state, Some(&project.id), session).await.map_err(err)?
                .ok_or("the conversation could not be created")?;
            Some(entity.id)
        }
        _ => None,
    };

    // A doubt needs room in the review inbox. Checked before anything is saved: an entity left
    // "unconfirmed" with no inbox item could never be resolved by anyone.
    if a.doubt.as_deref().map(str::trim).is_some_and(|q| !q.is_empty()) {
        let project_id = match &a.id {
            Some(id) => state.entities.get(uid, &normalize_ref(id)).await.map_err(err)?.and_then(|e| e.project_id),
            None => project.as_ref().map(|p| p.id.clone()),
        };
        if let Some(pid) = project_id {
            let open = state.reviews.count_open(uid, &pid).await.map_err(err)?;
            if open >= elodyne_memory::MAX_OPEN_REVIEWS_PER_PROJECT {
                return Err(format!(
                    "the review inbox is full ({open} open items): nothing was saved. Ask the user to resolve some, or save without a doubt if it is clear."
                ));
            }
        }
    }

    let (entity, created) = match a.id.as_ref().or(conversation_id.as_ref()) {
        Some(id) => (update_entity(state, &normalize_ref(id), &a, quote).await?, false),
        None => match create_entity(state, &a, project.as_ref(), quote).await? {
            Saved::Entity(e, created) => (e, created),
            Saved::Similar(existing) => {
                let lines: Vec<String> = existing.iter().map(entity_line).collect();
                return Ok(format!(
                    "Not saved: this already exists.\n{}\nUpdate it with entity_save id=<id>, or pass allow_duplicate=true if it is really different.",
                    lines.join("\n")
                ));
            }
        },
    };

    let mut out = vec![format!(
        "{} {} «{}» ({}){}.",
        if created { "Saved" } else { "Updated" },
        kind_label(&entity),
        entity.title,
        entity.id,
        project.as_ref().map(|p| format!(" in {}", p.name)).unwrap_or_default(),
    )];

    // The History orders by when things happened; an undated fact waits apart.
    if entity.occurred_at.is_none() && elodyne_memory::is_event_kind(&entity.kind) {
        out.push("No date: it waits under «Sin fecha» in the History. If the source says when it happened, update it with occurred_at.".to_string());
    }

    if let Some(session) = session {
        let confirmation = if a.doubt.is_some() { Confirmation::Suggested } else { Confirmation::Confirmed };
        out.extend(conversations::tie_to_conversation(state, &entity, session, confirmation, "agent", Some(AGENT_NAME)).await);
    }

    for link in a.links.unwrap_or_default() {
        let to = link_target(state, &link.to).await?;
        let (relation, from_ref, to_ref) = canonical_relation(state, &link.relation, entity.id.clone(), to.clone()).await?;
        let result = state.entities.add_relation(NewRelation {
            user_id: uid.clone(),
            from: from_ref,
            to: to_ref,
            relation,
            asserted_by: "agent".to_string(),
            asserted_by_name: Some(AGENT_NAME.to_string()),
            confirmation: if a.doubt.is_some() { Confirmation::Suggested } else { Confirmation::Confirmed },
            note: link.note.clone(),
        }).await;
        match result {
            Ok(_) => {
                let name = titles_of(state, std::slice::from_ref(&to)).await.remove(&to).unwrap_or(to);
                out.push(format!("Linked: {} → {name}", link.relation.trim()));
            }
            Err(e) => out.push(format!("Not linked ({} → {}): {e}", link.relation.trim(), link.to)),
        }
    }

    if let Some(question) = a.doubt.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let Some(project_id) = entity.project_id.clone().or_else(|| project.as_ref().map(|p| p.id.clone())) else {
            out.push("Not sent to the review inbox: it needs a project.".to_string());
            return Ok(out.join("\n"));
        };
        let suggested = match &a.suggested_components {
            Some(refs) if !refs.is_empty() => state.components.resolve_refs(uid, &project_id, refs).await.map_err(err)?,
            _ => Vec::new(),
        };
        state.reviews.add(NewReview {
            user_id: uid.clone(),
            project_id,
            kind: ReviewKind::Placement,
            title: clip(question, 200),
            detail: Some(format!("{}: {}", kind_label(&entity), entity.title)),
            payload: json!({ "entity_id": entity.id, "suggested_component_ids": suggested }),
            created_by: "agent".to_string(),
            created_by_name: Some(AGENT_NAME.to_string()),
            agent_context: None,
        }).await.map_err(err)?;
        out.push("Saved as unconfirmed; the question waits in the user's review inbox.".to_string());
    }
    Ok(out.join("\n"))
}

// ---------------------------------------------------------------------------
// entity_find
// ---------------------------------------------------------------------------

/// Every ref connected to `reference` (either direction).
async fn connected_refs(state: &AppState, reference: &str) -> Result<HashSet<String>, String> {
    let relations = state.entities.relations_of(&state.user_id, reference).await.map_err(err)?;
    Ok(relations.into_iter()
        .map(|r| if r.from_ref == reference { r.to_ref } else { r.from_ref })
        .collect())
}

async fn entity_find(state: &AppState, a: EntityFindArgs) -> Result<String, String> {
    const DEFAULT_LIMIT: usize = 20;
    const MAX_LIMIT: usize = 100;
    const SCAN_LIMIT: usize = 1_000;
    const MAX_WORDS: usize = 6;

    let limit = a.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let project = match &a.project {
        Some(p) => Some(resolve_project(state, p).await?),
        None => None,
    };

    let mut connected: Option<HashSet<String>> = None;
    if let Some(person) = &a.person {
        let person = find_person(state, person).await?;
        connected = Some(connected_refs(state, &person.id).await?);
    }
    if let Some(component) = &a.component {
        let project = project.as_ref().ok_or("filtering by component needs project")?;
        let component_id = resolve_component(state, &project.id, component).await?;
        let refs = connected_refs(state, &component_id).await?;
        connected = Some(match connected {
            Some(prev) => prev.intersection(&refs).cloned().collect(),
            None => refs,
        });
    }

    let filter = EntityFilter {
        user_id: state.user_id.clone(),
        project_id: project.as_ref().map(|p| p.id.clone()),
        with_global: project.is_some(),
        kind: a.kind.clone(),
        subtype: a.subtype.clone(),
        status: a.status.clone(),
        confirmation: a.unconfirmed.then_some(Confirmation::Suggested),
        text: a.query.clone().filter(|q| !q.trim().is_empty()),
        since: a.since.as_deref().map(to_datetime),
        limit: Some(if connected.is_some() { SCAN_LIMIT } else { limit + 1 }),
    };
    let mut found = state.entities.list(filter.clone()).await.map_err(err)?;
    if let Some(refs) = &connected {
        found.retain(|e| refs.contains(&e.id));
    }

    // Nothing has every word: show what has some of them, the most matching words first.
    let mut partial = false;
    let words: Vec<&str> = a.query.as_deref().unwrap_or("").split_whitespace().take(MAX_WORDS).collect();
    if found.is_empty() && words.len() > 1 {
        let mut hits: HashMap<String, (usize, Entity)> = HashMap::new();
        for word in &words {
            let one = EntityFilter { text: Some((*word).to_string()), ..filter.clone() };
            for e in state.entities.list(one).await.map_err(err)? {
                if connected.as_ref().is_none_or(|refs| refs.contains(&e.id)) {
                    hits.entry(e.id.clone()).or_insert((0, e)).0 += 1;
                }
            }
        }
        let mut ranked: Vec<(usize, Entity)> = hits.into_values().collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.updated_at.cmp(&a.1.updated_at)));
        found = ranked.into_iter().map(|(_, e)| e).collect();
        partial = !found.is_empty();
    }

    if found.is_empty() {
        return Ok("Nothing found. Try other words, another kind, or leave a filter out.".to_string());
    }
    let more = found.len() > limit;
    found.truncate(limit);
    let mut out = vec![format!(
        "{} found{}{}:",
        found.len(),
        if partial { " with some of the words (none has all of them)" } else { "" },
        if more { " (more exist: narrow the search or raise limit)" } else { "" },
    )];
    out.extend(found.iter().map(entity_line));
    Ok(out.join("\n"))
}

// ---------------------------------------------------------------------------
// entity_get
// ---------------------------------------------------------------------------

/// How a connection reads from the entity it was looked up from.
fn relation_phrase(c: &Connection, inverses: &HashMap<String, String>) -> String {
    match c.direction {
        Direction::Outgoing => c.relation.relation.clone(),
        Direction::Incoming => inverses.get(&c.relation.relation).cloned()
            .unwrap_or_else(|| format!("{} (from)", c.relation.relation)),
    }
}

fn connection_target(c: &Connection) -> String {
    match &c.other {
        Some(e) => format!("[{}] {} ({})", kind_label(e), e.title, e.id),
        None => c.other_ref.clone(),
    }
}

fn connection_marks(c: &Connection) -> String {
    let mut marks = Vec::new();
    if c.relation.confirmation == Confirmation::Suggested.as_str() {
        marks.push("suggested".to_string());
    }
    if let Some(note) = c.relation.note.as_deref().filter(|n| !n.trim().is_empty()) {
        marks.push(clip(note, 80));
    }
    if marks.is_empty() { String::new() } else { format!(" — {}", marks.join("; ")) }
}

fn commit_ref(e: &ActivityEvent) -> String {
    format!("commit:{}", &e.sha[..e.sha.len().min(12)])
}

/// The latest commits of a person (by their emails, in every project) or of a component (by its
/// anchors), newest first. Anything else has none of its own.
pub(crate) async fn recent_commit_events(state: &AppState, entity: &Entity, shown: usize) -> Result<Vec<ActivityEvent>, String> {
    let uid = &state.user_id;
    let (project_id, filter) = match entity.kind.as_str() {
        "person" => {
            let Some(person) = state.people.get(uid, &entity.id).await.map_err(err)? else { return Ok(Vec::new()) };
            if person.emails.is_empty() {
                return Ok(Vec::new());
            }
            (None, ActivityFilter { author_emails: Some(person.emails), limit: Some(shown), ..Default::default() })
        }
        "component" => {
            let Some(pid) = entity.project_id.clone() else { return Ok(Vec::new()) };
            let set = crate::routes::activity::component_files(state, &pid, &entity.id).await?;
            (Some(pid), ActivityFilter { files_matching: Some(set), limit: Some(shown), ..Default::default() })
        }
        _ => return Ok(Vec::new()),
    };
    let projects = match project_id {
        Some(pid) => vec![pid],
        None => state.projects.list(uid).await.map_err(err)?.into_iter().map(|p| p.id).collect(),
    };
    let mut events = Vec::new();
    for pid in projects {
        events.extend(state.activity.list(uid, &pid, filter.clone()).await.map_err(err)?);
    }
    events.sort_by(|a, b| b.occurred_at.cmp(&a.occurred_at));
    events.truncate(shown);
    Ok(events)
}

async fn recent_commits_for(state: &AppState, entity: &Entity) -> Result<Vec<String>, String> {
    const SHOWN: usize = 10;
    let uid = &state.user_id;
    let events = recent_commit_events(state, entity, SHOWN).await?;
    let by_email = state.people.by_email(uid).await.map_err(err)?;
    Ok(events.iter().map(|e| {
        let who = by_email.get(&e.author_email.to_lowercase()).map_or(e.author_name.as_str(), |p| p.name.as_str());
        format!("  {} · {who} · {} — {} file(s) · {}", short_date(&e.occurred_at), e.title, e.files_total, commit_ref(e))
    }).collect())
}

/// Fields the stores keep for themselves; entity_get shows them in their own lines.
/// `hash` and `root` are a source file's bookkeeping (its identity and its folder's id): the person and Claude
/// see its `path` and `original_name`.
pub(crate) const INTERNAL_FIELDS: [&str; 7] = ["anchors", "is_self", "auto_created", "synced_title", "started_how", "hash", "root"];

async fn entity_get(state: &AppState, a: EntityGetArgs) -> Result<String, String> {
    const CONTENT_PREVIEW: usize = 1_500;
    const MAX_CHAIN_LINES: usize = 60;
    const COMMITS_PER_COMPONENT: usize = 5;
    let uid = &state.user_id;
    let id = normalize_ref(&a.id);
    let entity = state.entities.get(uid, &id).await.map_err(err)?
        .ok_or_else(|| format!("no entity '{}'; entity_find gives the ids", a.id))?;
    let inverses: HashMap<String, String> = state.entities.catalog().relation_types().await.map_err(err)?
        .into_iter().map(|r| (r.name, r.inverse)).collect();

    let mut out = vec![format!("[{}] {} ({})", kind_label(&entity), entity.title, entity.id)];
    let project_name = match &entity.project_id {
        Some(pid) => state.projects.get(pid).await.ok().flatten().map(|p| p.name),
        None => None,
    };
    let mut meta = vec![project_name.unwrap_or_else(|| "no project".to_string()), entity.status.clone()];
    if entity.confirmation == Confirmation::Suggested.as_str() {
        meta.push("unconfirmed".to_string());
    }
    if let Some(when) = &entity.occurred_at {
        meta.push(format!("happened {}", short_date(when)));
    }
    let by = entity.created_by_name.clone().unwrap_or_else(|| entity.created_by.clone());
    meta.push(format!("saved {} by {by}", short_date(&entity.created_at)));
    out.push(meta.join(" · "));
    if !entity.summary.trim().is_empty() {
        out.push(format!("Summary: {}", entity.summary.trim()));
    }
    let parts: Vec<String> = entity.fields.as_object().into_iter().flatten()
        .filter(|(k, _)| !INTERNAL_FIELDS.contains(&k.as_str()))
        .map(|(k, v)| match v.as_str() {
            Some(s) => format!("{k}: {}", clip(s, 400)),
            None => format!("{k}: {v}"),
        })
        .collect();
    if !parts.is_empty() {
        out.push(format!("Fields: {}", parts.join(" | ")));
    }
    match entity.kind.as_str() {
        "person" => {
            if let Some(p) = state.people.get(uid, &entity.id).await.map_err(err)? {
                let ids: Vec<String> = p.emails.iter().chain(p.aliases.iter()).cloned().collect();
                if !ids.is_empty() {
                    out.push(format!("Known as: {}", ids.join(", ")));
                }
            }
        }
        "component" => {
            if let Some(c) = state.components.get(uid, &entity.id).await.map_err(err)? {
                let places: Vec<String> = c.anchors.iter().map(|a| match &a.symbol {
                    Some(sym) => format!("{}:{} ({sym})", a.root, a.glob),
                    None => format!("{}:{}", a.root, a.glob),
                }).collect();
                out.push(format!("Lives in: {}", if places.is_empty() { "(no anchors yet)".to_string() } else { places.join(", ") }));
            }
        }
        _ => {}
    }
    if entity.origin.as_object().is_some_and(|o| !o.is_empty()) && entity.origin != json!({ "kind": "conversation" }) {
        out.push(format!("Origin: {}", entity.origin));
    }
    if let Some(content) = entity.content.as_deref().filter(|c| !c.trim().is_empty()) {
        let total = content.chars().count();
        if a.full || total <= CONTENT_PREVIEW {
            out.push(format!("Content:\n{content}"));
        } else {
            out.push(format!(
                "Content (clipped to {CONTENT_PREVIEW} of {total} characters; call entity_get again with full=true to read it all):\n{}",
                clip(content, CONTENT_PREVIEW)
            ));
        }
    }

    let connections = state.entities.connections(uid, &entity.id).await.map_err(err)?;
    if connections.is_empty() {
        out.push("Connections: none.".to_string());
    } else {
        out.push("Connections:".to_string());
        for c in &connections {
            out.push(format!("  {} → {}{}", relation_phrase(c, &inverses), connection_target(c), connection_marks(c)));
        }
    }

    let commits = recent_commits_for(state, &entity).await?;
    if !commits.is_empty() {
        out.push("Recent commits:".to_string());
        out.extend(commits);
    }

    let depth = a.depth.unwrap_or(1).clamp(1, 3);
    if depth > 1 {
        let mut chain = Vec::new();
        let mut seen: HashSet<String> = HashSet::from([entity.id.clone()]);
        let mut queue: VecDeque<(Entity, usize)> = connections.iter()
            .filter_map(|c| c.other.clone())
            .filter(|e| seen.insert(e.id.clone()))
            .map(|e| (e, 2))
            .collect();
        while let Some((node, level)) = queue.pop_front() {
            if chain.len() >= MAX_CHAIN_LINES {
                chain.push("  … (stopped: open one of these with entity_get to go further)".to_string());
                break;
            }
            for c in state.entities.connections(uid, &node.id).await.map_err(err)? {
                if c.other_ref == entity.id {
                    continue;
                }
                chain.push(format!(
                    "  {}[{}] {} —{}→ {}{}",
                    "  ".repeat(level - 2), kind_label(&node), node.title,
                    relation_phrase(&c, &inverses), connection_target(&c), connection_marks(&c)
                ));
                if let Some(other) = c.other {
                    if level < depth && seen.insert(other.id.clone()) {
                        queue.push_back((other, level + 1));
                    }
                }
            }
        }
        if !chain.is_empty() {
            out.push("Further along:".to_string());
            out.extend(chain);
        }
        // When something was built: the latest commits on the components it is connected to.
        if entity.kind != "component" {
            let components = connections.iter()
                .filter_map(|c| c.other.as_ref())
                .filter(|e| e.kind == "component");
            for component in components {
                let commits = recent_commits_for(state, component).await?;
                if !commits.is_empty() {
                    out.push(format!("Recent commits on {}:", component.title));
                    out.extend(commits.into_iter().take(COMMITS_PER_COMPONENT));
                }
            }
        }
    }
    Ok(out.join("\n"))
}

// ---------------------------------------------------------------------------
// entity_delete, entity_link
// ---------------------------------------------------------------------------

async fn entity_delete(state: &AppState, a: EntityDeleteArgs) -> Result<String, String> {
    let uid = &state.user_id;
    let id = normalize_ref(&a.id);
    let entity = state.entities.get(uid, &id).await.map_err(err)?
        .ok_or_else(|| format!("no entity '{}'", a.id))?;
    if a.permanently {
        if entity.confirmation != Confirmation::Suggested.as_str() {
            return Err(format!(
                "«{}» is confirmed; only the user deletes confirmed items (in the app). Archive it instead.",
                entity.title
            ));
        }
        state.entities.delete(uid, &entity.id).await.map_err(err)?;
        return Ok(format!("Deleted «{}» and its connections.", entity.title));
    }
    state.entities.update(uid, &entity.id, EntityPatch { status: Some("archived".to_string()), ..Default::default() })
        .await.map_err(err)?;
    Ok(format!("Archived «{}». It stays findable with status=archived.", entity.title))
}

async fn entity_link(state: &AppState, a: EntityLinkArgs) -> Result<String, String> {
    let uid = &state.user_id;
    let from = link_target(state, &a.from).await?;
    let to = link_target(state, &a.to).await?;
    let (relation, from, to) = canonical_relation(state, &a.relation, from, to).await?;
    let names = titles_of(state, &[from.clone(), to.clone()]).await;
    let name = |r: &String| names.get(r).cloned().unwrap_or_else(|| r.clone());

    if a.remove || a.confirm {
        let existing = state.entities.relations_of(uid, &from).await.map_err(err)?
            .into_iter()
            .find(|r| r.from_ref == from && r.to_ref == to && r.relation == relation)
            .ok_or_else(|| format!("{} is not connected to {} by {relation}", name(&from), name(&to)))?;
        if a.remove {
            state.entities.remove_relation(uid, &existing.id).await.map_err(err)?;
            return Ok(format!("Disconnected: {} —{relation}→ {}", name(&from), name(&to)));
        }
        state.entities.set_relation_confirmation(uid, &existing.id, Confirmation::Confirmed).await.map_err(err)?;
        return Ok(format!("Confirmed: {} —{relation}→ {}", name(&from), name(&to)));
    }

    let (_, created) = state.entities.add_relation(NewRelation {
        user_id: uid.clone(),
        from: from.clone(),
        to: to.clone(),
        relation: relation.clone(),
        asserted_by: "agent".to_string(),
        asserted_by_name: Some(AGENT_NAME.to_string()),
        confirmation: Confirmation::Confirmed,
        note: a.note,
    }).await.map_err(err)?;
    Ok(format!(
        "{}: {} —{relation}→ {}",
        if created { "Connected" } else { "Already connected" }, name(&from), name(&to)
    ))
}

// ---------------------------------------------------------------------------
// catalog_list, catalog_add
// ---------------------------------------------------------------------------

async fn catalog_list(state: &AppState) -> Result<String, String> {
    let catalog = state.entities.catalog();
    let types = catalog.entity_types().await.map_err(err)?;
    let relations = catalog.relation_types().await.map_err(err)?;

    let mut out = vec!["Entity types (subtypes in brackets):".to_string()];
    for t in types.iter().filter(|t| t.parent.is_none()) {
        let subs: Vec<&str> = types.iter()
            .filter(|s| s.parent.as_deref() == Some(t.name.as_str()))
            .map(|s| s.name.as_str())
            .collect();
        let subs = if subs.is_empty() { String::new() } else { format!(" [{}]", subs.join(", ")) };
        out.push(format!("- {}{subs}: {}", t.name, t.description));
    }
    out.push("Relations (name / read from the other end: description; allowed from>to):".to_string());
    for r in &relations {
        out.push(format!("- {} / {}: {} ({})", r.name, r.inverse, r.description, r.pairs.join(", ")));
    }
    Ok(out.join("\n"))
}

async fn catalog_add(state: &AppState, a: CatalogAddArgs) -> Result<String, String> {
    let catalog = state.entities.catalog();
    match a.what.as_str() {
        "entity_type" => {
            let t = catalog.add_entity_type(&a.name, a.parent.as_deref(), &a.description, "agent").await.map_err(err)?;
            Ok(match t.parent {
                Some(parent) => format!("Added subtype {parent}/{}.", t.name),
                None => format!("Added type {}.", t.name),
            })
        }
        "relation" => {
            let inverse = a.inverse.as_deref().ok_or("a relation needs inverse (its name read from the other end)")?;
            let pairs = a.pairs.unwrap_or_else(|| vec!["*>*".to_string()]);
            let r = catalog.add_relation_type(&a.name, inverse, &a.description, &pairs, "agent").await.map_err(err)?;
            Ok(format!("Added relation {} / {} ({}).", r.name, r.inverse, r.pairs.join(", ")))
        }
        other => Err(format!("what must be \"entity_type\" or \"relation\", not '{other}'")),
    }
}

// ---------------------------------------------------------------------------
// review_list, review_resolve
// ---------------------------------------------------------------------------

async fn review_list(state: &AppState, a: ReviewListArgs) -> Result<String, String> {
    let project = resolve_project(state, &a.project).await?;
    let wanted = match a.state.as_deref() {
        None => Some(ReviewState::Open),
        Some("all") => None,
        Some(s) => Some(ReviewState::parse(s).ok_or_else(|| format!("state must be open, accepted, dismissed or all, not '{s}'"))?),
    };
    let items = state.reviews.list(&state.user_id, &project.id, wanted).await.map_err(err)?;
    if items.is_empty() {
        return Ok(format!("The review inbox of {} is empty.", project.name));
    }
    let mut refs: Vec<String> = Vec::new();
    for item in &items {
        if let Some(e) = item.payload.get("entity_id").and_then(Value::as_str) {
            refs.push(e.to_string());
        }
        if let Some(list) = item.payload.get("suggested_component_ids").and_then(Value::as_array) {
            refs.extend(list.iter().filter_map(Value::as_str).map(str::to_string));
        }
    }
    let names = titles_of(state, &refs).await;
    let mut out = vec![format!("{} item(s) in the review inbox of {}:", items.len(), project.name)];
    for item in &items {
        let mut line = format!("- {} · {} · {}", item.title, item.state.as_str(), item.id);
        if let Some(e) = item.payload.get("entity_id").and_then(Value::as_str) {
            line.push_str(&format!("\n    about: {} ({e})", names.get(e).cloned().unwrap_or_else(|| "(deleted)".to_string())));
        }
        let suggested: Vec<String> = item.payload.get("suggested_component_ids").and_then(Value::as_array)
            .map(|l| l.iter().filter_map(Value::as_str).map(|c| names.get(c).cloned().unwrap_or_else(|| c.to_string())).collect())
            .unwrap_or_default();
        if !suggested.is_empty() {
            line.push_str(&format!("\n    suggested: {}", suggested.join(", ")));
        }
        out.push(line);
    }
    Ok(out.join("\n"))
}

async fn review_resolve(state: &AppState, a: ReviewResolveArgs) -> Result<String, String> {
    let action = ReviewAction::parse(&a.action).map_err(err)?;
    let done = resolve_item(state, a.id.trim(), action, a.components).await.map_err(err)?;
    Ok(format!("{} «{}».", if action == ReviewAction::Accept { "Accepted" } else { "Dismissed" }, done.title))
}

// ---------------------------------------------------------------------------
// commit_list
// ---------------------------------------------------------------------------

fn since_arg(raw: Option<&str>) -> Result<String, String> {
    const DEFAULT_DAYS: i64 = 30;
    let days_back = |days: i64| (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(days_back(DEFAULT_DAYS)),
        Some(s) => match s.strip_suffix('d') {
            Some(n) => n.parse::<i64>().map(|d| days_back(d.max(1)))
                .map_err(|_| format!("since must be YYYY-MM-DD or a number of days like \"90d\", not '{s}'")),
            None => Ok(to_datetime(s)),
        },
    }
}

async fn commit_list(state: &AppState, a: CommitListArgs) -> Result<String, String> {
    const DEFAULT_LIMIT: usize = 30;
    const MAX_LIMIT: usize = 200;
    let uid = &state.user_id;
    let project = resolve_project(state, &a.project).await?;

    let mut notes = Vec::new();
    if a.refresh {
        match crate::routes::activity::import_detached(state, &project.id, true).await {
            Ok(s) => notes.push(format!("(read {} commit(s) from git)", s.commits)),
            Err(e) => notes.push(format!("(could not read git: {e})")),
        }
    } else {
        let refresh = crate::routes::activity::refresh_if_stale(state, &project.id).await;
        if let Some(e) = refresh.error {
            notes.push(format!("(git: {e})"));
        }
        if refresh.importing {
            notes.push("(the git history is still being read: the list may be incomplete; ask again in a minute)".to_string());
        }
    }

    let author_emails = match &a.person {
        Some(p) => Some(find_person(state, p).await?.emails),
        None => None,
    };
    let files_matching = match &a.component {
        Some(c) => {
            let id = resolve_component(state, &project.id, c).await?;
            Some(crate::routes::activity::component_files(state, &project.id, &id).await?)
        }
        None => None,
    };
    let limit = a.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let mut events = state.activity.list(uid, &project.id, ActivityFilter {
        since: Some(since_arg(a.since.as_deref())?),
        until: a.until.as_deref().map(to_datetime),
        author_emails,
        files_matching,
        limit: Some(limit),
    }).await.map_err(err)?;
    crate::routes::activity::attach_people(state, &mut events, &mut []).await;

    let people = state.people.list(uid).await.map_err(err)?;
    let components = state.components.list(uid, &project.id).await.map_err(err)?;
    let matcher = match project.roots.iter().find(|r| r.role == RootRole::Primary) {
        Some(root) => state.components.matcher(uid, &project.id, &root.id).await.map_err(err)?,
        None => elodyne_memory::ComponentMatcher::default(),
    };

    let mut out = notes;
    if events.is_empty() {
        out.push("No commits with these filters.".to_string());
        return Ok(out.join("\n"));
    }
    out.push(format!("{} commit(s) in {}, newest first:", events.len(), project.name));
    for e in &events {
        let who = e.person_id.as_deref()
            .and_then(|id| people.iter().find(|p| p.id == id))
            .map_or_else(|| e.author_name.clone(), |p| p.name.clone());
        let touched: Vec<String> = matcher.components_for(&e.files).iter()
            .filter_map(|id| components.iter().find(|c| &c.id == id).map(|c| c.title.clone()))
            .collect();
        let touched = if touched.is_empty() { String::new() } else { format!(" [{}]", touched.join(", ")) };
        let merge = if e.kind == elodyne_memory::ACTIVITY_KIND_MERGE { " (merge)" } else { "" };
        out.push(format!(
            "- {} · {who} · {}{merge}{touched} — {} file(s) · {}",
            short_date(&e.occurred_at), e.title, e.files_total, commit_ref(e)
        ));
    }
    Ok(out.join("\n"))
}

// ---------------------------------------------------------------------------
// project_list, project_save
// ---------------------------------------------------------------------------

fn project_lines(p: &Project) -> Vec<String> {
    let mut out = vec![format!("- {} ({}){}", p.name, p.id,
        p.description.as_deref().map(|d| format!(" — {}", clip(d, 120))).unwrap_or_default())];
    for r in &p.roots {
        let role = if r.role == RootRole::Primary { "code" } else { "folder" };
        let label = if r.label.trim().is_empty() { String::new() } else { format!(" \"{}\"", r.label) };
        out.push(format!("    {role}{label}: {} (folder id {})", r.path, r.id));
    }
    out
}

async fn project_list(state: &AppState) -> Result<String, String> {
    let projects = state.projects.list(&state.user_id).await.map_err(err)?;
    if projects.is_empty() {
        return Ok("No projects yet; project_save creates one.".to_string());
    }
    let mut out = vec![format!("{} project(s):", projects.len())];
    for p in &projects {
        out.extend(project_lines(p));
    }
    Ok(out.join("\n"))
}

async fn project_save(state: &AppState, a: ProjectSaveArgs) -> Result<String, String> {
    let uid = &state.user_id;
    let mut notes = Vec::new();
    let (mut project, created) = match &a.project {
        None => {
            let name = a.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).ok_or("name is required to create a project")?;
            let p = state.projects.create(NewProject {
                user_id: uid.clone(),
                name: name.to_string(),
                color: None,
                path: a.folder.clone(),
                description: a.description.clone(),
                stack: a.stack.clone(),
                conventions: a.conventions.clone(),
            }).await.map_err(err)?;
            (p, true)
        }
        Some(reference) => {
            let current = resolve_project(state, reference).await?;
            let patch = PatchProject {
                name: a.name.clone(),
                color: None,
                path: a.folder.clone().map(Some),
                description: a.description.clone().map(Some),
                stack: a.stack.clone().map(Some),
                conventions: a.conventions.clone().map(Some),
            };
            let p = state.projects.update(&current.id, patch).await.map_err(err)?
                .ok_or_else(|| format!("project '{reference}' not found"))?;
            (p, false)
        }
    };

    for folder in a.add_folders.unwrap_or_default() {
        let input = NewProjectRoot {
            id: None,
            path: folder.path.clone(),
            label: folder.label.clone(),
            role: RootRole::Documents,
            index_documents: false,
            exclude: Vec::new(),
        };
        match state.projects.add_root(&project.id, input).await.map_err(err)? {
            Some((p, warnings)) => {
                project = p;
                notes.extend(warnings.into_iter().map(|w| format!("Note: {w}")));
            }
            None => return Err("the project disappeared while saving".to_string()),
        }
    }
    for root_id in a.remove_folders.unwrap_or_default() {
        match state.projects.remove_root(&project.id, &root_id).await.map_err(err)? {
            Some(p) => project = p,
            None => notes.push(format!("No folder '{root_id}' in this project.")),
        }
    }

    // Hooks an older Elodyne installed in this folder would now run twice.
    if created {
        if let Some(path) = &project.path {
            let cleaned = crate::agent_config::clean_project_folder(std::path::Path::new(path)).await;
            notes.extend(cleaned.errors.iter().map(|e| format!("Note: {e}")));
        }
    }

    let mut out = vec![format!("{} project:", if created { "Created" } else { "Updated" })];
    out.extend(project_lines(&project));
    out.extend(notes);
    Ok(out.join("\n"))
}

// ---------------------------------------------------------------------------
// REST: GET /api/v1/mcp/tools, POST /api/v1/mcp/call
// ---------------------------------------------------------------------------

pub async fn list_tools() -> Json<Value> {
    Json(tools_list_value())
}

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

pub async fn call_tool(State(state): State<AppState>, Json(req): Json<McpCallRequest>) -> Json<McpCallResponse> {
    let (text, is_error) = match execute_tool_call(&state, &req.name, req.arguments).await {
        Ok(text) => (text, false),
        Err(e) => (e, true),
    };
    Json(McpCallResponse { content: vec![McpContent { kind: "text", text }], is_error })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_are_twelve_tools_with_flat_schemas_and_hints() {
        let list = tools_list_value();
        let tools = list["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 12);
        for t in tools {
            let schema = &t["inputSchema"];
            assert_eq!(schema["type"], "object", "{} needs an object schema", t["name"]);
            let text = schema.to_string();
            assert!(!text.contains("$ref") && !text.contains("definitions"), "{} schema must be inlined", t["name"]);
            assert!(t["annotations"]["readOnlyHint"].is_boolean());
        }
        let always: Vec<&str> = tools.iter()
            .filter(|t| t["_meta"]["anthropic/alwaysLoad"] == true)
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(always, ["entity_save", "entity_find"]);
        let read_only = tools.iter().filter(|t| t["annotations"]["readOnlyHint"] == true).count();
        assert_eq!(read_only, 6);
    }

    /// The text that tells Claude which kinds it may save is written by hand: a kind added to the
    /// catalog and left out of it would never be offered.
    #[test]
    fn the_save_tool_names_every_built_in_kind() {
        let list = tools_list_value();
        let save = list["tools"].as_array().unwrap().iter().find(|t| t["name"] == "entity_save").unwrap();
        let described = save["inputSchema"]["properties"]["kind"]["description"].as_str().unwrap();
        let named: Vec<&str> = described.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').collect();
        for kind in elodyne_memory::builtin_kinds() {
            assert!(named.contains(&kind), "entity_save does not name the kind '{kind}': {described}");
        }
    }

    #[test]
    fn unknown_arguments_are_reported_with_the_valid_ones() {
        let e = parse::<EntityGetArgs>("entity_get", json!({ "id": "x", "deep": 2 })).err().unwrap();
        assert!(e.contains("deep") && e.contains("depth"), "{e}");
    }

    #[test]
    fn references_and_dates_are_normalized() {
        let id = "3f2a9c1d-0000-4000-8000-000000000000";
        assert_eq!(normalize_ref(id), format!("entity:{id}"));
        assert_eq!(normalize_ref("commit:abc123"), "commit:abc123");
        assert_eq!(to_datetime("2026-11-20"), "2026-11-20T00:00:00Z");
        assert!(since_arg(Some("90d")).is_ok());
        assert!(since_arg(Some("xd")).is_err());
    }

    // ── Conversations ────────────────────────────────────────────────────────

    const SESSION: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";

    struct World {
        _dir:    tempfile::TempDir,
        state:   AppState,
        project: String,
    }

    async fn world() -> World {
        let dir = tempfile::TempDir::new().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(elodyne_memory::NewProject {
            user_id: state.user_id.clone(), name: "Albi".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        World { _dir: dir, state, project }
    }

    fn save_args(value: Value) -> EntitySaveArgs {
        serde_json::from_value(value).unwrap()
    }

    async fn conversations_of(w: &World) -> Vec<Entity> {
        w.state.entities.find_conversations(&w.state.user_id, &[SESSION.to_string()]).await.unwrap()
    }

    #[tokio::test]
    async fn what_is_saved_with_a_session_is_tied_to_that_conversation() {
        let w = world().await;
        let first = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Use weighted score", "project": w.project, "session": SESSION,
        }))).await.unwrap();
        assert!(first.contains("Tied to its conversation"), "{first}");
        entity_save(&w.state, save_args(json!({
            "kind": "task", "title": "Write the migration", "project": w.project, "session": SESSION,
        }))).await.unwrap();

        let conversations = conversations_of(&w).await;
        assert_eq!(conversations.len(), 1, "both came from one conversation");
        let from = w.state.entities.connections(&w.state.user_id, &conversations[0].id).await.unwrap();
        let titles: HashSet<String> = from.iter().filter_map(|c| c.other.as_ref().map(|e| e.title.clone())).collect();
        assert_eq!(titles, HashSet::from(["Use weighted score".to_string(), "Write the migration".to_string()]));
        assert!(from.iter().all(|c| c.relation.relation == "came_from"));
    }

    #[tokio::test]
    async fn only_a_dated_fact_is_told_it_waits_without_a_date() {
        let w = world().await;
        let decision = entity_save(&w.state, save_args(json!({ "kind": "decision", "title": "Use weighted score", "project": w.project }))).await.unwrap();
        assert!(decision.contains("No date"), "a decision is a fact for the timeline: {decision}");
        let lesson = entity_save(&w.state, save_args(json!({ "kind": "lesson", "title": "Secrets go in Key Vault", "project": w.project }))).await.unwrap();
        assert!(!lesson.contains("No date"), "a lesson is not an event: {lesson}");
        let dated = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Use SQL Server", "project": w.project, "occurred_at": "2026-11-20",
        }))).await.unwrap();
        assert!(!dated.contains("No date"), "{dated}");
    }

    #[tokio::test]
    async fn a_long_document_says_it_was_clipped_unless_asked_whole() {
        let w = world().await;
        let text = "x".repeat(4_000);
        let out = entity_save(&w.state, save_args(json!({
            "kind": "source", "subtype": "document", "title": "Long minutes", "project": w.project, "content": text,
        }))).await.unwrap();
        let id = saved_id(&out);
        let get = |full: bool| EntityGetArgs { id: id.clone(), depth: None, full };

        let clipped = entity_get(&w.state, get(false)).await.unwrap();
        assert!(clipped.contains("clipped to 1500 of 4000 characters"), "{clipped}");
        assert!(clipped.contains("full=true"), "{clipped}");
        assert!(!clipped.contains(&text));

        let whole = entity_get(&w.state, get(true)).await.unwrap();
        assert!(whole.contains(&text));
        assert!(!whole.contains("clipped"), "{whole}");
    }

    #[tokio::test]
    async fn a_short_document_is_shown_without_a_clipped_notice() {
        let w = world().await;
        let out = entity_save(&w.state, save_args(json!({
            "kind": "source", "subtype": "document", "title": "Short note", "project": w.project, "content": "all of it",
        }))).await.unwrap();
        let shown = entity_get(&w.state, EntityGetArgs { id: saved_id(&out), depth: None, full: false }).await.unwrap();
        assert!(shown.contains("Content:\nall of it"), "{shown}");
        assert!(!shown.contains("clipped"));
    }

    #[tokio::test]
    async fn a_plan_keeps_its_steps_comes_from_the_conversation_and_has_tasks_part_of_it() {
        let w = world().await;
        let steps = "## Fase 1\n- [ ] Revisar el contrato\n- [x] Pedir acceso";
        let plan = entity_save(&w.state, save_args(json!({
            "kind": "plan", "title": "Migrar el servidor", "project": w.project, "content": steps, "session": SESSION,
        }))).await.unwrap();
        let plan_id = saved_id(&plan);
        let stored = w.state.entities.get(&w.state.user_id, &plan_id).await.unwrap().unwrap();
        assert_eq!(stored.content.as_deref(), Some(steps));
        let conversation = w.state.entities.find_conversation(&w.state.user_id, SESSION).await.unwrap().unwrap();
        let ties = w.state.entities.connections(&w.state.user_id, &plan_id).await.unwrap();
        assert!(ties.iter().any(|c| c.relation.relation == "came_from" && c.other_ref == conversation.id), "tied to the conversation it was said in");

        let task = entity_save(&w.state, save_args(json!({
            "kind": "task", "title": "Revisar el contrato", "project": w.project,
            "links": [{ "relation": "part_of", "to": plan_id }],
        }))).await.unwrap();
        assert!(!task.contains("could not") && !task.to_lowercase().contains("error"), "a task can be part of a plan: {task}");
        let of_plan = w.state.entities.connections(&w.state.user_id, &plan_id).await.unwrap();
        assert!(of_plan.iter().any(|c| c.relation.relation == "part_of"), "the plan knows its task");
    }

    /// The id inside "Saved decision «…» (entity:<id>) in …".
    fn saved_id(out: &str) -> String {
        let start = out.find("(entity:").expect("an id in the answer") + 1;
        out[start..].split(')').next().unwrap().to_string()
    }

    #[tokio::test]
    async fn a_quote_is_kept_in_the_origin_so_the_message_can_be_found_again() {
        let w = world().await;
        let out = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Use weighted score", "project": w.project, "session": SESSION,
            "quote": "  vamos a usar  puntaje
ponderado  ",
        }))).await.unwrap();
        let saved = w.state.entities.get(&w.state.user_id, &saved_id(&out)).await.unwrap().unwrap();
        assert_eq!(saved.origin, json!({ "kind": "conversation", "quote": "vamos a usar puntaje ponderado" }));
    }

    #[tokio::test]
    async fn a_quote_added_later_joins_the_origin_it_already_had() {
        let w = world().await;
        let out = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Use weighted score", "project": w.project, "session": SESSION,
            "origin": { "kind": "conversation", "seq": 7 },
        }))).await.unwrap();
        let id = saved_id(&out);
        entity_save(&w.state, save_args(json!({ "id": id, "quote": "vamos a usar puntaje ponderado" }))).await.unwrap();
        let saved = w.state.entities.get(&w.state.user_id, &id).await.unwrap().unwrap();
        assert_eq!(saved.origin, json!({ "kind": "conversation", "seq": 7, "quote": "vamos a usar puntaje ponderado" }));
    }

    #[tokio::test]
    async fn a_quote_too_short_too_long_or_without_a_conversation_is_refused() {
        let w = world().await;
        let long = "x".repeat(MAX_QUOTE_CHARS + 1);
        for (quote, session) in [("corto", Some(SESSION)), (long.as_str(), Some(SESSION)), ("una cita que sí alcanza", None)] {
            let mut args = json!({ "kind": "decision", "title": "Never saved", "project": w.project, "quote": quote });
            if let Some(session) = session { args["session"] = json!(session); }
            let e = entity_save(&w.state, save_args(args)).await.unwrap_err();
            assert!(e.contains("quote"), "{e}");
        }
        assert!(conversations_of(&w).await.is_empty(), "nothing was saved");
    }

    #[tokio::test]
    async fn a_quote_is_refused_for_what_was_not_said_in_a_conversation() {
        let w = world().await;
        let quote = "una cita que sí alcanza";
        for args in [
            json!({ "kind": "person", "title": "Ana Pérez", "quote": quote, "session": SESSION, "project": w.project }),
            json!({ "kind": "component", "title": "Login", "quote": quote, "session": SESSION, "project": w.project }),
            json!({ "kind": "source", "subtype": "conversation", "title": "Resumen", "quote": quote, "session": SESSION, "project": w.project }),
        ] {
            let e = entity_save(&w.state, save_args(args)).await.unwrap_err();
            assert!(e.contains("quote"), "{e}");
        }
        let out = entity_save(&w.state, save_args(json!({ "kind": "person", "title": "Ana Pérez" }))).await.unwrap();
        let e = entity_save(&w.state, save_args(json!({ "id": saved_id(&out), "quote": quote }))).await.unwrap_err();
        assert!(e.contains("takes no quote"), "{e}");
    }

    #[tokio::test]
    async fn a_quote_with_an_origin_that_is_not_an_object_is_refused_and_a_missing_kind_is_filled_in() {
        let w = world().await;
        let quote = "una cita que sí alcanza";
        let e = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Never saved", "project": w.project, "session": SESSION, "quote": quote, "origin": "texto",
        }))).await.unwrap_err();
        assert!(e.contains("origin must be an object"), "{e}");

        let out = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Use weighted score", "project": w.project, "session": SESSION, "quote": quote,
            "origin": { "seq": 3 },
        }))).await.unwrap();
        let saved = w.state.entities.get(&w.state.user_id, &saved_id(&out)).await.unwrap().unwrap();
        assert_eq!(saved.origin, json!({ "kind": "conversation", "seq": 3, "quote": quote }));
    }

    #[tokio::test]
    async fn without_a_session_nothing_is_tied_and_a_bad_session_is_refused() {
        let w = world().await;
        let out = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Use weighted score", "project": w.project,
        }))).await.unwrap();
        assert!(!out.contains("conversation"), "{out}");
        assert!(conversations_of(&w).await.is_empty(), "nothing is guessed");

        let e = entity_save(&w.state, save_args(json!({
            "kind": "decision", "title": "Another", "project": w.project, "session": "../../etc/passwd",
        }))).await.unwrap_err();
        assert!(e.contains("session"), "{e}");
        assert!(w.state.entities.find_conversation(&w.state.user_id, SESSION).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn the_summary_of_a_conversation_updates_the_entity_the_conversation_already_has() {
        let w = world().await;
        let (hooked, _) = crate::routes::conversations::register(&w.state, &w.project, SESSION, Some("startup")).await.unwrap();

        let out = entity_save(&w.state, save_args(json!({
            "kind": "source", "subtype": "conversation", "project": w.project, "session": SESSION,
            "summary": "We chose the weighted score.",
        }))).await.unwrap();
        assert!(out.starts_with("Updated"), "{out}");

        let conversations = conversations_of(&w).await;
        assert_eq!(conversations.len(), 1, "not a second entity");
        assert_eq!(conversations[0].id, hooked.id);
        assert_eq!(conversations[0].summary, "We chose the weighted score.");
        assert_eq!(conversations[0].fields["session_id"], SESSION);
    }

    #[tokio::test]
    async fn people_and_components_ignore_the_session() {
        let w = world().await;
        let out = entity_save(&w.state, save_args(json!({
            "kind": "person", "title": "Ana Pérez", "session": SESSION,
        }))).await.unwrap();
        assert!(!out.contains("conversation"), "{out}");
        assert!(conversations_of(&w).await.is_empty());
    }
}
