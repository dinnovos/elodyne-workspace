// EntityStore — the project memory: entities and the relations between them.
//
// An entity is any piece of project knowledge (a person, a decision, a meeting, a component...)
// whose type and subtype live in the catalog. A relation connects two things by reference
// (`entity:<uuid>` or `commit:<repo>:<sha>`), says who asserted it and whether it is confirmed,
// and must be allowed by its relation type.
//
// Rules this store enforces so the memory stays ordered:
//   - the kind (and subtype) must exist in the catalog;
//   - saving an entity whose title already exists for the same kind and project returns the
//     existing one instead of creating a duplicate, unless the caller insists;
//   - a relation must connect kinds its type allows, may not connect a thing to itself, is not
//     stored twice, and `part_of` may not form a cycle.
//
// Design: docs/requirements-draft.md §4.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::catalog::{CatalogStore, KIND_COMMIT};
use crate::diagram::{self, DiagramLimits};
use crate::surreal_db::{entity_vector_index_dim, rebuild_entity_vector_index, SurrealDb};
use crate::error::MemoryError;

pub const MAX_TITLE_LEN: usize = 200;
pub const MAX_SUMMARY_LEN: usize = 2_000;
pub const MAX_CONTENT_LEN: usize = 100_000;
/// A source (minutes, an email, a document) keeps the whole text it was made from: a long meeting is
/// far past `MAX_CONTENT_LEN`. Lists and graphs never carry the content, it is read only on request.
pub const MAX_SOURCE_CONTENT_LEN: usize = 4 * 1024 * 1024;
pub const MAX_NOTE_LEN: usize = 500;
pub const DEFAULT_LIST_LIMIT: usize = 50;
pub const MAX_LIST_LIMIT: usize = 200;
/// Most rows `browse` reads.
pub const MAX_BROWSE: usize = 2000;
/// Largest page of `timeline` and `undated`.
pub const MAX_TIMELINE_LIMIT: usize = 2000;
/// Most rows `kind_times_since` reads: enough for years of a busy project, and a bound on the answer.
pub const MAX_KIND_TIMES: usize = 20_000;
/// States (the free `state` field) that say a thing is still open.
pub const OPEN_STATES: [&str; 5] = ["abierta", "abierto", "open", "todo", "in_progress"];
/// Saved with a doubt: it waits for someone to confirm it.
const REVIEW_CLAUSE: &str = "confirmation = 'suggested'";
/// Open: a thing of a kind that waits for someone (`kinds_open`) that nobody has attended to, or
/// anything whose own state says it is open.
/// The History widget draws the same rule in `stateChip` (src/widgets/history/format.ts); one thing it
/// knows and this does not: a decision another one replaced reads as replaced there even if its state says open.
const OPEN_CLAUSE: &str = "(((fields.state IN [NONE, NULL, '']) AND status = 'active' AND kind IN $open_kinds) OR fields.state IN $open_states)";
/// The subtype of the entities that stand for a Claude Code conversation (kind `source`).
pub const CONVERSATION_SUBTYPE: &str = "conversation";
/// Most conversations looked up at once.
const MAX_CONVERSATION_LOOKUP: usize = 200;
/// Hops followed when checking that `part_of` stays acyclic.
const MAX_PART_OF_DEPTH: usize = 64;

/// `done`: attended to (a task finished, a question answered, an error fixed); it stays visible.
/// `archived` leaves the lists; `superseded` was replaced by another one.
pub const STATUSES: &[&str] = &["active", "done", "superseded", "archived"];
pub const AUTHORS: &[&str] = &["user", "agent", "auto"];

const ENTITY_PREFIX: &str = "entity:";
const COMMIT_PREFIX: &str = "commit:";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// Whether a person has confirmed a piece of knowledge, or an agent only suggested it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Confirmation {
    Confirmed,
    Suggested,
}

impl Confirmation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Confirmed => "confirmed",
            Self::Suggested => "suggested",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "confirmed" => Some(Self::Confirmed),
            "suggested" => Some(Self::Suggested),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Entity {
    /// `entity:<uuid>`.
    pub id:              String,
    pub project_id:      Option<String>,
    pub kind:            String,
    pub subtype:         Option<String>,
    pub title:           String,
    pub summary:         String,
    /// Full text, kept only when the original does not exist as a file.
    pub content:         Option<String>,
    pub status:          String,
    pub confirmation:    String,
    /// When the thing happened (RFC 3339): the date of a meeting, of a decision.
    pub occurred_at:     Option<String>,
    /// Only the day of `occurred_at` is known (it was given as `YYYY-MM-DD`, stored at 12:00 UTC,
    /// which is the same calendar day in every time zone from UTC-12 to UTC+11).
    pub occurred_day_only: bool,
    /// Where it comes from: `{ "kind": "file" | "commit" | "url" | ..., "ref": "..." }`.
    pub origin:          Value,
    /// Fields specific to the type (rationale, priority, anchors, emails...).
    pub fields:          Value,
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
    pub created_at:      String,
    pub updated_at:      String,
}

#[derive(Debug, Clone)]
pub struct NewEntity {
    pub user_id:         String,
    pub project_id:      Option<String>,
    pub kind:            String,
    pub subtype:         Option<String>,
    pub title:           String,
    pub summary:         String,
    pub content:         Option<String>,
    /// Defaults to `active`.
    pub status:          Option<String>,
    pub confirmation:    Confirmation,
    pub occurred_at:     Option<String>,
    pub origin:          Value,
    pub fields:          Value,
    /// `user`, `agent` or `auto`.
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

/// The conversation an entity is about to stand for.
#[derive(Debug, Clone)]
pub struct NewConversation {
    pub user_id:     String,
    pub project_id:  String,
    /// The UUID Claude Code gives the conversation.
    pub session_id:  String,
    pub title:       String,
    /// When it started (RFC 3339).
    pub occurred_at: String,
    /// How Claude Code says it began: startup, resume, clear, compact or fork.
    pub started_how: Option<String>,
}

/// True for `8-4-4-4-12` hexadecimal digits: the id Claude Code gives a conversation, and the only
/// text that ever reaches a file path, a command or a lookup as one.
pub fn is_session_id(text: &str) -> bool {
    text.len() == 36
        && text.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// A partial update. `None` leaves a field as it is; for the optional fields `Some(None)`
/// clears it.
#[derive(Debug, Clone, Default)]
pub struct EntityPatch {
    pub subtype:      Option<Option<String>>,
    pub title:        Option<String>,
    pub summary:      Option<String>,
    pub content:      Option<Option<String>>,
    pub status:       Option<String>,
    pub confirmation: Option<Confirmation>,
    pub occurred_at:  Option<Option<String>>,
    /// Replaces the origin.
    pub origin:       Option<Value>,
    /// Merged into the existing fields; a `null` value removes that field.
    pub fields:       Option<Value>,
}

/// Result of `create`: the new entity, or the entities that already look like it.
#[derive(Debug, Clone)]
#[allow(clippy::large_enum_variant)] // short-lived value returned once per save
pub enum CreateOutcome {
    Created(Entity),
    Similar(Vec<Entity>),
}

#[derive(Debug, Clone, Default)]
pub struct EntityFilter {
    pub user_id:      String,
    pub project_id:   Option<String>,
    /// With a project filter, also return entities that belong to no project (people...).
    pub with_global:  bool,
    pub kind:         Option<String>,
    pub subtype:      Option<String>,
    /// `None` lists every status except `archived`.
    pub status:       Option<String>,
    pub confirmation: Option<Confirmation>,
    /// Full-text query over title, summary and content.
    pub text:         Option<String>,
    /// RFC 3339 or `YYYY-MM-DD`; only entities updated since then.
    pub since:        Option<String>,
    pub limit:        Option<usize>,
}

/// What waits for someone: the three things the History's attention band counts and filters by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Attention {
    /// Saved after this instant (RFC 3339 or `YYYY-MM-DD`).
    New(String),
    /// Saved with a doubt.
    Review,
    /// Waiting to be attended to (see `kinds_open`).
    Open,
}

/// How many dated entities of a project wait for someone, as `timeline` would list them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct AttentionCounts {
    /// Saved after the instant asked for; `None` when none was asked for.
    pub new:    Option<usize>,
    pub review: usize,
    pub open:   usize,
}

/// The one row `attention_counts` reads: each figure counts the entities its condition holds for.
#[derive(Debug, Deserialize)]
struct CountsRow {
    review: usize,
    open:   usize,
    new:    Option<usize>,
}

/// What `timeline` returns: a project's dated entities.
#[derive(Debug, Clone, Default)]
pub struct TimelineFilter {
    pub user_id:       String,
    pub project_id:    String,
    /// RFC 3339 or `YYYY-MM-DD`: only facts that happened before it (the page cursor).
    pub before:        Option<String>,
    /// RFC 3339 or `YYYY-MM-DD`: only facts that happened at or after it.
    pub from:          Option<String>,
    /// Only these kinds.
    pub kinds:         Option<Vec<String>>,
    /// Never these kinds (people and components are not events).
    pub exclude_kinds: Vec<String>,
    /// Only these entities (bare uuids).
    pub ids:           Option<Vec<String>>,
    /// Full-text query over title, summary and content.
    pub text:          Option<String>,
    /// Only what waits for someone.
    pub attention:     Option<Attention>,
    pub limit:         Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Relation {
    pub id:               String,
    pub from_ref:         String,
    pub to_ref:           String,
    pub relation:         String,
    pub asserted_by:      String,
    pub asserted_by_name: Option<String>,
    pub confirmation:     String,
    pub note:             Option<String>,
    pub created_at:       String,
}

#[derive(Debug, Clone)]
pub struct NewRelation {
    pub user_id:          String,
    pub from:             String,
    pub to:               String,
    pub relation:         String,
    /// `user`, `agent` or `auto`.
    pub asserted_by:      String,
    pub asserted_by_name: Option<String>,
    pub confirmation:     Confirmation,
    pub note:             Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Outgoing,
    Incoming,
}

/// A relation seen from one entity, with the entity at the other end when it is one.
#[derive(Debug, Clone, Serialize)]
pub struct Connection {
    pub relation:  Relation,
    pub direction: Direction,
    pub other_ref: String,
    pub other:     Option<Entity>,
}

// ---------------------------------------------------------------------------
// References and helpers
// ---------------------------------------------------------------------------

/// A parsed reference to something a relation can point at.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Ref {
    Entity(String),
    Commit(String),
}

impl Ref {
    fn parse(raw: &str) -> Result<Self, MemoryError> {
        let raw = raw.trim();
        if let Some(rest) = raw.strip_prefix(COMMIT_PREFIX) {
            return if rest.len() >= 4 && rest.len() <= 300 && !rest.contains(char::is_whitespace) {
                Ok(Self::Commit(rest.to_string()))
            } else {
                Err(invalid(format!("'{raw}' is not a commit reference; use commit:<repo>:<sha>")))
            };
        }
        let id = raw.strip_prefix(ENTITY_PREFIX).unwrap_or(raw);
        Uuid::parse_str(id)
            .map(|u| Self::Entity(u.to_string()))
            .map_err(|_| invalid(format!("'{raw}' is not a valid reference; use entity:<id> or commit:<repo>:<sha>")))
    }

    fn render(&self) -> String {
        match self {
            Self::Entity(id) => format!("{ENTITY_PREFIX}{id}"),
            Self::Commit(c) => format!("{COMMIT_PREFIX}{c}"),
        }
    }
}

/// Record ids of entities, to read them by key instead of scanning the table.
fn entity_things(ids: &[String]) -> Vec<Thing> {
    ids.iter().map(|id| Thing::from(("entity".to_string(), id.clone()))).collect()
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

/// Lowercased, trimmed, whitespace collapsed: two titles with the same key are the same title.
fn title_key(title: &str) -> String {
    title.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Accepts RFC 3339 or `YYYY-MM-DD` and returns RFC 3339.
fn normalize_instant(what: &str, raw: &str) -> Result<String, MemoryError> {
    let raw = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
        return Ok(dt.to_rfc3339());
    }
    if let Ok(d) = NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        return Ok(format!("{d}T00:00:00+00:00"));
    }
    Err(invalid(format!("{what} '{raw}' is not a date; use YYYY-MM-DD or RFC 3339")))
}

/// A date given as `YYYY-MM-DD` has no time of day: it is stored at 12:00 UTC and flagged, so
/// views show the day without inventing an hour. Noon, not midnight: in the Americas midnight UTC
/// is the evening of the day before, which would sort and group the fact under the wrong day.
fn normalize_occurred(raw: &str) -> Result<(String, bool), MemoryError> {
    if let Ok(day) = NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d") {
        return Ok((format!("{day}T12:00:00+00:00"), true));
    }
    Ok((normalize_instant("occurred_at", raw)?, false))
}

