// GoalStore — what a project must achieve, and how far along it is.
//
// A goal is a knowledge_node with node_type='goal', optionally nested (phase → item) through
// `parent_id`. Its status is COMPUTED from the work linked to it — commits (rows of the
// `activity_goal` link table), tasks and notes linked with `contributes_to`, and its
// sub-goals — unless someone sets it explicitly (`status_override`).
//
// Commits reach a goal two ways: automatically, when their message contains one of the
// goal's `terms` ("Fase 3, punto 6", "F3-T6", "Ponderado"), or explicitly, when Claude or
// the user links them (`link_activity`, `manual = true`). Automatic links are recomputed
// when the goal's terms change; explicit ones stay until unlinked.
//
// Design: docs/design/phase-2-living-project-map.md §6.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::knowledge_store::{KnowledgeStore, NewKnowledgeNode, NodePatch, NodeType};
use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

pub const MAX_GOAL_TITLE_LEN: usize = 200;
pub const MAX_GOAL_DESCRIPTION_LEN: usize = 20_000;
pub const MAX_GOAL_TERMS: usize = 30;
pub const MAX_GOAL_TERM_LEN: usize = 120;
/// Shortest term accepted: shorter ones would match by accident.
pub const MIN_GOAL_TERM_LEN: usize = 3;
pub const MAX_GOALS_PER_PROJECT: usize = 1000;
/// Nesting depth of goals (phase → item → sub-item ...).
pub const MAX_GOAL_DEPTH: usize = 5;
/// An in-progress goal with no linked activity for this long is flagged as stalled.
pub const STALE_AFTER_DAYS: i64 = 14;
/// Window in which commits from 2+ people on one goal raise an overlap alert.
pub const OVERLAP_WINDOW_DAYS: i64 = 14;

const NODE_TABLE: &str = "knowledge_node";
const CONTRIBUTES_TO: &str = "contributes_to";
const MAINTAINS: &str = "maintains";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalStatus {
    Todo,
    InProgress,
    Done,
    Blocked,
    Dropped,
}

impl GoalStatus {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "todo" => Some(Self::Todo),
            "in_progress" => Some(Self::InProgress),
            "done" => Some(Self::Done),
            "blocked" => Some(Self::Blocked),
            "dropped" => Some(Self::Dropped),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::InProgress => "in_progress",
            Self::Done => "done",
            Self::Blocked => "blocked",
            Self::Dropped => "dropped",
        }
    }
}

/// Task counts of the tasks contributing to a goal.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskCounts {
    pub todo:  usize,
    pub doing: usize,
    pub done:  usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Goal {
    /// `knowledge_node:<uuid>`.
    pub id:              String,
    pub project_id:      String,
    pub parent_id:       Option<String>,
    pub title:           String,
    pub description:     String,
    /// Effective status: `status_override` if set, else computed.
    pub status:          GoalStatus,
    pub status_override: Option<GoalStatus>,
    pub position:        i64,
    pub terms:           Vec<String>,
    pub due_date:        Option<String>,
    /// People who `maintain` the goal.
    pub owner_ids:       Vec<String>,
    /// People with commits linked to the goal (or its sub-goals), most recent first.
    pub contributor_ids: Vec<String>,
    pub commits:         usize,
    pub last_activity_at: Option<String>,
    pub tasks:           TaskCounts,
    /// In progress with no linked activity for `STALE_AFTER_DAYS`.
    pub stalled:         bool,
    /// 2+ people committed to this goal within `OVERLAP_WINDOW_DAYS` — maybe duplicated work.
    pub overlap:         bool,
    /// Where the goal came from (a document path, "proposed by Claude", ...).
    pub source:          Option<String>,
    /// Who recorded it: "user" or "agent" (see `created_by_name`).
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub created_at:      Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewGoal {
    pub user_id:         String,
    pub project_id:      String,
    pub parent_id:       Option<String>,
    pub title:           String,
    pub description:     Option<String>,
    pub terms:           Vec<String>,
    pub position:        Option<i64>,
    pub due_date:        Option<String>,
    pub source:          Option<String>,
    pub created_by:      Option<String>,
    pub created_by_name: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct GoalPatch {
    pub title:           Option<String>,
    pub description:     Option<String>,
    /// `Some(None)` makes it a top-level goal.
    pub parent_id:       Option<Option<String>>,
    pub terms:           Option<Vec<String>>,
    /// `Some(None)` returns to the computed status.
    pub status_override: Option<Option<GoalStatus>>,
    pub position:        Option<i64>,
    pub due_date:        Option<Option<String>>,
}

#[derive(Debug, Default, Deserialize)]
struct GoalProps {
    #[serde(default)]
    status_override: Option<String>,
    #[serde(default)]
    position:        i64,
    #[serde(default)]
    terms:           Vec<String>,
    #[serde(default)]
    due_date:        Option<String>,
    #[serde(default)]
    source:          Option<String>,
}

#[derive(Debug, Deserialize)]
struct GoalRow {
    id:         Thing,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    parent_id:  Option<String>,
    title:      String,
    #[serde(default)]
    content:    String,
    #[serde(default)]
    properties: serde_json::Value,
    #[serde(default)]
    created_by: Option<String>,
    #[serde(default)]
    created_by_name: Option<String>,
    #[serde(default)]
    created_at: Option<SurrealDatetime>,
}

/// A goal before its status and links are computed.
struct RawGoal {
    id:          String,
    project_id:  String,
    parent_id:   Option<String>,
    title:       String,
    description: String,
    props:       GoalProps,
    created_by:      String,
    created_by_name: Option<String>,
    created_at:      Option<String>,
}

impl From<GoalRow> for RawGoal {
    fn from(r: GoalRow) -> Self {
        Self {
            id: node_id_string(&r.id),
            project_id: r.project_id.unwrap_or_default(),
            parent_id: r.parent_id,
            title: r.title,
            description: r.content,
            props: serde_json::from_value(r.properties).unwrap_or_default(),
            created_by: r.created_by.unwrap_or_else(|| "user".to_string()),
            created_by_name: r.created_by_name,
            created_at: r.created_at.map(|d| d.0.to_rfc3339()),
        }
    }
}

fn node_id_string(thing: &Thing) -> String {
    format!("{}:{}", thing.tb, thing.id.to_string().trim_matches('`'))
}

fn parse_node_uuid(raw: &str) -> Option<String> {
    let t = raw.trim();
    let bare = t.strip_prefix("knowledge_node:").unwrap_or(t).trim_matches('`');
    Uuid::parse_str(bare).ok().map(|u| u.to_string())
}

fn canonical_id(raw: &str) -> Option<String> {
    parse_node_uuid(raw).map(|u| format!("{NODE_TABLE}:{u}"))
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

fn clean_title(t: &str) -> Result<String, MemoryError> {
    let t = t.trim();
    if t.is_empty() || t.chars().count() > MAX_GOAL_TITLE_LEN {
        return Err(invalid(format!("goal title must be 1-{MAX_GOAL_TITLE_LEN} characters")));
    }
    Ok(t.to_string())
}

fn clean_terms(terms: &[String]) -> Result<Vec<String>, MemoryError> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for t in terms {
        let t = t.trim();
        if t.is_empty() {
            continue;
        }
        let len = t.chars().count();
        if !(MIN_GOAL_TERM_LEN..=MAX_GOAL_TERM_LEN).contains(&len) {
            return Err(invalid(format!(
                "goal term '{t}' must be {MIN_GOAL_TERM_LEN}-{MAX_GOAL_TERM_LEN} characters"
            )));
        }
        if seen.insert(t.to_lowercase()) {
            out.push(t.to_string());
        }
    }
    if out.len() > MAX_GOAL_TERMS {
        return Err(invalid(format!("at most {MAX_GOAL_TERMS} terms per goal")));
    }
    Ok(out)
}

fn clean_due_date(d: &str) -> Result<String, MemoryError> {
    chrono::NaiveDate::parse_from_str(d.trim(), "%Y-%m-%d")
        .map(|_| d.trim().to_string())
        .map_err(|_| invalid(format!("due date '{d}' must be YYYY-MM-DD")))
}

/// Case-insensitive match of `term` in `text` on word boundaries, so "punto 6" doesn't match
/// "punto 60" and "Ponderado" doesn't match inside another word.
pub fn mentions_term(text: &str, term: &str) -> bool {
    let text = text.to_lowercase();
    let term = term.trim().to_lowercase();
    if term.is_empty() {
        return false;
    }
    let is_word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let mut from = 0;
    while let Some(pos) = text[from..].find(&term) {
        let start = from + pos;
        let end = start + term.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        // Only require a boundary on the sides where the term itself starts/ends with a word char.
        let left_ok = !term.chars().next().is_some_and(char::is_alphanumeric) || !is_word(before);
        let right_ok = !term.chars().next_back().is_some_and(char::is_alphanumeric) || !is_word(after);
        if left_ok && right_ok {
            return true;
        }
        from = start + term.chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// Goal ids whose terms are mentioned in a commit's title or body.
pub struct GoalTermMatcher {
    entries: Vec<(String, Vec<String>)>,
}

impl GoalTermMatcher {
    pub fn goals_for(&self, title: &str, body: &str) -> Vec<String> {
        self.entries
            .iter()
            .filter(|(_, terms)| terms.iter().any(|t| mentions_term(title, t) || mentions_term(body, t)))
            .map(|(id, _)| id.clone())
            .collect()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

#[derive(Debug, Deserialize)]
struct LinkRow {
    #[serde(rename = "in")]
    from: Thing,
    #[serde(rename = "out")]
    to:   Thing,
    #[serde(default)]
    in_type:   Option<String>,
    #[serde(default)]
    in_status: Option<String>,
}

/// One row of `activity_goal`.
#[derive(Debug, Deserialize)]
struct GoalLinkRow {
    goal_id:     String,
    sha:         String,
    #[serde(default)]
    person_id:   Option<String>,
    occurred_at: SurrealDatetime,
    #[serde(default)]
    kind:        String,
}

/// A commit with the goals it is linked to.
#[derive(Debug)]
struct EventLinkRow {
    goal_ids:    Vec<String>,
    person_id:   Option<String>,
    occurred_at: SurrealDatetime,
    kind:        String,
}

/// Groups link rows per commit, so a commit linked to two sub-goals counts once for the parent.
fn events_from_links(rows: Vec<GoalLinkRow>) -> Vec<EventLinkRow> {
    let mut by_sha: HashMap<String, EventLinkRow> = HashMap::new();
    for r in rows {
        by_sha.entry(r.sha)
            .or_insert_with(|| EventLinkRow {
                goal_ids: Vec::new(), person_id: r.person_id, occurred_at: r.occurred_at, kind: r.kind,
            })
            .goal_ids.push(r.goal_id);
    }
    by_sha.into_values().collect()
}

/// A commit as needed to (re)compute its goal links.
#[derive(Debug, Clone, Deserialize, Serialize)]
struct CommitForLink {
    sha:         String,
    #[serde(default)]
    title:       String,
    #[serde(default)]
    body:        String,
    #[serde(default)]
    person_id:   Option<String>,
    occurred_at: SurrealDatetime,
    kind:        String,
}

impl CommitForLink {
    fn mentions_any(&self, terms: &[String]) -> bool {
        terms.iter().any(|t| mentions_term(&self.title, t) || mentions_term(&self.body, t))
    }
}

pub struct GoalStore {
    db:        SurrealDb,
    knowledge: KnowledgeStore,
}

impl GoalStore {
    pub fn new(db: SurrealDb, knowledge: KnowledgeStore) -> Self {
        Self { db, knowledge }
    }

    async fn raw_goals(&self, user_id: &str, project_id: &str) -> Result<Vec<RawGoal>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * OMIT embedding FROM knowledge_node
                 WHERE user_id = $uid AND project_id = $pid AND node_type = 'goal' AND status != 'archived'",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("goal list failed", e))?;
        let rows: Vec<GoalRow> = res.take(0).map_err(|e| storage("goal list deserialize", e))?;
        Ok(rows.into_iter().map(RawGoal::from).collect())
    }

    /// Every goal of a project with its computed status, ordered parents-first by position.
    pub async fn list(&self, user_id: &str, project_id: &str) -> Result<Vec<Goal>, MemoryError> {
        let raws = self.raw_goals(user_id, project_id).await?;
        if raws.is_empty() {
            return Ok(Vec::new());
        }
        let things: Vec<Thing> = raws.iter()
            .filter_map(|g| parse_node_uuid(&g.id))
            .map(|u| Thing::from((NODE_TABLE, u.as_str())))
            .collect();

        let mut res = self.db
            .query(
                "SELECT in, out, `in`.node_type AS in_type, `in`.properties.task_status AS in_status
                   FROM links WHERE relation_type IN $rels AND out IN $ids;
                 SELECT goal_id, sha, person_id, occurred_at, kind FROM activity_goal
                   WHERE project_id = $pid AND user_id = $uid;",
            )
            .bind(("rels", vec![CONTRIBUTES_TO.to_string(), MAINTAINS.to_string()]))
            .bind(("ids", things))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("goal links failed", e))?;
        let links: Vec<LinkRow> = res.take(0).map_err(|e| storage("goal links deserialize", e))?;
        let link_rows: Vec<GoalLinkRow> = res.take(1).map_err(|e| storage("goal activity deserialize", e))?;
        Ok(compute_goals(&raws, &links, &events_from_links(link_rows), chrono::Utc::now()))
    }

    pub async fn get(&self, user_id: &str, goal_id: &str) -> Result<Option<Goal>, MemoryError> {
        let Some(uuid) = parse_node_uuid(goal_id) else { return Ok(None) };
        let mut res = self.db
            .query("SELECT VALUE project_id FROM type::thing($tb, $id) WHERE user_id = $uid AND node_type = 'goal'")
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid.clone()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("goal get failed", e))?;
        let pids: Vec<Option<String>> = res.take(0).map_err(|e| storage("goal get deserialize", e))?;
        let Some(Some(project_id)) = pids.into_iter().next() else { return Ok(None) };
        let id = format!("{NODE_TABLE}:{uuid}");
        Ok(self.list(user_id, &project_id).await?.into_iter().find(|g| g.id == id))
    }

    /// Resolves a goal reference (id, or title — case-insensitive — within the project).
    pub async fn resolve_ref(&self, user_id: &str, project_id: &str, reference: &str) -> Result<String, MemoryError> {
        let raws = self.raw_goals(user_id, project_id).await?;
        if let Some(id) = canonical_id(reference) {
            if raws.iter().any(|g| g.id == id) {
                return Ok(id);
            }
        }
        let lower = reference.trim().to_lowercase();
        let matches: Vec<&RawGoal> = raws.iter().filter(|g| g.title.to_lowercase() == lower).collect();
        match matches.as_slice() {
            [one] => Ok(one.id.clone()),
            [] => Err(invalid(format!("unknown goal '{reference}' in this project"))),
            many => Err(invalid(format!(
                "goal '{reference}' is ambiguous: {}",
                many.iter().map(|g| g.id.as_str()).collect::<Vec<_>>().join(", ")
            ))),
        }
    }

    /// Fails unless `parent` is a goal of the same project and making it the parent of
    /// `child` (when given) creates no cycle and stays within `MAX_GOAL_DEPTH`.
    fn validate_parent(raws: &[RawGoal], parent: &str, child: Option<&str>) -> Result<(), MemoryError> {
        let by_id: HashMap<&str, &RawGoal> = raws.iter().map(|g| (g.id.as_str(), g)).collect();
        if !by_id.contains_key(parent) {
            return Err(invalid("the parent must be a goal of the same project"));
        }
        let mut depth = 1;
        let mut cursor = Some(parent.to_string());
        while let Some(id) = cursor {
            if Some(id.as_str()) == child {
                return Err(invalid("a goal cannot be nested inside itself or one of its sub-goals"));
            }
            depth += 1;
            if depth > MAX_GOAL_DEPTH {
                return Err(invalid(format!("goals can be nested at most {MAX_GOAL_DEPTH} levels")));
            }
            cursor = by_id.get(id.as_str()).and_then(|g| g.parent_id.clone());
        }
        Ok(())
    }

    pub async fn create(&self, input: NewGoal) -> Result<Goal, MemoryError> {
        let title = clean_title(&input.title)?;
        let description = input.description.unwrap_or_default();
        if description.len() > MAX_GOAL_DESCRIPTION_LEN {
            return Err(invalid(format!("goal description exceeds {MAX_GOAL_DESCRIPTION_LEN} characters")));
        }
        let terms = clean_terms(&input.terms)?;
        let due_date = input.due_date.as_deref().map(clean_due_date).transpose()?;

        let raws = self.raw_goals(&input.user_id, &input.project_id).await?;
        if raws.len() >= MAX_GOALS_PER_PROJECT {
            return Err(invalid(format!("goal quota reached ({MAX_GOALS_PER_PROJECT}/project)")));
        }
        let parent_id = match input.parent_id.as_deref() {
            Some(raw) => {
                let id = canonical_id(raw).ok_or_else(|| invalid(format!("invalid parent goal id '{raw}'")))?;
                Self::validate_parent(&raws, &id, None)?;
                Some(id)
            }
            None => None,
        };
        let siblings = raws.iter().filter(|g| g.parent_id == parent_id).count();
        let position = input.position.unwrap_or_else(|| i64::try_from(siblings).unwrap_or(i64::MAX));

        let mut properties = serde_json::json!({ "position": position, "terms": terms });
        if let Some(d) = &due_date { properties["due_date"] = serde_json::json!(d); }
        if let Some(s) = input.source.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            properties["source"] = serde_json::json!(s);
        }

        let node = self.knowledge.create_node(NewKnowledgeNode {
            title,
            content: description,
            node_type: NodeType::Goal,
            tags: Vec::new(),
            aliases: Vec::new(),
            properties,
            embedding: None,
            user_id: input.user_id.clone(),
            project_id: Some(input.project_id.clone()),
            parent_id,
            module_ids: Vec::new(),
            author_id: None,
            created_by: input.created_by,
            created_by_name: input.created_by_name,
            agent_context: None,
        }).await?;

        if !terms.is_empty() {
            self.relink_by_terms(&input.user_id, &input.project_id, &node.id, &terms).await?;
        }
        self.get(&input.user_id, &node.id).await?
            .ok_or_else(|| MemoryError::Storage("goal create returned no row".into()))
    }

    pub async fn update(&self, user_id: &str, goal_id: &str, patch: GoalPatch) -> Result<Option<Goal>, MemoryError> {
        let Some(current) = self.get(user_id, goal_id).await? else { return Ok(None) };
        let raws = self.raw_goals(user_id, &current.project_id).await?;

        let title = patch.title.as_deref().map(clean_title).transpose()?;
        if let Some(d) = &patch.description {
            if d.len() > MAX_GOAL_DESCRIPTION_LEN {
                return Err(invalid(format!("goal description exceeds {MAX_GOAL_DESCRIPTION_LEN} characters")));
            }
        }
        let parent_id = match &patch.parent_id {
            Some(Some(raw)) => {
                let id = canonical_id(raw).ok_or_else(|| invalid(format!("invalid parent goal id '{raw}'")))?;
                Self::validate_parent(&raws, &id, Some(&current.id))?;
                Some(Some(id))
            }
            Some(None) => Some(None),
            None => None,
        };

        let raw = raws.iter().find(|g| g.id == current.id)
            .ok_or_else(|| MemoryError::NotFound(format!("goal '{goal_id}'")))?;
        let mut props = raw.props_json();
        let new_terms = patch.terms.as_deref().map(clean_terms).transpose()?;
        if let Some(t) = &new_terms { props["terms"] = serde_json::json!(t); }
        if let Some(p) = patch.position { props["position"] = serde_json::json!(p); }
        match &patch.status_override {
            Some(Some(s)) => props["status_override"] = serde_json::json!(s.as_str()),
            Some(None) => { props["status_override"] = serde_json::Value::Null; }
            None => {}
        }
        match &patch.due_date {
            Some(Some(d)) => props["due_date"] = serde_json::json!(clean_due_date(d)?),
            Some(None) => { props["due_date"] = serde_json::Value::Null; }
            None => {}
        }

        self.knowledge.update_node(&current.id, NodePatch {
            title,
            content: patch.description,
            properties: Some(props),
            ..Default::default()
        }).await?;
        if let Some(parent) = parent_id {
            let uuid = parse_node_uuid(&current.id).ok_or_else(|| invalid("invalid goal id"))?;
            self.db
                .query("UPDATE type::thing($tb, $id) SET parent_id = $parent RETURN NONE")
                .bind(("tb", NODE_TABLE))
                .bind(("id", uuid))
                .bind(("parent", parent.map_or(serde_json::Value::Null, serde_json::Value::String)))
                .await
                .and_then(surrealdb::Response::check)
                .map_err(|e| storage("goal reparent failed", e))?;
        }
        if let Some(terms) = &new_terms {
            self.relink_by_terms(user_id, &current.project_id, &current.id, terms).await?;
        }
        self.get(user_id, &current.id).await
    }

    /// Deletes a goal: its sub-goals move up to its parent, commits and links to it are
    /// removed. The work itself (commits, tasks, notes) is untouched.
    pub async fn delete(&self, user_id: &str, goal_id: &str) -> Result<bool, MemoryError> {
        let Some(goal) = self.get(user_id, goal_id).await? else { return Ok(false) };
        let uuid = parse_node_uuid(&goal.id).ok_or_else(|| invalid("invalid goal id"))?;
        self.db
            .query(
                "UPDATE knowledge_node SET parent_id = $parent
                   WHERE user_id = $uid AND node_type = 'goal' AND parent_id = $gid RETURN NONE;
                 DELETE activity_goal WHERE goal_id = $gid AND project_id = $pid AND user_id = $uid;
                 DELETE FROM links WHERE in = type::thing($tb, $id) OR out = type::thing($tb, $id);
                 DELETE type::thing($tb, $id);",
            )
            .bind(("parent", goal.parent_id.clone().map_or(serde_json::Value::Null, serde_json::Value::String)))
            .bind(("uid", user_id.to_string()))
            .bind(("gid", goal.id.clone()))
            .bind(("pid", goal.project_id.clone()))
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("goal delete failed", e))?;
        Ok(true)
    }

    /// Links commits (by sha, or a unique prefix of at least 7 chars) to a goal explicitly.
    /// Returns how many commits were linked.
    pub async fn link_activity(
        &self,
        user_id:    &str,
        goal_id:    &str,
        shas:       &[String],
        unlink:     bool,
    ) -> Result<usize, MemoryError> {
        const MIN_SHA_PREFIX: usize = 7;
        let goal = self.get(user_id, goal_id).await?
            .ok_or_else(|| MemoryError::NotFound(format!("goal '{goal_id}'")))?;
        let prefixes: Vec<String> = shas.iter()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| s.len() >= MIN_SHA_PREFIX && s.chars().all(|c| c.is_ascii_hexdigit()))
            .collect();
        if prefixes.is_empty() {
            return Err(invalid(format!("give commit shas (at least {MIN_SHA_PREFIX} hex characters)")));
        }
        let mut res = self.db
            .query(
                "SELECT sha, title, body ?? '' AS body, person_id, occurred_at, kind FROM activity_event
                   WHERE user_id = $uid AND project_id = $pid
                     AND array::any($prefixes, |$p| string::starts_with(sha, $p))",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", goal.project_id.clone()))
            .bind(("prefixes", prefixes))
            .await
            .map_err(|e| storage("goal link activity failed", e))?;
        let commits: Vec<CommitForLink> = res.take(0).map_err(|e| storage("goal link activity deserialize", e))?;
        if commits.is_empty() {
            return Ok(0);
        }

        if unlink {
            // Removes the explicit link; a commit that mentions the goal's terms stays linked
            // automatically (change the terms to stop that).
            let shas: Vec<String> = commits.iter().map(|c| c.sha.clone()).collect();
            self.db
                .query("DELETE activity_goal WHERE goal_id = $gid AND project_id = $pid AND user_id = $uid AND sha IN $shas")
                .bind(("gid", goal.id.clone()))
                .bind(("pid", goal.project_id.clone()))
                .bind(("uid", user_id.to_string()))
                .bind(("shas", shas))
                .await
                .and_then(surrealdb::Response::check)
                .map_err(|e| storage("goal unlink activity failed", e))?;
            let still: Vec<CommitForLink> = commits.iter().filter(|c| c.mentions_any(&goal.terms)).cloned().collect();
            self.write_links(user_id, &goal.project_id, &goal.id, &still, false).await?;
        } else {
            self.write_links(user_id, &goal.project_id, &goal.id, &commits, true).await?;
        }
        Ok(commits.len())
    }

    /// Creates (or refreshes) links between a goal and commits. An existing explicit link
    /// stays explicit when written again as automatic.
    async fn write_links(
        &self,
        user_id:    &str,
        project_id: &str,
        goal_id:    &str,
        commits:    &[CommitForLink],
        manual:     bool,
    ) -> Result<(), MemoryError> {
        for chunk in commits.chunks(250) {
            self.db
                .query(
                    "FOR $c IN $rows {
                        UPSERT type::thing('activity_goal', [$pid, $gid, $c.sha]) SET
                            user_id = $uid, project_id = $pid, goal_id = $gid, sha = $c.sha,
                            person_id = $c.person_id, occurred_at = <datetime> $c.occurred_at,
                            kind = $c.kind, manual = $manual OR (manual ?? false)
                            RETURN NONE;
                     };",
                )
                .bind(("rows", chunk.to_vec()))
                .bind(("uid", user_id.to_string()))
                .bind(("pid", project_id.to_string()))
                .bind(("gid", goal_id.to_string()))
                .bind(("manual", manual))
                .await
                .and_then(surrealdb::Response::check)
                .map_err(|e| storage("goal link write failed", e))?;
        }
        Ok(())
    }

    /// Matcher for new commits of a project (used by the git importer).
    pub async fn term_matcher(&self, user_id: &str, project_id: &str) -> Result<GoalTermMatcher, MemoryError> {
        let entries = self.raw_goals(user_id, project_id).await?
            .into_iter()
            .filter(|g| !g.props.terms.is_empty())
            .map(|g| (g.id, g.props.terms))
            .collect();
        Ok(GoalTermMatcher { entries })
    }

    /// Rewrites a goal's automatic commit links after its terms changed. Explicit links stay.
    async fn relink_by_terms(&self, user_id: &str, project_id: &str, goal_id: &str, terms: &[String]) -> Result<(), MemoryError> {
        let matched: Vec<CommitForLink> = if terms.is_empty() {
            Vec::new()
        } else {
            let mut res = self.db
                .query(
                    "SELECT sha, title, body ?? '' AS body, person_id, occurred_at, kind FROM activity_event
                       WHERE user_id = $uid AND project_id = $pid",
                )
                .bind(("uid", user_id.to_string()))
                .bind(("pid", project_id.to_string()))
                .await
                .map_err(|e| storage("goal relink read failed", e))?;
            let all: Vec<CommitForLink> = res.take(0).map_err(|e| storage("goal relink deserialize", e))?;
            all.into_iter().filter(|c| c.mentions_any(terms)).collect()
        };
        self.db
            .query(
                "DELETE activity_goal WHERE goal_id = $gid AND project_id = $pid AND user_id = $uid
                   AND manual = false AND sha NOTINSIDE $keep",
            )
            .bind(("gid", goal_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .bind(("keep", matched.iter().map(|c| c.sha.clone()).collect::<Vec<_>>()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("goal relink delete failed", e))?;
        self.write_links(user_id, project_id, goal_id, &matched, false).await
    }
}

impl RawGoal {
    fn props_json(&self) -> serde_json::Value {
        serde_json::json!({
            "status_override": self.props.status_override,
            "position": self.props.position,
            "terms": self.props.terms,
            "due_date": self.props.due_date,
            "source": self.props.source,
        })
    }
}

/// Pure status computation (unit-tested without a database).
fn compute_goals(
    raws:   &[RawGoal],
    links:  &[LinkRow],
    events: &[EventLinkRow],
    now:    chrono::DateTime<chrono::Utc>,
) -> Vec<Goal> {
    let stale_cutoff = now - chrono::Duration::days(STALE_AFTER_DAYS);
    let overlap_cutoff = now - chrono::Duration::days(OVERLAP_WINDOW_DAYS);

    // Direct facts per goal.
    let mut owners: HashMap<String, Vec<String>> = HashMap::new();
    let mut tasks: HashMap<String, TaskCounts> = HashMap::new();
    let mut other_work: HashSet<String> = HashSet::new();
    for l in links {
        let goal = node_id_string(&l.to);
        let from = node_id_string(&l.from);
        match l.in_type.as_deref() {
            Some("person") => owners.entry(goal).or_default().push(from),
            Some("task") => {
                let c = tasks.entry(goal).or_default();
                match l.in_status.as_deref() {
                    Some("done") => c.done += 1,
                    Some("doing") => c.doing += 1,
                    _ => c.todo += 1,
                }
            }
            _ => { other_work.insert(goal); }
        }
    }

    // Children map and the set of each goal's descendants (activity rolls up).
    let children: HashMap<String, Vec<String>> = raws.iter().fold(HashMap::new(), |mut m, g| {
        if let Some(p) = &g.parent_id { m.entry(p.clone()).or_default().push(g.id.clone()); }
        m
    });
    let subtree = |root: &str| -> HashSet<String> {
        let mut out = HashSet::from([root.to_string()]);
        let mut stack = vec![root.to_string()];
        while let Some(id) = stack.pop() {
            for c in children.get(&id).into_iter().flatten() {
                if out.insert(c.clone()) { stack.push(c.clone()); }
            }
        }
        out
    };

    // Computed in dependency order: children before parents.
    let mut computed: HashMap<String, Goal> = HashMap::new();
    let mut order: Vec<&RawGoal> = raws.iter().collect();
    let depth = |g: &RawGoal| {
        let mut d = 0;
        let mut cur = g.parent_id.clone();
        while let Some(p) = cur { d += 1; cur = raws.iter().find(|r| r.id == p).and_then(|r| r.parent_id.clone()); if d > MAX_GOAL_DEPTH { break; } }
        d
    };
    order.sort_by_key(|g| std::cmp::Reverse(depth(g)));

    for g in order {
        let ActivitySummary { commits, last, contributors, recent_people } =
            summarize_activity(&g.id, &subtree(&g.id), events, overlap_cutoff);

        let task_counts = tasks.get(&g.id).cloned().unwrap_or_default();
        let kids: Vec<&Goal> = children.get(&g.id).into_iter().flatten().filter_map(|c| computed.get(c)).collect();
        let live_kids: Vec<&&Goal> = kids.iter().filter(|k| k.status != GoalStatus::Dropped).collect();

        let computed_status = if !live_kids.is_empty() {
            if live_kids.iter().all(|k| k.status == GoalStatus::Done) {
                GoalStatus::Done
            } else if live_kids.iter().any(|k| matches!(k.status, GoalStatus::InProgress | GoalStatus::Done | GoalStatus::Blocked))
                || commits > 0 || task_counts.doing + task_counts.done > 0 {
                GoalStatus::InProgress
            } else {
                GoalStatus::Todo
            }
        } else if task_counts.done > 0 && task_counts.todo == 0 && task_counts.doing == 0 {
            GoalStatus::Done
        } else if commits > 0 || task_counts.doing + task_counts.done > 0 || other_work.contains(&g.id) {
            GoalStatus::InProgress
        } else {
            GoalStatus::Todo
        };
        let status_override = g.props.status_override.as_deref().and_then(GoalStatus::parse);
        let status = status_override.unwrap_or(computed_status);

        computed.insert(g.id.clone(), Goal {
            id: g.id.clone(),
            project_id: g.project_id.clone(),
            parent_id: g.parent_id.clone(),
            title: g.title.clone(),
            description: g.description.clone(),
            status,
            status_override,
            position: g.props.position,
            terms: g.props.terms.clone(),
            due_date: g.props.due_date.clone(),
            owner_ids: owners.get(&g.id).cloned().unwrap_or_default(),
            contributor_ids: contributors,
            commits,
            last_activity_at: last.map(|l| l.to_rfc3339()),
            tasks: task_counts,
            stalled: status == GoalStatus::InProgress && last.is_some_and(|l| l < stale_cutoff),
            overlap: recent_people.len() >= 2,
            source: g.props.source.clone(),
            created_by: g.created_by.clone(),
            created_by_name: g.created_by_name.clone(),
            created_at: g.created_at.clone(),
        });
    }

    order_as_tree(computed.into_values().collect())
}

struct ActivitySummary {
    commits:       usize,
    last:          Option<chrono::DateTime<chrono::Utc>>,
    /// Person ids, most recent first.
    contributors:  Vec<String>,
    /// People with commits on the goal itself (not its sub-goals) since `overlap_cutoff`.
    recent_people: HashSet<String>,
}

fn summarize_activity(
    goal_id:        &str,
    scope:          &HashSet<String>,
    events:         &[EventLinkRow],
    overlap_cutoff: chrono::DateTime<chrono::Utc>,
) -> ActivitySummary {
    let mut commits = 0;
    let mut last: Option<chrono::DateTime<chrono::Utc>> = None;
    let mut contributors: Vec<(String, chrono::DateTime<chrono::Utc>)> = Vec::new();
    let mut recent_people = HashSet::new();
    // Merges integrate someone else's work: they neither count as commits on the goal nor
    // make the person who merged a contributor (that produced false overlap alerts).
    for e in events.iter().filter(|e| e.kind != crate::activity_store::ACTIVITY_KIND_MERGE
        && e.goal_ids.iter().any(|id| scope.contains(id)))
    {
        commits += 1;
        let at = e.occurred_at.0;
        last = Some(last.map_or(at, |l| l.max(at)));
        if let Some(p) = &e.person_id {
            match contributors.iter_mut().find(|(id, _)| id == p) {
                Some((_, t)) => *t = (*t).max(at),
                None => contributors.push((p.clone(), at)),
            }
            if at >= overlap_cutoff && e.goal_ids.iter().any(|id| id == goal_id) {
                recent_people.insert(p.clone());
            }
        }
    }
    contributors.sort_by_key(|c| std::cmp::Reverse(c.1));
    ActivitySummary { commits, last, contributors: contributors.into_iter().map(|(p, _)| p).collect(), recent_people }
}

/// Parents first, siblings by position then title. Goals whose parent vanished come last.
fn order_as_tree(mut goals: Vec<Goal>) -> Vec<Goal> {
    fn push_tree(parent: Option<&str>, all: &[Goal], out: &mut Vec<Goal>) {
        for g in all.iter().filter(|g| g.parent_id.as_deref() == parent) {
            out.push(g.clone());
            push_tree(Some(&g.id), all, out);
        }
    }
    goals.sort_by_key(|g| (g.position, g.title.to_lowercase()));
    let mut ordered = Vec::with_capacity(goals.len());
    push_tree(None, &goals, &mut ordered);
    for g in &goals {
        if !ordered.iter().any(|o| o.id == g.id) {
            ordered.push(g.clone());
        }
    }
    ordered
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity_store::{ActivityStore, NewActivityEvent};
    use crate::knowledge_store::RelationType;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "u";
    const PID: &str = "p1";

    #[test]
    fn terms_match_on_word_boundaries_case_insensitively() {
        assert!(mentions_term("feat: Fase 3, punto 6 (Ponderado)", "punto 6"));
        assert!(!mentions_term("feat: punto 60", "punto 6"));
        assert!(mentions_term("F3-T8 auditoría", "f3-t8"));
        assert!(!mentions_term("superPonderadoX", "ponderado"));
        assert!(mentions_term("puntaje PONDERADO listo", "ponderado"));
        assert!(mentions_term("ñandú y punto 6.", "punto 6"));
    }

    struct F {
        _dir:     TempDir,
        goals:    GoalStore,
        activity: ActivityStore,
        knowledge: KnowledgeStore,
    }

    async fn fixture() -> F {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        let knowledge = KnowledgeStore::new(db.clone());
        F { _dir: dir, goals: GoalStore::new(db.clone(), knowledge.clone()), activity: ActivityStore::new(db), knowledge }
    }

    fn goal(title: &str, parent: Option<&str>, terms: &[&str]) -> NewGoal {
        NewGoal {
            user_id: UID.into(), project_id: PID.into(), parent_id: parent.map(Into::into),
            title: title.into(), description: None, terms: terms.iter().map(|t| (*t).to_string()).collect(),
            position: None, due_date: None, source: None, created_by: None, created_by_name: None,
        }
    }

    fn commit(sha: &str, title: &str, person: &str, days_ago: i64) -> NewActivityEvent {
        NewActivityEvent {
            sha: sha.into(), kind: "commit".into(), author_name: person.into(), author_email: format!("{person}@x.io"),
            person_id: Some(person.into()),
            occurred_at: (chrono::Utc::now() - chrono::Duration::days(days_ago)).to_rfc3339(),
            title: title.into(), body: String::new(), files: vec![], files_total: 0, module_ids: vec![],
            goal_ids: vec![],
        }
    }

    #[tokio::test]
    async fn terms_link_commits_and_status_rolls_up() {
        let f = fixture().await;
        f.activity.upsert_events(UID, PID, &[
            commit("a1a1a1a1", "feat: tope de OT (Fase 3, punto 3)", "nahiara", 1),
            commit("b2b2b2b2", "feat: Ponderado listo", "jorge", 2),
            commit("c3c3c3c3", "wip: Ponderado propio", "nahiara", 1),
            commit("d4d4d4d4", "chore: otra cosa", "jorge", 1),
        ]).await.unwrap();

        let phase = f.goals.create(goal("Fase 3", None, &[])).await.unwrap();
        let p3 = f.goals.create(goal("Tope de OT", Some(&phase.id), &["punto 3"])).await.unwrap();
        let p6 = f.goals.create(goal("Ponderado", Some(&phase.id), &["Ponderado"])).await.unwrap();
        let p7 = f.goals.create(goal("Punto 7", Some(&phase.id), &[])).await.unwrap();

        let all = f.goals.list(UID, PID).await.unwrap();
        let by = |id: &str| all.iter().find(|g| g.id == id).unwrap().clone();
        assert_eq!(all[0].id, phase.id, "parents first");
        assert_eq!(by(&p3.id).status, GoalStatus::InProgress);
        assert_eq!(by(&p3.id).commits, 1);
        assert_eq!(by(&p7.id).status, GoalStatus::Todo);
        assert!(by(&p6.id).overlap, "two people committed to the weighted score");
        assert!(!by(&p3.id).overlap);
        assert_eq!(by(&phase.id).status, GoalStatus::InProgress);
        assert_eq!(by(&phase.id).commits, 3, "activity rolls up to the parent");

        // Explicit override, and the phase completes when every live child is done.
        for id in [&p3.id, &p6.id] {
            f.goals.update(UID, id, GoalPatch { status_override: Some(Some(GoalStatus::Done)), ..Default::default() }).await.unwrap();
        }
        f.goals.update(UID, &p7.id, GoalPatch { status_override: Some(Some(GoalStatus::Dropped)), ..Default::default() }).await.unwrap();
        let phase_now = f.goals.get(UID, &phase.id).await.unwrap().unwrap();
        assert_eq!(phase_now.status, GoalStatus::Done, "dropped children don't block completion");
    }

    #[tokio::test]
    async fn merging_someone_elses_branch_is_not_working_on_the_goal() {
        let f = fixture().await;
        let mut merge = commit("m1m1m1m1", "Merge branch feat/auditoria-automatica", "nahiara", 1);
        merge.kind = crate::activity_store::ACTIVITY_KIND_MERGE.into();
        f.activity.upsert_events(UID, PID, &[commit("j1j1j1j1", "feat: auditoria-automatica camera", "jorge", 1), merge]).await.unwrap();
        let g = f.goals.create(goal("Auditoría", None, &["auditoria-automatica"])).await.unwrap();
        let g = f.goals.get(UID, &g.id).await.unwrap().unwrap();
        assert_eq!(g.commits, 1);
        assert_eq!(g.contributor_ids, vec!["jorge".to_string()]);
        assert!(!g.overlap);
    }

    #[tokio::test]
    async fn goal_links_drive_the_activity_filters_and_follow_person_merges() {
        use crate::activity_store::ActivityFilter;
        let f = fixture().await;
        let people = crate::person_store::PersonStore::new(f.goals.db.clone());
        let ana = people.resolve_git_author(UID, "Ana", "ana@x.io").await.unwrap();
        let ana2 = people.resolve_git_author(UID, "Ana Bravo", "abravo@y.io").await.unwrap();
        assert_ne!(ana, ana2);
        let mut c1 = commit("f6f6f6f6", "feat: Ponderado", "x", 1);
        let mut c2 = commit("a7a7a7a7", "chore: otra cosa", "x", 1);
        c1.person_id = Some(ana2.clone());
        c2.person_id = Some(ana2.clone());
        f.activity.upsert_events(UID, PID, &[c1, c2]).await.unwrap();
        let unlinked = f.activity.list(UID, PID, ActivityFilter { unlinked: true, ..Default::default() }).await.unwrap();
        assert_eq!(unlinked.len(), 2);

        let g = f.goals.create(goal("Ponderado", None, &["Ponderado"])).await.unwrap();
        assert_eq!(f.goals.get(UID, &g.id).await.unwrap().unwrap().commits, 1, "existing commit linked by terms");
        let of_goal = f.activity.list(UID, PID, ActivityFilter { goal_id: Some(g.id.clone()), ..Default::default() }).await.unwrap();
        assert_eq!(of_goal.iter().map(|e| e.sha.as_str()).collect::<Vec<_>>(), vec!["f6f6f6f6"]);
        assert_eq!(of_goal[0].goal_ids, vec![g.id.clone()]);
        let unlinked = f.activity.list(UID, PID, ActivityFilter { unlinked: true, ..Default::default() }).await.unwrap();
        assert_eq!(unlinked.iter().map(|e| e.sha.as_str()).collect::<Vec<_>>(), vec!["a7a7a7a7"]);

        // Merging people re-points imported commits and their goal links.
        people.merge(UID, &ana2, &ana).await.unwrap();
        assert_eq!(f.goals.get(UID, &g.id).await.unwrap().unwrap().contributor_ids, vec![ana.clone()]);
        let all = f.activity.list(UID, PID, ActivityFilter::default()).await.unwrap();
        assert!(all.iter().all(|e| e.person_id.as_deref() == Some(ana.as_str())));

        // Deleting the goal removes its links, not the commits.
        f.goals.delete(UID, &g.id).await.unwrap();
        let unlinked = f.activity.list(UID, PID, ActivityFilter { unlinked: true, ..Default::default() }).await.unwrap();
        assert_eq!(unlinked.len(), 2);
    }

    #[tokio::test]
    async fn explicit_links_survive_term_changes_and_unlink_works() {
        let f = fixture().await;
        f.activity.upsert_events(UID, PID, &[commit("e5e5e5e5e5", "refactor sin pistas", "joaquin", 1)]).await.unwrap();
        let g = f.goals.create(goal("Embudo", None, &["embudo"])).await.unwrap();
        assert_eq!(f.goals.get(UID, &g.id).await.unwrap().unwrap().commits, 0);

        assert_eq!(f.goals.link_activity(UID, &g.id, &["e5e5e5e".into()], false).await.unwrap(), 1);
        f.goals.update(UID, &g.id, GoalPatch { terms: Some(vec!["otra cosa".into()]), ..Default::default() }).await.unwrap();
        assert_eq!(f.goals.get(UID, &g.id).await.unwrap().unwrap().commits, 1, "manual link kept");

        // A re-import of the same commit keeps the explicit link.
        f.activity.upsert_events(UID, PID, &[commit("e5e5e5e5e5", "refactor sin pistas", "joaquin", 1)]).await.unwrap();
        assert_eq!(f.goals.get(UID, &g.id).await.unwrap().unwrap().commits, 1, "re-import keeps explicit links");

        f.goals.link_activity(UID, &g.id, &["e5e5e5e".into()], true).await.unwrap();
        assert_eq!(f.goals.get(UID, &g.id).await.unwrap().unwrap().commits, 0);
        assert!(f.goals.link_activity(UID, &g.id, &["xyz".into()], false).await.is_err());
    }

    #[tokio::test]
    async fn tasks_owners_nesting_rules_and_delete() {
        let f = fixture().await;
        let root = f.goals.create(goal("Lanzamiento", None, &[])).await.unwrap();
        let child = f.goals.create(goal("Login", Some(&root.id), &[])).await.unwrap();
        assert!(f.goals.update(UID, &root.id, GoalPatch { parent_id: Some(Some(child.id.clone())), ..Default::default() }).await.is_err(), "no cycles");
        assert!(f.goals.create(goal("X", Some("knowledge_node:00000000-0000-0000-0000-000000000000"), &[])).await.is_err());

        // A done task makes the leaf done; a person maintaining it is its owner.
        let task = f.knowledge.create_node(NewKnowledgeNode {
            title: "t".into(), content: String::new(), node_type: NodeType::Task, tags: vec![], aliases: vec![],
            properties: serde_json::json!({ "task_status": "done" }), embedding: None, user_id: UID.into(),
            project_id: Some(PID.into()), parent_id: None, module_ids: vec![], author_id: None,
            created_by: None, created_by_name: None, agent_context: None,
        }).await.unwrap();
        f.knowledge.create_link(&task.id, &child.id, RelationType::ContributesTo, None).await.unwrap();
        let person = f.knowledge.create_node(NewKnowledgeNode {
            title: "Ana".into(), content: String::new(), node_type: NodeType::Person, tags: vec![], aliases: vec![],
            properties: serde_json::json!({}), embedding: None, user_id: UID.into(), project_id: None, parent_id: None,
            module_ids: vec![], author_id: None, created_by: None, created_by_name: None, agent_context: None,
        }).await.unwrap();
        f.knowledge.create_link(&person.id, &child.id, RelationType::Maintains, None).await.unwrap();

        let c = f.goals.get(UID, &child.id).await.unwrap().unwrap();
        assert_eq!(c.tasks, TaskCounts { todo: 0, doing: 0, done: 1 });
        assert_eq!(c.status, GoalStatus::Done);
        assert_eq!(c.owner_ids, vec![person.id.clone()]);
        assert_eq!(f.goals.get(UID, &root.id).await.unwrap().unwrap().status, GoalStatus::Done);
        assert_eq!(f.goals.resolve_ref(UID, PID, "login").await.unwrap(), child.id);

        // Deleting the parent moves the child up.
        assert!(f.goals.delete(UID, &root.id).await.unwrap());
        assert_eq!(f.goals.get(UID, &child.id).await.unwrap().unwrap().parent_id, None);
    }
}