fn object_or_empty(what: &str, v: Value) -> Result<Value, MemoryError> {
    match v {
        Value::Null => Ok(Value::Object(Map::new())),
        Value::Object(_) => Ok(v),
        _ => Err(invalid(format!("{what} must be a JSON object"))),
    }
}

fn check_len(what: &str, s: &str, max: usize) -> Result<(), MemoryError> {
    if s.chars().count() > max {
        Err(invalid(format!("{what} exceeds {max} characters")))
    } else {
        Ok(())
    }
}

/// The most characters of content an entity of this kind may hold.
fn content_limit(kind: &str) -> usize {
    if kind == "source" { MAX_SOURCE_CONTENT_LEN } else { MAX_CONTENT_LEN }
}

fn check_title(title: &str) -> Result<String, MemoryError> {
    let t = title.trim();
    if t.is_empty() {
        return Err(invalid("title must not be empty"));
    }
    check_len("title", t, MAX_TITLE_LEN)?;
    Ok(t.to_string())
}

fn check_status(status: &str) -> Result<(), MemoryError> {
    if STATUSES.contains(&status) {
        Ok(())
    } else {
        Err(invalid(format!("invalid status '{status}'; valid: {}", STATUSES.join(", "))))
    }
}

fn check_author(author: &str) -> Result<(), MemoryError> {
    if AUTHORS.contains(&author) {
        Ok(())
    } else {
        Err(invalid(format!("invalid author '{author}'; valid: {}", AUTHORS.join(", "))))
    }
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct EntityRow {
    rid:             String,
    #[serde(default)]
    project_id:      Option<String>,
    kind:            String,
    #[serde(default)]
    subtype:         Option<String>,
    title:           String,
    #[serde(default)]
    summary:         String,
    #[serde(default)]
    content:         Option<String>,
    status:          String,
    confirmation:    String,
    #[serde(default)]
    occurred_at:     Option<SurrealDatetime>,
    #[serde(default)]
    occurred_day_only: Option<bool>,
    #[serde(default)]
    origin:          Value,
    #[serde(default)]
    fields:          Value,
    created_by:      String,
    #[serde(default)]
    created_by_name: Option<String>,
    #[serde(default)]
    agent_context:   Option<String>,
    created_at:      SurrealDatetime,
    updated_at:      SurrealDatetime,
}

impl From<EntityRow> for Entity {
    fn from(r: EntityRow) -> Self {
        Self {
            id: format!("{ENTITY_PREFIX}{}", r.rid),
            project_id: r.project_id,
            kind: r.kind,
            subtype: r.subtype,
            title: r.title,
            summary: r.summary,
            content: r.content,
            status: r.status,
            confirmation: r.confirmation,
            occurred_at: r.occurred_at.map(|d| d.0.to_rfc3339()),
            occurred_day_only: r.occurred_day_only.unwrap_or(false),
            origin: if r.origin.is_null() { json!({}) } else { r.origin },
            fields: if r.fields.is_null() { json!({}) } else { r.fields },
            created_by: r.created_by,
            created_by_name: r.created_by_name,
            agent_context: r.agent_context,
            created_at: r.created_at.0.to_rfc3339(),
            updated_at: r.updated_at.0.to_rfc3339(),
        }
    }
}

/// Relations without repeats (a relation between two refs of the same set is found from both ends).
fn unique_relations(rows: impl Iterator<Item = RelationRow>) -> Vec<Relation> {
    let mut seen = HashSet::new();
    rows.filter(|r| seen.insert(r.rid.clone())).map(Relation::from).collect()
}

#[derive(Debug, Deserialize)]
struct RelationRow {
    rid:              String,
    from_ref:         String,
    to_ref:           String,
    relation:         String,
    asserted_by:      String,
    #[serde(default)]
    asserted_by_name: Option<String>,
    confirmation:     String,
    #[serde(default)]
    note:             Option<String>,
    created_at:       SurrealDatetime,
}

impl From<RelationRow> for Relation {
    fn from(r: RelationRow) -> Self {
        Self {
            id: r.rid,
            from_ref: r.from_ref,
            to_ref: r.to_ref,
            relation: r.relation,
            asserted_by: r.asserted_by,
            asserted_by_name: r.asserted_by_name,
            confirmation: r.confirmation,
            note: r.note,
            created_at: r.created_at.0.to_rfc3339(),
        }
    }
}

const SELECT_ENTITY: &str = "SELECT *, meta::id(id) AS rid OMIT embedding FROM entity";
const SELECT_RELATION: &str = "SELECT *, meta::id(id) AS rid FROM entity_relation";

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct EntityStore {
    db:         SurrealDb,
    catalog:    CatalogStore,
    /// Held while a conversation is looked up and created, so two requests about the same one
    /// (the session-start hook and the first thing Claude saves) never create it twice.
    session_lock: tokio::sync::Mutex<()>,
    /// Dimension of the active vector index, `None` while semantic search is off.
    vector_dim: std::sync::Arc<tokio::sync::RwLock<Option<usize>>>,
    /// How big a diagram may be; the server sets it from its environment.
    diagram_limits: DiagramLimits,
}

impl EntityStore {
    pub fn new(db: SurrealDb) -> Self {
        Self {
            catalog: CatalogStore::new(db.clone()),
            db,
            session_lock: tokio::sync::Mutex::new(()),
            vector_dim: std::sync::Arc::default(),
            diagram_limits: DiagramLimits::default(),
        }
    }

    /// Sets how big a diagram may be (bytes, nodes, edges).
    #[must_use]
    pub fn with_diagram_limits(mut self, limits: DiagramLimits) -> Self {
        self.diagram_limits = limits;
        self
    }

    /// Reads a diagram's spec, refuses it if it breaks a rule, and returns the compact text to store. The few
    /// numbers a list needs (the lists never carry the content) are written into `fields`.
    fn prepare_diagram(&self, content: Option<&str>, fields: &mut Value) -> Result<String, MemoryError> {
        let Some(text) = content else {
            return Err(invalid("a diagram needs its spec in content (the JSON of the diagram)"));
        };
        let spec = diagram::validate(text, &self.diagram_limits).map_err(|e| invalid(e.to_string()))?;
        let stored = spec.canonical().map_err(|e| invalid(e.to_string()))?;
        if let Value::Object(map) = fields {
            map.insert("diagram_type".into(), json!(spec.diagram_type));
            map.insert("nodes".into(), json!(spec.nodes.len()));
            map.insert("edges".into(), json!(spec.edges.len()));
            map.insert("lanes".into(), json!(spec.lanes.len()));
        }
        Ok(stored)
    }

    /// Makes sure the vector index exists for `dim`, reusing the one of a previous run.
    pub async fn prepare_vector_index(&self, dim: usize) -> Result<(), MemoryError> {
        let mut index_dim = self.vector_dim.write().await;
        if *index_dim == Some(dim) {
            return Ok(());
        }
        if entity_vector_index_dim(&self.db).await? != Some(dim) {
            rebuild_entity_vector_index(&self.db, dim).await?;
        }
        *index_dim = Some(dim);
        Ok(())
    }

    /// Drops every stored vector (they are not comparable across models) and rebuilds the
    /// index for `dim`. Returns how many entities lost their vector.
    pub async fn reset_vector_index(&self, dim: usize) -> Result<usize, MemoryError> {
        #[derive(Deserialize)]
        struct Count {
            n: usize,
        }
        let mut index_dim = self.vector_dim.write().await;
        // Inactive first: if anything below fails, nothing may keep assuming the old dimension.
        *index_dim = None;
        let mut res = self.db
            .query(
                "SELECT count() AS n FROM entity WHERE embedding != NONE GROUP ALL;
                 UPDATE entity SET embedding = NONE WHERE embedding != NONE RETURN NONE;",
            )
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("reset vector index failed", e))?;
        let counts: Vec<Count> = res.take(0).map_err(|e| storage("reset vector index count", e))?;
        rebuild_entity_vector_index(&self.db, dim).await?;
        *index_dim = Some(dim);
        Ok(counts.first().map_or(0, |c| c.n))
    }

    pub fn catalog(&self) -> &CatalogStore {
        &self.catalog
    }

    // ── Entities ─────────────────────────────────────────────────────────────

    /// Creates an entity, or returns the entities that already carry the same title for the
    /// same kind and project (unless `allow_duplicate`).
    pub async fn create(&self, mut new: NewEntity, allow_duplicate: bool) -> Result<CreateOutcome, MemoryError> {
        let title = check_title(&new.title)?;
        check_len("summary", &new.summary, MAX_SUMMARY_LEN)?;
        if new.kind != diagram::KIND {
            if let Some(c) = &new.content {
                check_len("content", c, content_limit(&new.kind))?;
            }
        }
        let status = new.status.clone().unwrap_or_else(|| "active".to_string());
        check_status(&status)?;
        check_author(&new.created_by)?;
        let origin = object_or_empty("origin", new.origin.clone())?;
        let mut fields = object_or_empty("fields", new.fields.clone())?;
        let occurred = new.occurred_at.as_deref().map(normalize_occurred).transpose()?;
        self.catalog.check_entity_kind(&new.kind, new.subtype.as_deref()).await?;
        if new.kind == diagram::KIND {
            new.content = Some(self.prepare_diagram(new.content.as_deref(), &mut fields)?);
        }

        let key = title_key(&title);
        if !allow_duplicate {
            let similar = self.same_title(&new.user_id, new.project_id.as_deref(), &new.kind, &key).await?;
            if !similar.is_empty() {
                return Ok(CreateOutcome::Similar(similar));
            }
        }

        let id = Uuid::new_v4().to_string();
        let mut sets = vec![
            "user_id = $uid", "kind = $kind", "title = $title", "title_key = $tkey", "summary = $summary",
            "status = $status", "confirmation = $conf", "origin = $origin", "fields = $fields",
            "created_by = $by", "created_at = time::now()", "updated_at = time::now()",
        ];
        if new.project_id.is_some()      { sets.push("project_id = $pid"); }
        if new.subtype.is_some()         { sets.push("subtype = $subtype"); }
        if new.content.is_some()         { sets.push("content = $content"); }
        if occurred.is_some()            { sets.push("occurred_at = <datetime> $occurred, occurred_day_only = $day_only"); }
        if new.created_by_name.is_some() { sets.push("created_by_name = $by_name"); }
        if new.agent_context.is_some()   { sets.push("agent_context = $ctx"); }

        let mut q = self.db
            .query(format!(
                "CREATE type::thing('entity', $id) SET {} RETURN NONE;
                 {SELECT_ENTITY} WHERE id = type::thing('entity', $id)",
                sets.join(", ")
            ))
            .bind(("id", id))
            .bind(("uid", new.user_id))
            .bind(("kind", new.kind))
            .bind(("title", title))
            .bind(("tkey", key))
            .bind(("summary", new.summary))
            .bind(("status", status))
            .bind(("conf", new.confirmation.as_str()))
            .bind(("origin", origin))
            .bind(("fields", fields))
            .bind(("by", new.created_by));
        if let Some(v) = new.project_id      { q = q.bind(("pid", v)); }
        if let Some(v) = new.subtype         { q = q.bind(("subtype", v)); }
        if let Some(v) = new.content         { q = q.bind(("content", v)); }
        if let Some((v, day_only)) = occurred { q = q.bind(("occurred", v)).bind(("day_only", day_only)); }
        if let Some(v) = new.created_by_name { q = q.bind(("by_name", v)); }
        if let Some(v) = new.agent_context   { q = q.bind(("ctx", v)); }

        let mut res = q.await.and_then(surrealdb::Response::check).map_err(|e| storage("create entity failed", e))?;
        let rows: Vec<EntityRow> = res.take(1).map_err(|e| storage("create entity deserialize", e))?;
        rows.into_iter().next().map(|r| CreateOutcome::Created(r.into()))
            .ok_or_else(|| MemoryError::Storage("create entity returned no row".into()))
    }

    // ── Conversations ────────────────────────────────────────────────────────

    /// The entity that stands for the Claude Code conversation `session_id`, if there is one.
    pub async fn find_conversation(&self, user_id: &str, session_id: &str) -> Result<Option<Entity>, MemoryError> {
        Ok(self.find_conversations(user_id, &[session_id.to_string()]).await?.into_iter().next())
    }

    /// The entities of several conversations at once (ids that are not session ids are ignored).
    pub async fn find_conversations(&self, user_id: &str, session_ids: &[String]) -> Result<Vec<Entity>, MemoryError> {
        let ids: Vec<String> = session_ids
            .iter()
            .filter(|s| is_session_id(s))
            .take(MAX_CONVERSATION_LOOKUP)
            .cloned()
            .collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut res = self.db
            .query(format!(
                "{SELECT_ENTITY} WHERE user_id = $uid AND kind = 'source' AND subtype = $subtype AND fields.session_id IN $ids"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("subtype", CONVERSATION_SUBTYPE))
            .bind(("ids", ids))
            .await
            .map_err(|e| storage("conversation lookup failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("conversation lookup deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// The entity of a conversation, created the first time it is asked for. Returns whether it
    /// was created. An archived one is returned as it is: archiving it was a decision to keep.
    pub async fn ensure_conversation(&self, new: NewConversation) -> Result<(Entity, bool), MemoryError> {
        if !is_session_id(&new.session_id) {
            return Err(invalid("a conversation id is the UUID Claude Code gives each conversation"));
        }
        let _held = self.session_lock.lock().await;
        if let Some(found) = self.find_conversation(&new.user_id, &new.session_id).await? {
            return Ok((found, false));
        }
        // `synced_title` is the last title Elodyne itself wrote: only while the title still is
        // that one may Elodyne replace it (a title a person or Claude chose is left alone).
        let mut fields = json!({ "session_id": new.session_id, "synced_title": new.title });
        if let Some(how) = &new.started_how {
            fields["started_how"] = Value::String(how.clone());
        }
        let outcome = self.create(
            NewEntity {
                user_id:         new.user_id,
                project_id:      Some(new.project_id),
                kind:            "source".to_string(),
                subtype:         Some(CONVERSATION_SUBTYPE.to_string()),
                title:           new.title,
                summary:         String::new(),
                content:         None,
                status:          None,
                confirmation:    Confirmation::Confirmed,
                occurred_at:     Some(new.occurred_at),
                origin:          json!({ "kind": "conversation", "session": new.session_id }),
                fields,
                created_by:      "auto".to_string(),
                created_by_name: None,
                agent_context:   None,
            },
            true,
        ).await?;
        match outcome {
            CreateOutcome::Created(entity) => Ok((entity, true)),
            CreateOutcome::Similar(_) => Err(MemoryError::Storage("a duplicate was refused although duplicates are allowed".into())),
        }
    }

    /// Non-archived entities with the same normalized title, kind and project.
    async fn same_title(&self, user_id: &str, project_id: Option<&str>, kind: &str, key: &str) -> Result<Vec<Entity>, MemoryError> {
        let project_clause = if project_id.is_some() { "project_id = $pid" } else { "project_id = NONE" };
        let mut q = self.db
            .query(format!(
                "{SELECT_ENTITY} WHERE user_id = $uid AND kind = $kind AND title_key = $tkey
                   AND status != 'archived' AND {project_clause} LIMIT 5"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("kind", kind.to_string()))
            .bind(("tkey", key.to_string()));
        if let Some(p) = project_id {
            q = q.bind(("pid", p.to_string()));
        }
        let mut res = q.await.map_err(|e| storage("similar entity lookup failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("similar entity deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// The source of a project whose text has this hash (`fields.hash`), unless it was archived: the same
    /// file dropped twice is one source.
    pub async fn find_source_by_hash(&self, user_id: &str, project_id: &str, hash: &str) -> Result<Option<Entity>, MemoryError> {
        let mut res = self.db
            .query(format!(
                "{SELECT_ENTITY} WHERE user_id = $uid AND project_id = $pid AND kind = 'source'
                   AND status != 'archived' AND fields.hash = $hash LIMIT 1"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("hash", hash.to_string()))
            .await
            .map_err(|e| storage("source lookup by hash failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("source lookup deserialize", e))?;
        Ok(rows.into_iter().next().map(Entity::from))
    }

    /// A project's sources, the last added first, **without their text** (a source may hold megabytes
    /// and a list never shows it).
    pub async fn list_sources(&self, user_id: &str, project_id: &str, limit: usize) -> Result<Vec<Entity>, MemoryError> {
        let limit = limit.clamp(1, MAX_LIST_LIMIT);
        let mut res = self.db
            .query(format!(
                "SELECT *, meta::id(id) AS rid OMIT embedding, content FROM entity
                 WHERE user_id = $uid AND project_id = $pid AND kind = 'source' AND status != 'archived'
                 ORDER BY created_at DESC LIMIT {limit}"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("source list failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("source list deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    pub async fn get(&self, user_id: &str, id: &str) -> Result<Option<Entity>, MemoryError> {
        let Ref::Entity(uuid) = Ref::parse(id)? else {
            return Err(invalid("that reference is not an entity"));
        };
        let mut res = self.db
            .query(format!("{SELECT_ENTITY} WHERE id = type::thing('entity', $id) AND user_id = $uid"))
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("get entity failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("get entity deserialize", e))?;
        Ok(rows.into_iter().next().map(Entity::from))
    }

    /// Applies a patch. `None` when the entity doesn't exist.
    pub async fn update(&self, user_id: &str, id: &str, patch: EntityPatch) -> Result<Option<Entity>, MemoryError> {
        let Some(current) = self.get(user_id, id).await? else { return Ok(None) };
        let Ref::Entity(uuid) = Ref::parse(id)? else { return Ok(None) };

        let title = match &patch.title {
            Some(t) => check_title(t)?,
            None => current.title.clone(),
        };
        let summary = patch.summary.clone().unwrap_or_else(|| current.summary.clone());
        check_len("summary", &summary, MAX_SUMMARY_LEN)?;
        let mut content = match patch.content.clone() {
            Some(c) => c,
            None => current.content.clone(),
        };
        if current.kind != diagram::KIND {
            if let Some(c) = &content {
                check_len("content", c, content_limit(&current.kind))?;
            }
        }
        let status = patch.status.clone().unwrap_or_else(|| current.status.clone());
        check_status(&status)?;
        let confirmation = patch.confirmation.map_or_else(|| current.confirmation.clone(), |c| c.as_str().to_string());
        let subtype = match patch.subtype.clone() {
            Some(s) => s,
            None => current.subtype.clone(),
        };
        if patch.subtype.is_some() {
            self.catalog.check_entity_kind(&current.kind, subtype.as_deref()).await?;
        }
        let occurred = match patch.occurred_at.clone() {
            Some(Some(d)) => Some(normalize_occurred(&d)?),
            Some(None) => None,
            None => current.occurred_at.clone().map(|d| (d, current.occurred_day_only)),
        };
        let origin = match patch.origin.clone() {
            Some(o) => object_or_empty("origin", o)?,
            None => current.origin.clone(),
        };
        let mut fields = match patch.fields.clone() {
            Some(p) => {
                let Value::Object(changes) = object_or_empty("fields", p)? else { unreachable!() };
                let mut merged = match current.fields.clone() {
                    Value::Object(m) => m,
                    _ => Map::new(),
                };
                for (k, v) in changes {
                    if v.is_null() { merged.remove(&k); } else { merged.insert(k, v); }
                }
                Value::Object(merged)
            }
            None => current.fields.clone(),
        };
        // The counts in `fields` are the server's: they are worked out again from the spec whenever either changes.
        if current.kind == diagram::KIND && (patch.content.is_some() || patch.fields.is_some()) {
            content = Some(self.prepare_diagram(content.as_deref(), &mut fields)?);
        }

        let mut sets = vec![
            "title = $title", "title_key = $tkey", "summary = $summary", "status = $status",
            "confirmation = $conf", "origin = $origin", "fields = $fields", "updated_at = time::now()",
        ];
        sets.push(if subtype.is_some() { "subtype = $subtype" } else { "subtype = NONE" });
        sets.push(if content.is_some() { "content = $content" } else { "content = NONE" });
        sets.push(if occurred.is_some() {
            "occurred_at = <datetime> $occurred, occurred_day_only = $day_only"
        } else {
            "occurred_at = NONE, occurred_day_only = NONE"
        });

        let mut q = self.db
            .query(format!(
                "UPDATE type::thing('entity', $id) SET {} WHERE user_id = $uid RETURN NONE;
                 {SELECT_ENTITY} WHERE id = type::thing('entity', $id) AND user_id = $uid",
                sets.join(", ")
            ))
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .bind(("tkey", title_key(&title)))
            .bind(("title", title))
            .bind(("summary", summary))
            .bind(("status", status))
            .bind(("conf", confirmation))
            .bind(("origin", origin))
            .bind(("fields", fields));
        if let Some(v) = subtype     { q = q.bind(("subtype", v)); }
        if let Some(v) = content     { q = q.bind(("content", v)); }
        if let Some((v, day_only)) = occurred { q = q.bind(("occurred", v)).bind(("day_only", day_only)); }
        let mut res = q.await.and_then(surrealdb::Response::check).map_err(|e| storage("update entity failed", e))?;
        let rows: Vec<EntityRow> = res.take(1).map_err(|e| storage("update entity deserialize", e))?;
        Ok(rows.into_iter().next().map(Entity::from))
    }

    /// Deletes an entity and everything that hangs from it: the relations that touch it and, for a
    /// person, its identities (emails and aliases). All or nothing: a failure part-way leaves it whole.
    /// `false` when it doesn't exist.
    pub async fn delete(&self, user_id: &str, id: &str) -> Result<bool, MemoryError> {
        if self.get(user_id, id).await?.is_none() {
            return Ok(false);
        }
        let reference = Ref::parse(id)?.render();
        let Ref::Entity(uuid) = Ref::parse(id)? else { return Ok(false) };
        self.db
            .query(
                "BEGIN TRANSACTION;
                 DELETE type::thing('entity', $id) WHERE user_id = $uid;
                 DELETE entity_relation WHERE user_id = $uid AND (from_ref = $ref OR to_ref = $ref);
                 DELETE person_identity WHERE user_id = $uid AND person = $ref;
                 COMMIT TRANSACTION;",
            )
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .bind(("ref", reference))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("delete entity failed", e))?;
        Ok(true)
    }

    /// Entities matching the filter: best text match first, otherwise most recently updated.
    pub async fn list(&self, filter: EntityFilter) -> Result<Vec<Entity>, MemoryError> {
        let mut clauses = vec!["user_id = $uid".to_string()];
        match (&filter.project_id, filter.with_global) {
            (Some(_), true)  => clauses.push("(project_id = $pid OR project_id = NONE)".into()),
            (Some(_), false) => clauses.push("project_id = $pid".into()),
            (None, _)        => {}
        }
        if filter.kind.is_some()         { clauses.push("kind = $kind".into()); }
        if filter.subtype.is_some()      { clauses.push("subtype = $subtype".into()); }
        if filter.confirmation.is_some() { clauses.push("confirmation = $conf".into()); }
        clauses.push(if filter.status.is_some() { "status = $status".into() } else { "status != 'archived'".into() });
        let since = filter.since.as_deref().map(|s| normalize_instant("since", s)).transpose()?;
        if since.is_some() { clauses.push("updated_at >= <datetime> $since".into()); }
        let text = filter.text.as_deref().map(str::trim).filter(|t| !t.is_empty());
        if text.is_some() {
            clauses.push("(title @1@ $q OR summary @2@ $q OR content @3@ $q)".into());
        }
        let limit = filter.limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT);
        let (select, order) = if text.is_some() {
            ("SELECT *, meta::id(id) AS rid, search::score(1) + search::score(2) + search::score(3) AS _score OMIT embedding FROM entity", "_score DESC")
        } else {
            (SELECT_ENTITY, "updated_at DESC")
        };
        let sql = format!("{select} WHERE {} ORDER BY {order} LIMIT {limit}", clauses.join(" AND "));

        let mut q = self.db.query(sql).bind(("uid", filter.user_id.clone()));
        if let Some(v) = filter.project_id   { q = q.bind(("pid", v)); }
        if let Some(v) = filter.kind         { q = q.bind(("kind", v)); }
        if let Some(v) = filter.subtype      { q = q.bind(("subtype", v)); }
        if let Some(v) = filter.confirmation { q = q.bind(("conf", v.as_str())); }
        if let Some(v) = filter.status       { q = q.bind(("status", v)); }
        if let Some(v) = since               { q = q.bind(("since", v)); }
        if let Some(v) = text                { q = q.bind(("q", v.to_string())); }
        let mut res = q.await.map_err(|e| storage("list entities failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("list entities deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// A project's dated entities, newest fact first (by when it happened, not when it was
    /// saved), older than `before` when given.
    pub async fn timeline(&self, filter: TimelineFilter) -> Result<Vec<Entity>, MemoryError> {
        let mut clauses = vec![
            "user_id = $uid".to_string(), "project_id = $pid".to_string(),
            "occurred_at != NONE".to_string(), "status != 'archived'".to_string(),
            "kind NOT IN $exclude".to_string(),
        ];
        let before = filter.before.as_deref().map(|s| normalize_instant("before", s)).transpose()?;
        let from = filter.from.as_deref().map(|s| normalize_instant("from", s)).transpose()?;
        if before.is_some()             { clauses.push("occurred_at < <datetime> $before".into()); }
        if from.is_some()               { clauses.push("occurred_at >= <datetime> $from".into()); }
        if filter.kinds.is_some()       { clauses.push("kind IN $kinds".into()); }
        if filter.ids.is_some()         { clauses.push("id IN $things".into()); }
        let text = filter.text.as_deref().map(str::trim).filter(|t| !t.is_empty());
        if text.is_some() {
            clauses.push("(title @1@ $q OR summary @2@ $q OR content @3@ $q)".into());
        }
        let since = match &filter.attention {
            Some(Attention::New(raw)) => Some(normalize_instant("since", raw)?),
            _ => None,
        };
        match &filter.attention {
            Some(Attention::New(_)) => clauses.push("created_at > <datetime> $since".into()),
            Some(Attention::Review) => clauses.push(REVIEW_CLAUSE.into()),
            Some(Attention::Open) => clauses.push(OPEN_CLAUSE.into()),
            None => {}
        }
        let limit = filter.limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_TIMELINE_LIMIT);
        let sql = format!("{SELECT_ENTITY} WHERE {} ORDER BY occurred_at DESC LIMIT {limit}", clauses.join(" AND "));
        let mut q = self.db.query(sql)
            .bind(("uid", filter.user_id))
            .bind(("pid", filter.project_id))
            .bind(("exclude", filter.exclude_kinds));
        if let Some(v) = before       { q = q.bind(("before", v)); }
        if let Some(v) = from         { q = q.bind(("from", v)); }
        if let Some(v) = filter.kinds { q = q.bind(("kinds", v)); }
        if let Some(v) = filter.ids   { q = q.bind(("things", entity_things(&v))); }
        if let Some(v) = text         { q = q.bind(("q", v.to_string())); }
        if let Some(v) = since        { q = q.bind(("since", v)); }
        if filter.attention == Some(Attention::Open) {
            q = q.bind(("open_kinds", crate::catalog::kinds_open())).bind(("open_states", OPEN_STATES.map(String::from).to_vec()));
        }
        let mut res = q.await.map_err(|e| storage("timeline failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("timeline deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// How many of a project's dated entities wait for someone: the same ones `timeline` lists
    /// with each `Attention` filter. `new` is counted only when `since` is given.
    pub async fn attention_counts(
        &self, user_id: &str, project_id: &str, exclude_kinds: &[String], since: Option<&str>,
    ) -> Result<AttentionCounts, MemoryError> {
        let since = since.map(|s| normalize_instant("since", s)).transpose()?;
        let base = "user_id = $uid AND project_id = $pid AND occurred_at != NONE AND status != 'archived' AND kind NOT IN $exclude";
        // One read of the project's entities for all the figures: `count(condition)` counts where it holds.
        let new_figure = if since.is_some() { ", count(created_at > <datetime> $since) AS new" } else { "" };
        let sql = format!(
            "SELECT count({REVIEW_CLAUSE}) AS review, count({OPEN_CLAUSE}) AS open{new_figure} FROM entity WHERE {base} GROUP ALL"
        );
        let mut q = self.db.query(sql)
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("exclude", exclude_kinds.to_vec()))
            .bind(("open_kinds", crate::catalog::kinds_open()))
            .bind(("open_states", OPEN_STATES.map(String::from).to_vec()));
        if let Some(v) = &since { q = q.bind(("since", v.clone())); }
        let mut res = q.await.map_err(|e| storage("attention counts failed", e))?;
        let rows: Vec<CountsRow> = res.take(0).map_err(|e| storage("attention counts deserialize", e))?;
        // No row: nothing matched the project at all.
        let row = rows.first();
        Ok(AttentionCounts {
            review: row.map_or(0, |r| r.review),
            open: row.map_or(0, |r| r.open),
            new: since.is_some().then(|| row.and_then(|r| r.new).unwrap_or(0)),
        })
    }

    /// The kind and the date of each dated entity of a project at or after `from`, with no page
    /// limit (up to `MAX_KIND_TIMES`): only those two are read, for activity charts. The caller
    /// can tell the answer was cut when it has exactly `MAX_KIND_TIMES` rows.
    pub async fn kind_times_since(
        &self, user_id: &str, project_id: &str, exclude_kinds: &[String], from: &str,
    ) -> Result<Vec<(String, String)>, MemoryError> {
        #[derive(Deserialize)]
        struct Row { kind: String, occurred_at: SurrealDatetime }
        let from = normalize_instant("from", from)?;
        let mut res = self.db
            .query(format!(
                "SELECT kind, occurred_at FROM entity WHERE user_id = $uid AND project_id = $pid
                   AND occurred_at != NONE AND occurred_at >= <datetime> $from
                   AND status != 'archived' AND kind NOT IN $exclude LIMIT {MAX_KIND_TIMES}"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("from", from))
            .bind(("exclude", exclude_kinds.to_vec()))
            .await
            .map_err(|e| storage("kind times failed", e))?;
        let rows: Vec<Row> = res.take(0).map_err(|e| storage("kind times deserialize", e))?;
        Ok(rows.into_iter().map(|r| (r.kind, r.occurred_at.0.to_rfc3339())).collect())
    }

    /// A project's entities whose date is unknown, newest saved first.
    pub async fn undated(&self, user_id: &str, project_id: &str, exclude_kinds: &[String], limit: usize) -> Result<Vec<Entity>, MemoryError> {
        let limit = limit.clamp(1, MAX_TIMELINE_LIMIT);
        let mut res = self.db
            .query(format!(
                "{SELECT_ENTITY} WHERE user_id = $uid AND project_id = $pid AND occurred_at = NONE
                   AND status != 'archived' AND kind NOT IN $exclude ORDER BY created_at DESC LIMIT {limit}"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("exclude", exclude_kinds.to_vec()))
            .await
            .map_err(|e| storage("undated entities failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("undated entities deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// Every current relation that starts or ends at one of `refs` (rendered references:
    /// `entity:<id>` or `commit:<sha>`).
    pub async fn relations_touching(&self, user_id: &str, references: &[String]) -> Result<Vec<Relation>, MemoryError> {
        if references.is_empty() {
            return Ok(Vec::new());
        }
        // Two queries instead of `from_ref IN .. OR to_ref IN ..`: an OR defeats the indexes.
        let mut res = self.db
            .query(format!(
                "{SELECT_RELATION} WHERE user_id = $uid AND from_ref IN $refs AND ended_at = NONE;
                 {SELECT_RELATION} WHERE user_id = $uid AND to_ref IN $refs AND ended_at = NONE;"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("refs", references.to_vec()))
            .await
            .map_err(|e| storage("relations lookup failed", e))?;
        let outgoing: Vec<RelationRow> = res.take(0).map_err(|e| storage("relations deserialize", e))?;
        let incoming: Vec<RelationRow> = res.take(1).map_err(|e| storage("relations deserialize", e))?;
        Ok(unique_relations(outgoing.into_iter().chain(incoming)))
    }

    /// Every current relation with a commit at one end. Commit references keep the sha prefix
    /// they were given, so matching them to commits is done by the caller.
    pub async fn commit_relations(&self, user_id: &str) -> Result<Vec<Relation>, MemoryError> {
        // References starting with "commit:" are the range ["commit:", "commit;"): ';' follows ':'.
        let mut res = self.db
            .query(format!(
                "{SELECT_RELATION} WHERE user_id = $uid AND from_ref >= $lo AND from_ref < $hi AND ended_at = NONE;
                 {SELECT_RELATION} WHERE user_id = $uid AND to_ref >= $lo AND to_ref < $hi AND ended_at = NONE;"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("lo", COMMIT_PREFIX))
            .bind(("hi", "commit;"))
            .await
            .map_err(|e| storage("commit relations failed", e))?;
        let outgoing: Vec<RelationRow> = res.take(0).map_err(|e| storage("commit relations deserialize", e))?;
        let incoming: Vec<RelationRow> = res.take(1).map_err(|e| storage("commit relations deserialize", e))?;
        Ok(unique_relations(outgoing.into_iter().chain(incoming)))
    }

    /// A lean read for searches and pickers: a project's entities and the ones that belong to no
    /// project (people...), newest change first, **without their full text** (which can be a whole
    /// meeting's minutes). At most `MAX_BROWSE`.
    pub async fn browse(&self, user_id: &str, project_id: &str, kind: Option<&str>, limit: usize) -> Result<Vec<Entity>, MemoryError> {
        let limit = limit.clamp(1, MAX_BROWSE);
        let kind_clause = if kind.is_some() { " AND kind = $kind" } else { "" };
        let mut q = self.db
            .query(format!(
                "SELECT *, meta::id(id) AS rid OMIT embedding, content FROM entity
                   WHERE user_id = $uid AND (project_id = $pid OR project_id = NONE) AND status != 'archived'{kind_clause}
                   ORDER BY updated_at DESC LIMIT {limit}"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()));
        if let Some(k) = kind {
            q = q.bind(("kind", k.to_string()));
        }
        let mut res = q.await.map_err(|e| storage("browse entities failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("browse entities deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// Every non-archived entity of a kind, with no page limit (for small kinds such as
    /// people, whose list is assembled in full).
    pub async fn list_kind(&self, user_id: &str, kind: &str) -> Result<Vec<Entity>, MemoryError> {
        let mut res = self.db
            .query(format!("{SELECT_ENTITY} WHERE user_id = $uid AND kind = $kind AND status != 'archived'"))
            .bind(("uid", user_id.to_string()))
            .bind(("kind", kind.to_string()))
            .await
            .map_err(|e| storage("list entities of a kind failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("list entities of a kind deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    // ── Relations ────────────────────────────────────────────────────────────

    /// Connects two things. Returns the relation and whether it was created now (`false` when
    /// the same connection already existed; a confirmed assertion upgrades a suggested one).
    pub async fn add_relation(&self, new: NewRelation) -> Result<(Relation, bool), MemoryError> {
        check_author(&new.asserted_by)?;
        if let Some(n) = &new.note {
            check_len("note", n, MAX_NOTE_LEN)?;
        }
        let from = Ref::parse(&new.from)?;
        let to = Ref::parse(&new.to)?;
        if from == to {
            return Err(invalid("a thing cannot be related to itself"));
        }
        let rel_type = self.catalog.relation_type(&new.relation).await?.ok_or_else(|| {
            invalid(format!("unknown relation '{}'; see catalog_list for the valid ones", new.relation))
        })?;

        let (from_kind, from_project) = self.kind_of(&new.user_id, &from).await?;
        let (to_kind, to_project) = self.kind_of(&new.user_id, &to).await?;
        if !rel_type.allows(&from_kind, &to_kind) {
            return Err(invalid(format!(
                "'{}' cannot connect a {from_kind} to a {to_kind}; it allows: {}",
                rel_type.name, rel_type.pairs.join(", ")
            )));
        }
        if rel_type.name == "part_of" {
            if let (Ref::Entity(f), Ref::Entity(t)) = (&from, &to) {
                if self.is_ancestor_by_part_of(&new.user_id, f, t).await? {
                    return Err(invalid("that would make a thing part of itself through a cycle of 'part_of'"));
                }
            }
        }

        let (from_ref, to_ref) = (from.render(), to.render());
        if let Some(existing) = self.find_relation(&new.user_id, &from_ref, &to_ref, &new.relation).await? {
            if new.confirmation == Confirmation::Confirmed && existing.confirmation == Confirmation::Suggested.as_str() {
                self.set_relation_confirmation(&new.user_id, &existing.id, Confirmation::Confirmed).await?;
                let upgraded = self.find_relation(&new.user_id, &from_ref, &to_ref, &new.relation).await?.unwrap_or(existing);
                return Ok((upgraded, false));
            }
            return Ok((existing, false));
        }

        let id = Uuid::new_v4().to_string();
        let project = from_project.or(to_project);
        let mut sets = vec![
            "user_id = $uid", "from_ref = $from", "to_ref = $to", "relation = $rel", "asserted_by = $by",
            "confirmation = $conf", "created_at = time::now()",
        ];
        if project.is_some()               { sets.push("project_id = $pid"); }
        if new.asserted_by_name.is_some()  { sets.push("asserted_by_name = $by_name"); }
        if new.note.is_some()              { sets.push("note = $note"); }
        let mut q = self.db
            .query(format!(
                "CREATE type::thing('entity_relation', $id) SET {} RETURN NONE;
                 {SELECT_RELATION} WHERE id = type::thing('entity_relation', $id)",
                sets.join(", ")
            ))
            .bind(("id", id))
            .bind(("uid", new.user_id))
            .bind(("from", from_ref))
            .bind(("to", to_ref))
            .bind(("rel", new.relation))
            .bind(("by", new.asserted_by))
            .bind(("conf", new.confirmation.as_str()));
        if let Some(v) = project           { q = q.bind(("pid", v)); }
        if let Some(v) = new.asserted_by_name { q = q.bind(("by_name", v)); }
        if let Some(v) = new.note          { q = q.bind(("note", v)); }
        let mut res = q.await.and_then(surrealdb::Response::check).map_err(|e| storage("add relation failed", e))?;
        let rows: Vec<RelationRow> = res.take(1).map_err(|e| storage("add relation deserialize", e))?;
        let relation = rows.into_iter().next().map(Relation::from)
            .ok_or_else(|| MemoryError::Storage("add relation returned no row".into()))?;
        Ok((relation, true))
    }

    pub async fn remove_relation(&self, user_id: &str, id: &str) -> Result<bool, MemoryError> {
        let Some(uuid) = self.relation_uuid(user_id, id).await? else { return Ok(false) };
        self.db
            .query("DELETE type::thing('entity_relation', $id) WHERE user_id = $uid")
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("remove relation failed", e))?;
        Ok(true)
    }

    pub async fn set_relation_confirmation(&self, user_id: &str, id: &str, confirmation: Confirmation) -> Result<bool, MemoryError> {
        let Some(uuid) = self.relation_uuid(user_id, id).await? else { return Ok(false) };
        self.db
            .query("UPDATE type::thing('entity_relation', $id) SET confirmation = $conf WHERE user_id = $uid RETURN NONE")
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .bind(("conf", confirmation.as_str()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("confirm relation failed", e))?;
        Ok(true)
    }

    /// The id of a relation of this user, when it exists.
    async fn relation_uuid(&self, user_id: &str, id: &str) -> Result<Option<String>, MemoryError> {
        let Ok(uuid) = Uuid::parse_str(id.trim()) else { return Ok(None) };
        let mut res = self.db
            .query("SELECT VALUE meta::id(id) FROM entity_relation WHERE id = type::thing('entity_relation', $id) AND user_id = $uid")
            .bind(("id", uuid.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("relation lookup failed", e))?;
        let found: Vec<String> = res.take(0).map_err(|e| storage("relation lookup deserialize", e))?;
        Ok(found.into_iter().next())
    }

    /// Every relation that starts or ends at `reference`.
    pub async fn relations_of(&self, user_id: &str, reference: &str) -> Result<Vec<Relation>, MemoryError> {
        let reference = Ref::parse(reference)?.render();
        let mut res = self.db
            .query(format!(
                "{SELECT_RELATION} WHERE user_id = $uid AND ended_at = NONE
                   AND (from_ref = $ref OR to_ref = $ref) ORDER BY created_at DESC"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("ref", reference))
            .await
            .map_err(|e| storage("relations lookup failed", e))?;
        let rows: Vec<RelationRow> = res.take(0).map_err(|e| storage("relations deserialize", e))?;
        Ok(rows.into_iter().map(Relation::from).collect())
    }

    /// How many entities point to each of `ids` with `relation` (those with none are absent from
    /// the answer). One query for all of them.
    pub async fn incoming_counts(&self, user_id: &str, relation: &str, ids: &[String]) -> Result<HashMap<String, usize>, MemoryError> {
        #[derive(Deserialize)]
        struct Row {
            to_ref: String,
            n:      usize,
        }
        let refs: Vec<String> = ids.iter()
            .filter_map(|id| Ref::parse(id).ok())
            .map(|r| r.render())
            .collect();
        if refs.is_empty() {
            return Ok(HashMap::new());
        }
        let mut res = self.db
            .query(
                "SELECT to_ref, count() AS n FROM entity_relation
                 WHERE user_id = $uid AND ended_at = NONE AND relation = $relation AND to_ref IN $refs
                 GROUP BY to_ref",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("relation", relation.to_string()))
            .bind(("refs", refs))
            .await
            .map_err(|e| storage("relation count failed", e))?;
        let rows: Vec<Row> = res.take(0).map_err(|e| storage("relation count deserialize", e))?;
        Ok(rows.into_iter().map(|r| (r.to_ref, r.n)).collect())
    }

    /// The connections of an entity, each with the entity at the other end.
    pub async fn connections(&self, user_id: &str, id: &str) -> Result<Vec<Connection>, MemoryError> {
        self.connections_by(user_id, id, None).await
    }

    /// Like `connections`, keeping only the relations with this name: the entities at the other ends are read
    /// for those alone, not for everything the entity is connected to.
    pub async fn connections_by(&self, user_id: &str, id: &str, relation: Option<&str>) -> Result<Vec<Connection>, MemoryError> {
        let reference = Ref::parse(id)?.render();
        let mut relations = self.relations_of(user_id, &reference).await?;
        if let Some(name) = relation {
            relations.retain(|r| r.relation == name);
        }
        let others: Vec<String> = relations.iter()
            .map(|r| if r.from_ref == reference { r.to_ref.clone() } else { r.from_ref.clone() })
            .filter_map(|r| r.strip_prefix(ENTITY_PREFIX).map(str::to_string))
            .collect::<HashSet<_>>().into_iter().collect();
        let entities = self.entities_by_ids(user_id, &others).await?;
        Ok(relations.into_iter().map(|relation| {
            let outgoing = relation.from_ref == reference;
            let other_ref = if outgoing { relation.to_ref.clone() } else { relation.from_ref.clone() };
            let other = entities.iter().find(|e| e.id == other_ref).cloned();
            Connection { relation, direction: if outgoing { Direction::Outgoing } else { Direction::Incoming }, other_ref, other }
        }).collect())
    }

    /// The entities with these ids (bare uuids, without the `entity:` prefix).
    pub async fn entities_by_ids(&self, user_id: &str, ids: &[String]) -> Result<Vec<Entity>, MemoryError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        // Read by record key: a lookup per id, not a scan of every entity of the user.
        let mut res = self.db
            .query("SELECT *, meta::id(id) AS rid OMIT embedding FROM $things WHERE user_id = $uid")
            .bind(("uid", user_id.to_string()))
            .bind(("things", entity_things(ids)))
            .await
            .map_err(|e| storage("entities by id failed", e))?;
        let rows: Vec<EntityRow> = res.take(0).map_err(|e| storage("entities by id deserialize", e))?;
        Ok(rows.into_iter().map(Entity::from).collect())
    }

    /// The kind of what a reference points at, and its project. A commit is a kind of its own.
    async fn kind_of(&self, user_id: &str, reference: &Ref) -> Result<(String, Option<String>), MemoryError> {
        match reference {
            Ref::Commit(_) => Ok((KIND_COMMIT.to_string(), None)),
            Ref::Entity(id) => {
                let e = self.get(user_id, id).await?
                    .ok_or_else(|| MemoryError::NotFound(format!("entity '{ENTITY_PREFIX}{id}' not found")))?;
                Ok((e.kind, e.project_id))
            }
        }
    }

    async fn find_relation(&self, user_id: &str, from_ref: &str, to_ref: &str, relation: &str) -> Result<Option<Relation>, MemoryError> {
        let mut res = self.db
            .query(format!(
                "{SELECT_RELATION} WHERE user_id = $uid AND from_ref = $from AND to_ref = $to
                   AND relation = $rel AND ended_at = NONE LIMIT 1"
            ))
            .bind(("uid", user_id.to_string()))
            .bind(("from", from_ref.to_string()))
            .bind(("to", to_ref.to_string()))
            .bind(("rel", relation.to_string()))
            .await
            .map_err(|e| storage("find relation failed", e))?;
        let rows: Vec<RelationRow> = res.take(0).map_err(|e| storage("find relation deserialize", e))?;
        Ok(rows.into_iter().next().map(Relation::from))
    }

    /// Whether adding `from part_of to` would close a cycle: is `from` reachable by following
    /// `part_of` upwards from `to`?
    async fn is_ancestor_by_part_of(&self, user_id: &str, from: &str, to: &str) -> Result<bool, MemoryError> {
        let target = format!("{ENTITY_PREFIX}{from}");
        let mut frontier = vec![format!("{ENTITY_PREFIX}{to}")];
        let mut seen: HashSet<String> = HashSet::new();
        for _ in 0..MAX_PART_OF_DEPTH {
            if frontier.is_empty() {
                break;
            }
            let mut res = self.db
                .query("SELECT VALUE to_ref FROM entity_relation WHERE user_id = $uid AND relation = 'part_of' AND ended_at = NONE AND from_ref IN $refs")
                .bind(("uid", user_id.to_string()))
                .bind(("refs", frontier.clone()))
                .await
                .map_err(|e| storage("part_of walk failed", e))?;
            let parents: Vec<String> = res.take(0).map_err(|e| storage("part_of walk deserialize", e))?;
            if parents.contains(&target) {
                return Ok(true);
            }
            frontier = parents.into_iter().filter(|p| seen.insert(p.clone())).collect();
        }
        Ok(false)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "u";
    const PID: &str = "p1";

    async fn store() -> (TempDir, EntityStore) {
        let dir = TempDir::new().unwrap();
        let s = EntityStore::new(open_surreal_connection(dir.path()).await.unwrap());
        s.catalog().seed().await.unwrap();
        (dir, s)
    }

    fn new_entity(kind: &str, title: &str) -> NewEntity {
        NewEntity {
            user_id: UID.into(), project_id: Some(PID.into()), kind: kind.into(), subtype: None,
            title: title.into(), summary: String::new(), content: None, status: None,
            confirmation: Confirmation::Confirmed, occurred_at: None, origin: json!({}), fields: json!({}),
            created_by: "agent".into(), created_by_name: Some("Claude".into()), agent_context: None,
        }
    }

    async fn save(s: &EntityStore, kind: &str, title: &str) -> Entity {
        match s.create(new_entity(kind, title), false).await.unwrap() {
            CreateOutcome::Created(e) => e,
            CreateOutcome::Similar(_) => panic!("unexpected duplicate of {title}"),
        }
    }

    fn rel(from: &Entity, relation: &str, to: &str) -> NewRelation {
        NewRelation {
            user_id: UID.into(), from: from.id.clone(), to: to.into(), relation: relation.into(),
            asserted_by: "agent".into(), asserted_by_name: Some("Claude".into()),
            confirmation: Confirmation::Confirmed, note: None,
        }
    }

    async fn save_at(s: &EntityStore, kind: &str, title: &str, at: Option<&str>) -> Entity {
        let mut n = new_entity(kind, title);
        n.occurred_at = at.map(str::to_string);
        match s.create(n, false).await.unwrap() {
            CreateOutcome::Created(e) => e,
            CreateOutcome::Similar(_) => panic!("unexpected duplicate of {title}"),
        }
    }

    fn timeline_filter() -> TimelineFilter {
        TimelineFilter {
            user_id: UID.into(), project_id: PID.into(),
            exclude_kinds: vec!["person".into(), "component".into()], ..Default::default()
        }
    }

    const DAY: &str = "2026-11-10";

    async fn save_with(s: &EntityStore, kind: &str, title: &str, edit: impl FnOnce(&mut NewEntity)) -> Entity {
        let mut n = new_entity(kind, title);
        n.occurred_at = Some(DAY.into());
        edit(&mut n);
        match s.create(n, false).await.unwrap() {
            CreateOutcome::Created(e) => e,
            CreateOutcome::Similar(_) => panic!("unexpected duplicate of {title}"),
        }
    }

    fn titles(found: &[Entity]) -> Vec<&str> {
        let mut t: Vec<&str> = found.iter().map(|e| e.title.as_str()).collect();
        t.sort_unstable();
        t
    }

    #[tokio::test]
    async fn kind_times_are_the_dated_unarchived_things_from_a_date_on() {
        let (_d, s) = store().await;
        save_at(&s, "decision", "Old decision", Some("2026-01-05")).await;
        save_at(&s, "decision", "Recent decision", Some("2026-11-10")).await;
        save_at(&s, "error", "Recent error", Some("2026-11-11T09:30:00+00:00")).await;
        save_at(&s, "person", "A person", Some("2026-11-12")).await;
        save_at(&s, "idea", "Undated idea", None).await;
        let archived = save_at(&s, "task", "Archived task", Some("2026-11-13")).await;
        s.update(UID, &archived.id, EntityPatch { status: Some("archived".into()), ..Default::default() }).await.unwrap();

        let exclude = timeline_filter().exclude_kinds;
        let mut found = s.kind_times_since(UID, PID, &exclude, "2026-11-01").await.unwrap();
        found.sort();
        let kinds: Vec<&str> = found.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(kinds, ["decision", "error"]);
        assert!(found[0].1.starts_with("2026-11-10"), "an RFC 3339 instant: {}", found[0].1);

        let bad = s.kind_times_since(UID, PID, &exclude, "last month").await;
        assert!(matches!(bad, Err(MemoryError::Invalid(_))));
    }

    #[tokio::test]
    async fn attention_filters_list_what_waits_and_the_counts_agree() {
        let (_d, s) = store().await;
        save_with(&s, "task", "Open task", |_| {}).await;
        let attended = save_with(&s, "task", "Attended task", |_| {}).await;
        s.update(UID, &attended.id, EntityPatch { status: Some("done".into()), ..Default::default() }).await.unwrap();
        save_with(&s, "error", "Open error", |_| {}).await;
        save_with(&s, "decision", "A decision in force", |_| {}).await;
        save_with(&s, "decision", "A decision whose state says todo", |n| n.fields = json!({ "state": "todo" })).await;
        save_with(&s, "task", "A task whose state says done", |n| n.fields = json!({ "state": "done" })).await;
        save_with(&s, "task", "A task with a null state", |n| n.fields = json!({ "state": null })).await;
        save_with(&s, "idea", "A doubtful idea", |n| n.confirmation = Confirmation::Suggested).await;
        save_with(&s, "task", "A doubtful task", |n| n.confirmation = Confirmation::Suggested).await;
        let archived = save_with(&s, "task", "Archived task", |_| {}).await;
        s.update(UID, &archived.id, EntityPatch { status: Some("archived".into()), ..Default::default() }).await.unwrap();
        let mut undated = new_entity("task", "Task without a date");
        undated.occurred_at = None;
        s.create(undated, false).await.unwrap();

        let open = s.timeline(TimelineFilter { attention: Some(Attention::Open), ..timeline_filter() }).await.unwrap();
        assert_eq!(titles(&open), ["A decision whose state says todo", "A doubtful task", "A task with a null state", "Open error", "Open task"]);
        let review = s.timeline(TimelineFilter { attention: Some(Attention::Review), ..timeline_filter() }).await.unwrap();
        assert_eq!(titles(&review), ["A doubtful idea", "A doubtful task"]);

        let exclude = timeline_filter().exclude_kinds;
        let counts = s.attention_counts(UID, PID, &exclude, None).await.unwrap();
        assert_eq!(counts, AttentionCounts { new: None, review: 2, open: 5 });
    }

    #[tokio::test]
    async fn new_means_saved_after_the_instant_and_counts_only_when_asked() {
        let (_d, s) = store().await;
        save_with(&s, "decision", "Saved just now", |_| {}).await;
        let exclude = timeline_filter().exclude_kinds;

        let past = s.attention_counts(UID, PID, &exclude, Some("2020-01-01")).await.unwrap();
        assert_eq!(past.new, Some(1));
        let future = s.attention_counts(UID, PID, &exclude, Some("2999-01-01")).await.unwrap();
        assert_eq!(future.new, Some(0));
        let listed = s.timeline(TimelineFilter { attention: Some(Attention::New("2020-01-01".into())), ..timeline_filter() }).await.unwrap();
        assert_eq!(titles(&listed), ["Saved just now"]);
        let none = s.timeline(TimelineFilter { attention: Some(Attention::New("2999-01-01".into())), ..timeline_filter() }).await.unwrap();
        assert!(none.is_empty());

        let bad = s.attention_counts(UID, PID, &exclude, Some("yesterday")).await;
        assert!(matches!(bad, Err(MemoryError::Invalid(_))));
        let bad = s.timeline(TimelineFilter { attention: Some(Attention::New("yesterday".into())), ..timeline_filter() }).await;
        assert!(matches!(bad, Err(MemoryError::Invalid(_))));
    }

    #[tokio::test]
    async fn done_is_a_status_that_stays_in_the_lists() {
        let (_d, s) = store().await;
        let task = save(&s, "task", "Check the light theme").await;
        let done = s.update(UID, &task.id, EntityPatch { status: Some("done".into()), ..Default::default() }).await.unwrap().unwrap();
        assert_eq!(done.status, "done");
        let all = s.browse(UID, PID, None, 50).await.unwrap();
        assert!(all.iter().any(|e| e.id == task.id), "attended to is still listed, unlike archived");
        let wrong = s.update(UID, &task.id, EntityPatch { status: Some("finished".into()), ..Default::default() }).await;
        assert!(matches!(wrong, Err(MemoryError::Invalid(_))), "only the known statuses");
    }

    #[tokio::test]
    async fn browse_reads_a_projects_things_and_the_global_ones_without_their_text() {
        let (_d, s) = store().await;
        let mut with_text = new_entity("source", "Minutes");
        with_text.content = Some("the whole pasted minutes".into());
        s.create(with_text, false).await.unwrap();
        save(&s, "decision", "A decision").await;
        let mut global = new_entity("person", "Ana");
        global.project_id = None;
        s.create(global, false).await.unwrap();
        let mut elsewhere = new_entity("decision", "Another project's");
        elsewhere.project_id = Some("p2".into());
        s.create(elsewhere, false).await.unwrap();
        let archived = save(&s, "idea", "Archived").await;
        s.update(UID, &archived.id, EntityPatch { status: Some("archived".into()), ..Default::default() }).await.unwrap();

        let all = s.browse(UID, PID, None, 50).await.unwrap();
        let mut titles: Vec<&str> = all.iter().map(|e| e.title.as_str()).collect();
        titles.sort_unstable();
        assert_eq!(titles, ["A decision", "Ana", "Minutes"], "this project's and the global ones, not another project's nor archived");
        assert!(all.iter().all(|e| e.content.is_none()), "no full text");
        assert_eq!(all[0].title, "Ana", "newest change first: she was created after the other two");

        let people = s.browse(UID, PID, Some("person"), 50).await.unwrap();
        assert_eq!(people.len(), 1);
        assert_eq!(s.browse(UID, PID, None, 1).await.unwrap().len(), 1, "the limit applies");
        assert!(s.browse("another-user", PID, None, 50).await.unwrap().is_empty(), "scoped to the user");
    }

    #[tokio::test]
    async fn the_timeline_orders_by_when_things_happened_and_keeps_undated_apart() {
        let (_d, s) = store().await;
        // Saved in this order, but they happened in another one.
        let late  = save_at(&s, "decision", "Weighted score", Some("2026-11-21T10:30:00-05:00")).await;
        let early = save_at(&s, "source", "Kickoff", Some("2026-09-02")).await;
        let mid   = save_at(&s, "error", "Timeout", Some("2026-11-17T14:05:00Z")).await;
        let none  = save_at(&s, "decision", "Postgres for audit", None).await;
        save_at(&s, "person", "Ana", Some("2026-11-30")).await;

        let all = s.timeline(timeline_filter()).await.unwrap();
        let titles: Vec<&str> = all.iter().map(|e| e.title.as_str()).collect();
        assert_eq!(titles, ["Weighted score", "Timeout", "Kickoff"], "people are not events");
        assert!(early.occurred_day_only && !mid.occurred_day_only && !late.occurred_day_only);

        // The cursor pages back in time.
        let older = s.timeline(TimelineFilter { before: Some(mid.occurred_at.clone().unwrap()), ..timeline_filter() }).await.unwrap();
        assert_eq!(older.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["Kickoff"]);
        let errors = s.timeline(TimelineFilter { kinds: Some(vec!["error".into()]), ..timeline_filter() }).await.unwrap();
        assert_eq!(errors.len(), 1);
        let text = s.timeline(TimelineFilter { text: Some("weighted".into()), ..timeline_filter() }).await.unwrap();
        assert_eq!(text.len(), 1);

        let undated = s.undated(UID, PID, &["person".into()], 50).await.unwrap();
        assert_eq!(undated.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), [none.id.as_str()]);

        // Giving it a time later clears the day-only flag; giving it a day sets it.
        let dated = s.update(UID, &none.id, EntityPatch { occurred_at: Some(Some("2026-10-01T09:00:00Z".into())), ..Default::default() })
            .await.unwrap().unwrap();
        assert!(!dated.occurred_day_only);
        let day = s.update(UID, &none.id, EntityPatch { occurred_at: Some(Some("2026-10-01".into())), ..Default::default() })
            .await.unwrap().unwrap();
        assert!(day.occurred_day_only);
        let kept = s.update(UID, &none.id, EntityPatch { title: Some("Postgres for auditing".into()), ..Default::default() })
            .await.unwrap().unwrap();
        assert!(kept.occurred_day_only, "an unrelated change keeps the precision");
        assert!(s.undated(UID, PID, &[], 50).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn relations_touching_finds_both_ends_of_a_set() {
        let (_d, s) = store().await;
        let meeting = save(&s, "source", "Ops meeting").await;
        let decision = save(&s, "decision", "Zones").await;
        let task = save(&s, "task", "Migrate queue").await;
        s.add_relation(rel(&decision, "came_from", &meeting.id)).await.unwrap();
        s.add_relation(rel(&task, "related_to", &decision.id)).await.unwrap();
        s.add_relation(rel(&task, "related_to", "commit:abc1234def")).await.unwrap();

        let around = s.relations_touching(UID, std::slice::from_ref(&decision.id)).await.unwrap();
        assert_eq!(around.len(), 2);
        let commits = s.relations_touching(UID, &["commit:abc1234def".to_string()]).await.unwrap();
        assert_eq!(commits.len(), 1);
        assert!(s.relations_touching(UID, &[]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_entity_is_created_read_back_and_private_to_its_user() {
        let (_d, s) = store().await;
        let mut n = new_entity("source", "Monday planning");
        n.subtype = Some("meeting".into());
        n.summary = "We agreed on the weighted score".into();
        n.occurred_at = Some("2026-11-17".into());
        n.origin = json!({ "kind": "file", "ref": "docs/acta-lunes.md" });
        n.fields = json!({ "participants": ["Ana", "Luis"] });
        let CreateOutcome::Created(e) = s.create(n, false).await.unwrap() else { panic!("not created") };

        assert!(e.id.starts_with("entity:"));
        assert_eq!((e.kind.as_str(), e.subtype.as_deref()), ("source", Some("meeting")));
        assert_eq!(e.status, "active");
        assert_eq!(e.confirmation, "confirmed");
        assert!(e.occurred_at.as_deref().unwrap().starts_with("2026-11-17"));
        assert_eq!(e.origin["ref"], "docs/acta-lunes.md");
        assert_eq!(e.fields["participants"][1], "Luis");

        let got = s.get(UID, &e.id).await.unwrap().unwrap();
        assert_eq!(got.title, "Monday planning");
        assert!(s.get("someone-else", &e.id).await.unwrap().is_none(), "scoped to the user");
        assert!(s.get(UID, "entity:00000000-0000-0000-0000-000000000000").await.unwrap().is_none());
        assert!(s.get(UID, "nonsense").await.is_err());
    }

    #[tokio::test]
    async fn bad_input_is_refused_before_anything_is_stored() {
        let (_d, s) = store().await;
        assert!(s.create(new_entity("note", "x"), false).await.is_err(), "unknown kind");
        let mut sub = new_entity("decision", "x");
        sub.subtype = Some("big".into());
        assert!(s.create(sub, false).await.is_err(), "unknown subtype");
        assert!(s.create(new_entity("decision", "   "), false).await.is_err(), "empty title");
        assert!(s.create(new_entity("decision", &"t".repeat(MAX_TITLE_LEN + 1)), false).await.is_err());
        let mut bad_status = new_entity("decision", "x");
        bad_status.status = Some("finished".into());
        assert!(s.create(bad_status, false).await.is_err());
        let mut bad_date = new_entity("decision", "x");
        bad_date.occurred_at = Some("last tuesday".into());
        assert!(s.create(bad_date, false).await.is_err());
        let mut bad_fields = new_entity("decision", "x");
        bad_fields.fields = json!(["not", "an", "object"]);
        assert!(s.create(bad_fields, false).await.is_err());
        let mut bad_author = new_entity("decision", "x");
        bad_author.created_by = "robot".into();
        assert!(s.create(bad_author, false).await.is_err());
        assert!(s.list(EntityFilter { user_id: UID.into(), ..Default::default() }).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_duplicate_title_returns_the_existing_entity_unless_insisted() {
        let (_d, s) = store().await;
        let first = save(&s, "decision", "Use weighted score").await;

        let CreateOutcome::Similar(similar) = s.create(new_entity("decision", "  use  WEIGHTED score "), false).await.unwrap() else {
            panic!("expected the existing one")
        };
        assert_eq!(similar.len(), 1);
        assert_eq!(similar[0].id, first.id);

        save(&s, "idea", "Use weighted score").await; // another kind is not a duplicate
        let mut other_project = new_entity("decision", "Use weighted score");
        other_project.project_id = Some("p2".into());
        assert!(matches!(s.create(other_project, false).await.unwrap(), CreateOutcome::Created(_)));

        assert!(matches!(s.create(new_entity("decision", "Use weighted score"), true).await.unwrap(), CreateOutcome::Created(_)));

        s.update(UID, &first.id, EntityPatch { status: Some("archived".into()), ..Default::default() }).await.unwrap();
        let remaining = s.same_title(UID, Some(PID), "decision", "use weighted score").await.unwrap();
        assert_eq!(remaining.len(), 1, "an archived entity does not count; the forced copy does");
    }

    #[tokio::test]
    async fn an_update_changes_only_what_it_names_and_merges_fields() {
        let (_d, s) = store().await;
        let mut n = new_entity("decision", "Use weighted score");
        n.summary = "Rules were brittle".into();
        n.content = Some("long text".into());
        n.fields = json!({ "rationale": "rules were brittle", "priority": "high" });
        let CreateOutcome::Created(e) = s.create(n, false).await.unwrap() else { panic!() };

        let updated = s.update(UID, &e.id, EntityPatch {
            summary: Some("Rules were brittle and slow".into()),
            fields: Some(json!({ "priority": null, "alternatives": ["rules"] })),
            content: Some(None),
            occurred_at: Some(Some("2026-11-20".into())),
            ..Default::default()
        }).await.unwrap().unwrap();
        assert_eq!(updated.title, "Use weighted score");
        assert_eq!(updated.summary, "Rules were brittle and slow");
        assert_eq!(updated.content, None, "cleared");
        assert_eq!(updated.fields["rationale"], "rules were brittle", "untouched field stays");
        assert!(updated.fields.get("priority").is_none(), "null removes a field");
        assert_eq!(updated.fields["alternatives"][0], "rules");
        assert!(updated.occurred_at.unwrap().starts_with("2026-11-20"));
        assert!(updated.updated_at >= e.updated_at);

        assert!(s.update(UID, &e.id, EntityPatch { status: Some("nope".into()), ..Default::default() }).await.is_err());
        assert!(s.update(UID, &e.id, EntityPatch { subtype: Some(Some("big".into())), ..Default::default() }).await.is_err());
        assert!(s.update("other", &e.id, EntityPatch::default()).await.unwrap().is_none());

        let confirmed = s.update(UID, &e.id, EntityPatch { confirmation: Some(Confirmation::Suggested), ..Default::default() }).await.unwrap().unwrap();
        assert_eq!(confirmed.confirmation, "suggested");
    }

    #[tokio::test]
    async fn listing_filters_searches_and_hides_archived() {
        let (_d, s) = store().await;
        let mut a = new_entity("decision", "Use weighted score");
        a.summary = "Candidates are ranked by distance".into();
        s.create(a, false).await.unwrap();
        let b = save(&s, "task", "Tune the weights").await;
        let mut person = new_entity("person", "Ana");
        person.project_id = None;
        s.create(person, false).await.unwrap();
        let mut sug = new_entity("idea", "Maybe a heatmap");
        sug.confirmation = Confirmation::Suggested;
        s.create(sug, false).await.unwrap();
        s.update(UID, &b.id, EntityPatch { status: Some("archived".into()), ..Default::default() }).await.unwrap();

        let f = |mut f: EntityFilter| { f.user_id = UID.into(); f };
        let titles = |v: Vec<Entity>| v.into_iter().map(|e| e.title).collect::<Vec<_>>();

        let all = s.list(f(EntityFilter { project_id: Some(PID.into()), ..Default::default() })).await.unwrap();
        assert_eq!(all.len(), 2, "archived and global entities are left out: {:?}", titles(all));
        let with_global = s.list(f(EntityFilter { project_id: Some(PID.into()), with_global: true, ..Default::default() })).await.unwrap();
        assert_eq!(with_global.len(), 3);
        let archived = s.list(f(EntityFilter { status: Some("archived".into()), ..Default::default() })).await.unwrap();
        assert_eq!(titles(archived), vec!["Tune the weights"]);
        let ideas = s.list(f(EntityFilter { kind: Some("idea".into()), confirmation: Some(Confirmation::Suggested), ..Default::default() })).await.unwrap();
        assert_eq!(titles(ideas), vec!["Maybe a heatmap"]);

        let by_title = s.list(f(EntityFilter { text: Some("weighted".into()), ..Default::default() })).await.unwrap();
        assert_eq!(titles(by_title), vec!["Use weighted score"]);
        let by_summary = s.list(f(EntityFilter { text: Some("distance".into()), ..Default::default() })).await.unwrap();
        assert_eq!(titles(by_summary), vec!["Use weighted score"], "the summary is searched too");
        let nothing = s.list(f(EntityFilter { text: Some("zebra".into()), ..Default::default() })).await.unwrap();
        assert!(nothing.is_empty());

        let future = s.list(f(EntityFilter { since: Some("2999-01-01".into()), ..Default::default() })).await.unwrap();
        assert!(future.is_empty());
        let past = s.list(f(EntityFilter { since: Some("2000-01-01".into()), limit: Some(1), ..Default::default() })).await.unwrap();
        assert_eq!(past.len(), 1);
        assert!(s.list(EntityFilter { user_id: "other".into(), ..Default::default() }).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_relation_must_connect_kinds_its_type_allows() {
        let (_d, s) = store().await;
        let decision = save(&s, "decision", "Use weighted score").await;
        let module = save(&s, "component", "Auto assignment").await;
        let meeting = save(&s, "source", "Monday planning").await;

        let (r, created) = s.add_relation(rel(&decision, "affects", &module.id)).await.unwrap();
        assert!(created);
        assert_eq!((r.relation.as_str(), r.asserted_by.as_str(), r.confirmation.as_str()), ("affects", "agent", "confirmed"));
        s.add_relation(rel(&decision, "came_from", &meeting.id)).await.unwrap();

        let wrong = s.add_relation(rel(&module, "affects", &decision.id)).await.unwrap_err().to_string();
        assert!(wrong.contains("decision>component"), "the error says what is allowed: {wrong}");
        assert!(s.add_relation(rel(&decision, "likes", &module.id)).await.is_err(), "unknown relation");
        assert!(s.add_relation(rel(&decision, "affects", &decision.id)).await.is_err(), "self");
        assert!(s.add_relation(rel(&decision, "affects", "entity:00000000-0000-0000-0000-000000000000")).await.is_err(), "missing target");
        assert!(s.add_relation(rel(&decision, "affects", "garbage")).await.is_err());
        let mut other_user = rel(&decision, "affects", &module.id);
        other_user.user_id = "other".into();
        assert!(s.add_relation(other_user).await.is_err(), "another user's entities are invisible");
        let mut bad_author = rel(&decision, "affects", &module.id);
        bad_author.asserted_by = "robot".into();
        assert!(s.add_relation(bad_author).await.is_err());
    }

    #[tokio::test]
    async fn the_same_connection_is_stored_once_and_a_confirmation_upgrades_a_suggestion() {
        let (_d, s) = store().await;
        let decision = save(&s, "decision", "Use weighted score").await;
        let module = save(&s, "component", "Auto assignment").await;

        let mut suggested = rel(&decision, "affects", &module.id);
        suggested.confirmation = Confirmation::Suggested;
        let (first, created) = s.add_relation(suggested).await.unwrap();
        assert!(created);
        assert_eq!(first.confirmation, "suggested");

        let (again, created) = s.add_relation(rel(&decision, "affects", &module.id)).await.unwrap();
        assert!(!created, "no second copy");
        assert_eq!(again.id, first.id);
        assert_eq!(again.confirmation, "confirmed", "the person's confirmation wins");
        assert_eq!(s.relations_of(UID, &decision.id).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_commit_can_be_attached_to_anything_with_related_to() {
        let (_d, s) = store().await;
        let err = save(&s, "error", "Score ignores candidates without location").await;
        let commit = "commit:albi:3f2a9c1d";

        let (r, _) = s.add_relation(rel(&err, "related_to", commit)).await.unwrap();
        assert_eq!(r.to_ref, commit);
        assert!(s.add_relation(rel(&err, "affects", commit)).await.is_err(), "only related_to accepts a commit");
        assert!(s.add_relation(rel(&err, "related_to", "commit:x")).await.is_err(), "too short to be a commit");

        let connections = s.connections(UID, &err.id).await.unwrap();
        assert_eq!(connections.len(), 1);
        assert_eq!(connections[0].direction, Direction::Outgoing);
        assert_eq!(connections[0].other_ref, commit);
        assert!(connections[0].other.is_none(), "a commit is not an entity");
        let from_the_commit_side = s.relations_of(UID, commit).await.unwrap();
        assert_eq!(from_the_commit_side.len(), 1);
    }

    #[tokio::test]
    async fn part_of_may_not_form_a_cycle() {
        let (_d, s) = store().await;
        let product = save(&s, "component", "Product").await;
        let assignment = save(&s, "component", "Auto assignment").await;
        let score = save(&s, "component", "Weighted score").await;

        s.add_relation(rel(&score, "part_of", &assignment.id)).await.unwrap();
        s.add_relation(rel(&assignment, "part_of", &product.id)).await.unwrap();
        let cycle = s.add_relation(rel(&product, "part_of", &score.id)).await.unwrap_err().to_string();
        assert!(cycle.contains("cycle"), "{cycle}");
        assert!(s.add_relation(rel(&product, "part_of", &product.id)).await.is_err());
        s.add_relation(rel(&score, "depends_on", &product.id)).await.unwrap();
    }

    #[tokio::test]
    async fn connections_show_both_directions_with_the_entity_at_the_other_end() {
        let (_d, s) = store().await;
        let decision = save(&s, "decision", "Use weighted score").await;
        let module = save(&s, "component", "Auto assignment").await;
        let ana = save(&s, "person", "Ana").await;
        s.add_relation(rel(&decision, "affects", &module.id)).await.unwrap();
        s.add_relation(rel(&decision, "decided_by", &ana.id)).await.unwrap();

        let of_decision = s.connections(UID, &decision.id).await.unwrap();
        assert_eq!(of_decision.len(), 2);
        assert!(of_decision.iter().all(|c| c.direction == Direction::Outgoing));
        let names: HashSet<String> = of_decision.iter().filter_map(|c| c.other.as_ref().map(|e| e.title.clone())).collect();
        assert_eq!(names, HashSet::from(["Auto assignment".to_string(), "Ana".to_string()]));

        let of_module = s.connections(UID, &module.id).await.unwrap();
        assert_eq!(of_module.len(), 1);
        assert_eq!(of_module[0].direction, Direction::Incoming);
        assert_eq!(of_module[0].other.as_ref().unwrap().title, "Use weighted score");
        assert!(s.connections("other", &module.id).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn connections_can_be_kept_to_one_relation() {
        let (_d, s) = store().await;
        let decision = save(&s, "decision", "Use weighted score").await;
        let module = save(&s, "component", "Auto assignment").await;
        let ana = save(&s, "person", "Ana").await;
        s.add_relation(rel(&decision, "affects", &module.id)).await.unwrap();
        s.add_relation(rel(&decision, "decided_by", &ana.id)).await.unwrap();

        let only_affects = s.connections_by(UID, &decision.id, Some("affects")).await.unwrap();
        assert_eq!(only_affects.len(), 1);
        assert_eq!(only_affects[0].relation.relation, "affects");
        assert_eq!(only_affects[0].other.as_ref().unwrap().title, "Auto assignment");
        assert!(s.connections_by(UID, &decision.id, Some("no_such_relation")).await.unwrap().is_empty());
        assert_eq!(s.connections_by(UID, &decision.id, None).await.unwrap().len(), 2, "no name keeps everything");
    }

    #[tokio::test]
    async fn deleting_an_entity_removes_its_relations_and_a_relation_can_be_removed_alone() {
        let (_d, s) = store().await;
        let decision = save(&s, "decision", "Use weighted score").await;
        let module = save(&s, "component", "Auto assignment").await;
        let (r, _) = s.add_relation(rel(&decision, "affects", &module.id)).await.unwrap();

        assert!(!s.remove_relation("other", &r.id).await.unwrap(), "scoped to the user");
        assert!(s.remove_relation(UID, &r.id).await.unwrap());
        assert!(!s.remove_relation(UID, &r.id).await.unwrap(), "already gone");
        assert!(s.connections(UID, &module.id).await.unwrap().is_empty());

        s.add_relation(rel(&decision, "affects", &module.id)).await.unwrap();
        assert!(!s.delete("other", &decision.id).await.unwrap());
        assert!(s.delete(UID, &decision.id).await.unwrap());
        assert!(!s.delete(UID, &decision.id).await.unwrap());
        assert!(s.get(UID, &decision.id).await.unwrap().is_none());
        assert!(s.connections(UID, &module.id).await.unwrap().is_empty(), "the relation went with it");
    }

    const SESSION: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";

    fn conversation(session: &str) -> NewConversation {
        NewConversation {
            user_id:     UID.to_string(),
            project_id:  PID.to_string(),
            session_id:  session.to_string(),
            title:       "Conversation 0b9f3c1e".to_string(),
            occurred_at: "2026-12-01T10:00:00Z".to_string(),
            started_how: Some("startup".to_string()),
        }
    }

    #[test]
    fn only_a_uuid_is_a_session_id() {
        assert!(is_session_id(SESSION));
        for bad in ["", "abc", "../../etc/passwd", "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5", "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5g", "0b9f3c1e_5a7d_4e2b_9c64_1f8a2d3e4b5c"] {
            assert!(!is_session_id(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn a_conversation_is_created_once_and_found_by_its_session() {
        let (_d, s) = store().await;
        assert!(s.find_conversation(UID, SESSION).await.unwrap().is_none());

        let (first, created) = s.ensure_conversation(conversation(SESSION)).await.unwrap();
        assert!(created);
        assert_eq!((first.kind.as_str(), first.subtype.as_deref()), ("source", Some("conversation")));
        assert_eq!(first.fields["session_id"], SESSION);
        assert_eq!(first.fields["started_how"], "startup");
        assert_eq!(first.fields["synced_title"], first.title.as_str());
        assert_eq!(first.created_by, "auto");
        assert_eq!(first.confirmation, "confirmed");

        let (again, created) = s.ensure_conversation(conversation(SESSION)).await.unwrap();
        assert!(!created);
        assert_eq!(again.id, first.id);
        assert_eq!(s.find_conversation(UID, SESSION).await.unwrap().unwrap().id, first.id);
        assert!(s.find_conversation("other", SESSION).await.unwrap().is_none(), "scoped to the user");
    }

    #[tokio::test]
    async fn many_conversations_are_found_at_once_and_bad_ids_are_ignored() {
        let (_d, s) = store().await;
        let other = "11111111-2222-4333-8444-555555555555";
        s.ensure_conversation(conversation(SESSION)).await.unwrap();
        s.ensure_conversation(conversation(other)).await.unwrap();
        let found = s.find_conversations(UID, &[SESSION.to_string(), other.to_string(), "nope".to_string()]).await.unwrap();
        assert_eq!(found.len(), 2);
        assert!(s.find_conversations(UID, &["nope".to_string()]).await.unwrap().is_empty());
        assert!(s.ensure_conversation(conversation("nope")).await.is_err());
    }

    #[tokio::test]
    async fn incoming_counts_say_how_many_point_to_each_entity() {
        let (_d, s) = store().await;
        let (a, _) = s.ensure_conversation(conversation(SESSION)).await.unwrap();
        let (b, _) = s.ensure_conversation(conversation("11111111-2222-4333-8444-555555555555")).await.unwrap();
        for title in ["One", "Two"] {
            let decision = save(&s, "decision", title).await;
            s.add_relation(rel(&decision, "came_from", &a.id)).await.unwrap();
        }
        let counts = s.incoming_counts(UID, "came_from", &[a.id.clone(), b.id.clone()]).await.unwrap();
        assert_eq!(counts.get(&a.id), Some(&2));
        assert_eq!(counts.get(&b.id), None);
        assert!(s.incoming_counts("other", "came_from", std::slice::from_ref(&a.id)).await.unwrap().is_empty());
        assert!(s.incoming_counts(UID, "came_from", &[]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn two_requests_about_the_same_conversation_create_one() {
        let (_d, s) = store().await;
        let s = std::sync::Arc::new(s);
        let tasks: Vec<_> = (0..8)
            .map(|_| {
                let s = s.clone();
                tokio::spawn(async move { s.ensure_conversation(conversation(SESSION)).await.unwrap() })
            })
            .collect();
        let mut created = 0;
        for t in tasks {
            if t.await.unwrap().1 {
                created += 1;
            }
        }
        assert_eq!(created, 1);
        assert_eq!(s.find_conversations(UID, &[SESSION.to_string()]).await.unwrap().len(), 1);
    }

    fn source_with(content: String, hash: &str, title: &str) -> NewEntity {
        let mut n = new_entity("source", title);
        n.subtype = Some("meeting".into());
        n.content = Some(content);
        n.fields = json!({ "hash": hash });
        n
    }

    #[tokio::test]
    async fn a_source_keeps_a_whole_long_text_and_other_kinds_keep_their_limit() {
        let (_d, s) = store().await;
        let long = "palabra ".repeat(MAX_CONTENT_LEN / 4);
        assert!(long.chars().count() > MAX_CONTENT_LEN);
        let CreateOutcome::Created(source) = s.create(source_with(long.clone(), "h1", "Reunión larga"), false).await.unwrap() else { panic!("not created") };
        assert_eq!(s.get(UID, &source.id).await.unwrap().unwrap().content.as_deref(), Some(long.as_str()));

        let mut decision = new_entity("decision", "Muy larga");
        decision.content = Some(long.clone());
        assert!(s.create(decision, false).await.is_err(), "the usual limit still holds for the rest");

        let edited = EntityPatch { content: Some(Some(format!("{long}más"))), ..Default::default() };
        assert!(s.update(UID, &source.id, edited).await.is_ok(), "a source can be edited at its length");

        let too_long = "x".repeat(MAX_SOURCE_CONTENT_LEN + 1);
        assert!(s.create(source_with(too_long, "h2", "Demasiado"), false).await.is_err());
    }

    #[tokio::test]
    async fn a_source_is_found_by_the_hash_of_its_text_in_its_project_unless_archived() {
        let (_d, s) = store().await;
        let CreateOutcome::Created(source) = s.create(source_with("texto".into(), "abc", "Acta"), false).await.unwrap() else { panic!("not created") };
        assert_eq!(s.find_source_by_hash(UID, PID, "abc").await.unwrap().map(|e| e.id), Some(source.id.clone()));
        assert!(s.find_source_by_hash(UID, PID, "other").await.unwrap().is_none());
        assert!(s.find_source_by_hash(UID, "another-project", "abc").await.unwrap().is_none());
        assert!(s.find_source_by_hash("someone-else", PID, "abc").await.unwrap().is_none());
        let archive = EntityPatch { status: Some("archived".into()), ..Default::default() };
        s.update(UID, &source.id, archive).await.unwrap();
        assert!(s.find_source_by_hash(UID, PID, "abc").await.unwrap().is_none(), "an archived one can be dropped again");
    }

    #[tokio::test]
    async fn the_sources_of_a_project_are_listed_newest_first_without_their_text() {
        let (_d, s) = store().await;
        for (i, title) in ["Primera", "Segunda"].iter().enumerate() {
            s.create(source_with(format!("texto {i}"), &format!("h{i}"), title), false).await.unwrap();
        }
        s.create(new_entity("decision", "No es fuente"), false).await.unwrap();
        let mut other = source_with("de otro".into(), "x", "Otra");
        other.project_id = Some("another-project".into());
        s.create(other, false).await.unwrap();
        let listed = s.list_sources(UID, PID, 50).await.unwrap();
        assert_eq!(listed.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["Segunda", "Primera"]);
        assert!(listed.iter().all(|e| e.content.is_none()), "no text in a list");
        assert_eq!(s.list_sources(UID, PID, 1).await.unwrap().len(), 1);
    }

    const FLOW: &str = r#"{"schema_version":1,"type":"flow","lanes":[{"id":"a","label":"A"},{"id":"b","label":"B"}],
        "nodes":[{"id":"n1","lane":"a","label":"Start"},{"id":"n2","lane":"b","label":"End"}],
        "edges":[{"id":"e1","from":"n1","to":"n2"}]}"#;

    fn diagram_with(content: Option<&str>) -> NewEntity {
        let mut n = new_entity("diagram", "Flujo");
        n.content = content.map(str::to_string);
        n
    }

    #[tokio::test]
    async fn a_diagram_is_validated_stored_canonical_and_counted_in_its_fields() {
        let (_d, s) = store().await;
        let CreateOutcome::Created(e) = s.create(diagram_with(Some(FLOW)), false).await.unwrap() else { panic!("not created") };
        assert_eq!(e.fields["nodes"], 2);
        assert_eq!(e.fields["edges"], 1);
        assert_eq!(e.fields["lanes"], 2);
        assert_eq!(e.fields["diagram_type"], "flow");
        let stored = s.get(UID, &e.id).await.unwrap().unwrap().content.unwrap();
        assert!(!stored.contains('\n'), "stored in canonical form");
    }

    #[tokio::test]
    async fn a_bad_or_missing_spec_is_refused_with_a_message_that_says_where() {
        let (_d, s) = store().await;
        let err = s.create(diagram_with(None), false).await.unwrap_err().to_string();
        assert!(err.contains("spec"), "{err}");
        let bad = FLOW.replace(r#""to":"n2""#, r#""to":"zz""#);
        let err = s.create(diagram_with(Some(&bad)), false).await.unwrap_err().to_string();
        assert!(err.contains("edges"), "{err}");
        let err = s.create(diagram_with(Some("not json")), false).await.unwrap_err().to_string();
        assert!(!err.is_empty());
    }

    #[tokio::test]
    async fn the_diagram_limits_come_from_the_store() {
        let (_d, s) = store().await;
        let s = s.with_diagram_limits(DiagramLimits { max_nodes: 1, ..DiagramLimits::default() });
        assert!(s.create(diagram_with(Some(FLOW)), false).await.is_err());
    }

    #[tokio::test]
    async fn updating_a_diagram_revalidates_and_refreshes_its_counts() {
        let (_d, s) = store().await;
        let CreateOutcome::Created(e) = s.create(diagram_with(Some(FLOW)), false).await.unwrap() else { panic!("not created") };
        let bad = EntityPatch { content: Some(Some("{}".into())), ..Default::default() };
        assert!(s.update(UID, &e.id, bad).await.is_err());
        let cleared = EntityPatch { content: Some(None), ..Default::default() };
        assert!(s.update(UID, &e.id, cleared).await.is_err(), "a diagram cannot lose its spec");
        let one = r#"{"schema_version":1,"type":"flow","nodes":[{"id":"n1","label":"Solo"}],"edges":[]}"#;
        let ok = EntityPatch { content: Some(Some(one.into())), ..Default::default() };
        let updated = s.update(UID, &e.id, ok).await.unwrap().unwrap();
        assert_eq!(updated.fields["nodes"], 1);
        assert_eq!(updated.fields["lanes"], 0);
        let rename = EntityPatch { title: Some("Otro".into()), ..Default::default() };
        assert!(s.update(UID, &e.id, rename).await.is_ok(), "a title change leaves the spec alone");
    }

    #[tokio::test]
    async fn the_counts_of_a_diagram_cannot_be_set_by_hand() {
        let (_d, s) = store().await;
        let CreateOutcome::Created(e) = s.create(diagram_with(Some(FLOW)), false).await.unwrap() else { panic!("not created") };
        let forged = EntityPatch { fields: Some(json!({ "nodes": 9999, "diagram_type": "x", "note": "kept" })), ..Default::default() };
        let updated = s.update(UID, &e.id, forged).await.unwrap().unwrap();
        assert_eq!(updated.fields["nodes"], 2);
        assert_eq!(updated.fields["diagram_type"], "flow");
        assert_eq!(updated.fields["note"], "kept", "other fields are the author's");
    }
}
