// The project's history, for the History widget: what happened, in the order it happened.
//
//   GET /api/v1/projects/{id}/timeline           dated entities and commits (grouped by person
//                                                and day), newest first, one page at a time
//   GET /api/v1/projects/{id}/timeline/summary   per week: commits and saved things by kind; undated entities;
//                                                what waits for someone
//   GET /api/v1/thread?ref=entity:<id>           everything connected to one thing (or to
//   GET /api/v1/thread?shas=<sha>,<sha>          a group of commits), up to three hops
//   GET /api/v1/entities/{id}/connections        one entity and what it connects to
//   GET /api/v1/entities/{id}/graph              its neighbourhood as nodes and edges (graph.rs)
//   GET /api/v1/entities/{id}/detail             what else it is: its own fields, a person's emails,
//                                                a component's folders, the latest commits of either
//   GET /api/v1/entities/{id}/content            its full text, which no other route carries
//   GET /api/v1/projects/{id}/entities?q=&kind=  search any entity (people, components, lessons...) to
//                                                open it; with no text, the latest changed
//
// The timeline orders by when a fact happened (`occurred_at`), never by when it was saved;
// entities with no date are listed apart by the summary. People, components and lessons are not
// events: they appear through their links. Read-only; the app refreshes it when the canvas
// channel says the memory or the activity changed.
//
// Paging: `before` is an exclusive upper bound on the instant. Each page reads the entities
// and the commits separately, newest first, each with its own page size, and keeps only what is
// newer than the older of the two streams' last items (so neither stream skips anything between
// pages). When more facts than a page holds share one instant (a bulk import of dated facts),
// that instant is read whole before moving on.
//
// Responses leave out what the widget never shows (the full text of an entity).

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

use elodyne_memory::activity_store::{MAX_ACTIVITY_LIMIT, MIN_SHA_PREFIX};
use elodyne_memory::entity_store::{MAX_KIND_TIMES, MAX_TIMELINE_LIMIT};
use elodyne_memory::{ActivityEvent, ActivityFilter, Attention, Entity, MemoryError, Relation, RootRole, TimelineFilter};

use crate::state::AppState;

/// Kinds that end a thread walk: everything touches them. (The graph's node shapes mirror this in `graph/shapes.ts`.)
pub(crate) const HUB_KINDS: [&str; 2] = ["person", "component"];
/// The pseudo-kind that asks for commits.
const COMMITS: &str = "commits";
const ENTITY_PAGE: usize = 100;
const COMMIT_PAGE: usize = 400;
const THREAD_DEPTH: usize = 3;
const MAX_THREAD: usize = 400;
/// Commits accepted to start a thread from.
const MAX_THREAD_SHAS: usize = 50;
/// Connections returned for one entity (a person or a component can have thousands).
const MAX_CONNECTIONS: usize = 200;
const DEFAULT_WEEKS: i64 = 26;
const UNDATED_LIMIT: usize = 100;

pub(crate) fn error(status: StatusCode, msg: &dyn std::fmt::Display) -> Response {
    (status, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

/// An unexpected failure: the detail goes to the log, not to whoever asked.
pub(crate) fn internal(e: &dyn std::fmt::Display) -> Response {
    tracing::error!(error = %e, "history request failed");
    error(StatusCode::INTERNAL_SERVER_ERROR, &"internal error")
}

pub(crate) fn memory_error(e: &MemoryError) -> Response {
    match e {
        MemoryError::Invalid(_) => error(StatusCode::BAD_REQUEST, e),
        MemoryError::NotFound(_) => error(StatusCode::NOT_FOUND, e),
        _ => internal(e),
    }
}

/// The viewer's offset from UTC in minutes (JavaScript's `-getTimezoneOffset()`), so commits
/// are grouped by the viewer's day.
fn offset(minutes: Option<i32>) -> FixedOffset {
    FixedOffset::east_opt(minutes.unwrap_or(0).clamp(-14 * 60, 14 * 60) * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(0).expect("zero offset"))
}

fn parse_instant(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc))
}

fn local_day(instant: &str, tz: FixedOffset) -> String {
    parse_instant(instant).map_or_else(|| instant.get(..10).unwrap_or(instant).to_string(), |d| {
        d.with_timezone(&tz).date_naive().to_string()
    })
}

pub(crate) fn bare_id(reference: &str) -> Option<&str> {
    reference.strip_prefix("entity:")
}

/// `entity:` and a UUID, as every entity reference is.
fn is_entity_ref(reference: &str) -> bool {
    bare_id(reference).is_some_and(|id| id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-'))
}

/// The sha part of a commit reference: `commit:<sha>` or `commit:<repo>:<sha>`.
fn commit_sha_part(reference: &str) -> Option<&str> {
    let rest = reference.strip_prefix("commit:")?;
    Some(rest.rsplit(':').next().unwrap_or(rest))
}

/// Does a stored commit reference name this (lowercase) sha? Short prefixes name nothing.
fn names_commit(reference: &str, sha: &str) -> bool {
    commit_sha_part(reference).is_some_and(|p| p.len() >= MIN_SHA_PREFIX && sha.starts_with(&p.to_lowercase()))
}

/// What the widget needs of an entity: without its full text.
pub(crate) fn light(mut entity: Entity) -> Entity {
    entity.content = None;
    entity.agent_context = None;
    entity
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct TimelineQuery {
    /// Page cursor: only what happened before it (the previous page's `next_before`).
    pub before: Option<String>,
    /// Comma-separated kinds; `commits` asks for commits. Everything when absent or empty.
    pub kinds:  Option<String>,
    /// Only what this person took part in (entity id).
    pub person: Option<String>,
    /// Text search over entities' titles and summaries and commits' titles.
    pub q:      Option<String>,
    /// Minutes east of UTC.
    pub tz:     Option<i32>,
    /// Only what waits for someone: `new` (needs `since`), `review` or `open`. Commits are not in it.
    pub attention: Option<String>,
    /// RFC 3339 instant: what `attention=new` is counted from.
    pub since:  Option<String>,
}

/// A link from a timeline entity to something else.
#[derive(Debug, Serialize)]
struct Link {
    relation:     String,
    /// `outgoing` when the entity is the subject (a decision `came_from` a meeting).
    direction:    &'static str,
    #[serde(rename = "ref")]
    reference:    String,
    confirmation: String,
    title:        Option<String>,
    kind:         Option<String>,
}

#[derive(Debug, Serialize)]
struct CommitLine {
    sha:         String,
    title:       String,
    occurred_at: String,
    files_total: usize,
}

#[allow(clippy::large_enum_variant)] // built once per page and serialized right away
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Item {
    Entity {
        entity: Entity,
        links:  Vec<Link>,
    },
    /// One person's commits of one day.
    Commits {
        id:          String,
        day:         String,
        occurred_at: String,
        person_id:   Option<String>,
        author:      String,
        components:  Vec<String>,
        commits:     Vec<CommitLine>,
    },
}

impl Item {
    fn occurred_at(&self) -> &str {
        match self {
            Self::Entity { entity, .. } => entity.occurred_at.as_deref().unwrap_or(""),
            Self::Commits { occurred_at, .. } => occurred_at,
        }
    }

    fn id(&self) -> &str {
        match self {
            Self::Entity { entity, .. } => &entity.id,
            Self::Commits { id, .. } => id,
        }
    }
}

/// Where a page stops: the later of the two streams' oldest item, for whichever stream was
/// cut by its page size. Everything newer is complete in both streams.
fn page_cutoff(entities: &[Entity], commits: &[ActivityEvent]) -> Option<DateTime<Utc>> {
    let entity_cut = if entities.len() == ENTITY_PAGE {
        entities.last().and_then(|e| e.occurred_at.as_deref()).and_then(parse_instant)
    } else {
        None
    };
    let commit_cut = if commits.len() == COMMIT_PAGE {
        commits.last().and_then(|c| parse_instant(&c.occurred_at))
    } else {
        None
    };
    match (entity_cut, commit_cut) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    }
}

/// How a page was cut.
#[derive(Debug, PartialEq, Eq)]
enum Cut {
    /// No stream was cut by its page size: this is everything older than `before`.
    Whole,
    /// Only what is newer than the cutoff stays; the next page starts at the cutoff itself
    /// (`before` = one nanosecond after it, which can't skip or repeat a thing: what stays is
    /// strictly newer).
    Partial { next_before: String },
    /// Nothing is newer than the cutoff: a stream is full of facts that share this one instant.
    SameInstant(DateTime<Utc>),
}

fn cut_page(entities: &mut Vec<Entity>, commits: &mut Vec<ActivityEvent>) -> Cut {
    let Some(cutoff) = page_cutoff(entities, commits) else { return Cut::Whole };
    let after = |s: &str| parse_instant(s).is_some_and(|d| d > cutoff);
    let kept = entities.iter().filter(|e| e.occurred_at.as_deref().is_some_and(after)).count()
        + commits.iter().filter(|c| after(&c.occurred_at)).count();
    if kept == 0 {
        return Cut::SameInstant(cutoff);
    }
    entities.retain(|e| e.occurred_at.as_deref().is_some_and(after));
    commits.retain(|c| after(&c.occurred_at));
    Cut::Partial { next_before: (cutoff + Duration::nanoseconds(1)).to_rfc3339() }
}

/// One person's commits of one day become one item, dated by the latest of them.
fn group_commits(
    commits:    Vec<ActivityEvent>,
    tz:         FixedOffset,
    names:      &HashMap<String, String>,
    components: &dyn Fn(&[String]) -> Vec<String>,
) -> Vec<Item> {
    let mut groups: BTreeMap<(String, String), Vec<ActivityEvent>> = BTreeMap::new();
    for c in commits {
        let who = c.person_id.clone().unwrap_or_else(|| c.author_email.to_lowercase());
        groups.entry((local_day(&c.occurred_at, tz), who)).or_default().push(c);
    }
    groups.into_iter().map(|((day, who), mut list)| {
        list.sort_by(|a, b| b.occurred_at.cmp(&a.occurred_at));
        let first = &list[0];
        let author = first.person_id.as_ref().and_then(|p| names.get(p)).cloned()
            .unwrap_or_else(|| first.author_name.clone());
        // The same file is touched by many commits of a day: each path is matched once.
        let files: Vec<String> = list.iter().flat_map(|c| c.files.iter().cloned())
            .collect::<HashSet<_>>().into_iter().collect();
        Item::Commits {
            id: format!("commits:{day}:{who}"),
            day,
            occurred_at: first.occurred_at.clone(),
            person_id: first.person_id.clone(),
            author,
            components: components(&files),
            commits: list.into_iter().map(|c| CommitLine {
                sha: c.sha, title: c.title, occurred_at: c.occurred_at, files_total: c.files_total,
            }).collect(),
        }
    }).collect()
}

/// The links of each entity of a page, with the title and kind of the other end (an archived
/// or missing other end carries neither).
async fn links_for(state: &AppState, entities: &[Entity]) -> Result<HashMap<String, Vec<Link>>, String> {
    let refs: Vec<String> = entities.iter().map(|e| e.id.clone()).collect();
    let relations = state.entities.relations_touching(&state.user_id, &refs).await.map_err(|e| e.to_string())?;
    let others: Vec<String> = relations.iter()
        .flat_map(|r| [r.from_ref.as_str(), r.to_ref.as_str()])
        .filter_map(bare_id).map(str::to_string)
        .collect::<HashSet<_>>().into_iter().collect();
    let known: HashMap<String, Entity> = state.entities.entities_by_ids(&state.user_id, &others).await
        .map_err(|e| e.to_string())?
        .into_iter().filter(|e| e.status != "archived").map(|e| (e.id.clone(), e)).collect();
    let in_page: HashSet<&str> = refs.iter().map(String::as_str).collect();

    let mut out: HashMap<String, Vec<Link>> = HashMap::new();
    for r in &relations {
        for (me, other, direction) in [(&r.from_ref, &r.to_ref, "outgoing"), (&r.to_ref, &r.from_ref, "incoming")] {
            if !in_page.contains(me.as_str()) {
                continue;
            }
            let o = known.get(other);
            out.entry(me.clone()).or_default().push(Link {
                relation: r.relation.clone(),
                direction,
                reference: other.clone(),
                confirmation: r.confirmation.clone(),
                title: o.map(|e| e.title.clone()),
                kind: o.map(|e| e.kind.clone()),
            });
        }
    }
    Ok(out)
}

/// What a timeline request asks for, once parsed.
struct Request {
    project_id:    String,
    /// Entity kinds; `None` is every kind.
    entity_kinds:  Option<Vec<String>>,
    want_entities: bool,
    want_commits:  bool,
    text:          Option<String>,
    /// Entities linked to the person asked for.
    person_ids:    Option<Vec<String>>,
    /// Only what waits for someone.
    attention:     Option<Attention>,
    /// The person's emails, for their commits.
    person_emails: Option<Vec<String>>,
}

/// Reads both streams between `from` (inclusive) and `before` (exclusive), newest first.
async fn fetch_streams(
    state:        &AppState,
    r:            &Request,
    from:         Option<String>,
    before:       Option<String>,
    entity_limit: usize,
    commit_limit: usize,
) -> Result<(Vec<Entity>, Vec<ActivityEvent>), String> {
    let entities = if r.want_entities {
        state.entities.timeline(TimelineFilter {
            user_id: state.user_id.clone(),
            project_id: r.project_id.clone(),
            before: before.clone(),
            from: from.clone(),
            kinds: r.entity_kinds.clone(),
            exclude_kinds: elodyne_memory::kinds_not_events(),
            ids: r.person_ids.clone(),
            text: r.text.clone(),
            attention: r.attention.clone(),
            limit: Some(entity_limit),
        }).await.map_err(|e| e.to_string())?
    } else {
        Vec::new()
    };
    let commits = if r.want_commits {
        state.activity.list(&state.user_id, &r.project_id, ActivityFilter {
            since: from,
            until: before,
            author_emails: r.person_emails.clone(),
            limit: Some(commit_limit),
            ..Default::default()
        }).await.map_err(|e| e.to_string())?
    } else {
        Vec::new()
    };
    Ok((entities, commits))
}

/// The attention filter a request asks for: `new` needs a valid `since`; anything else is refused.
fn parse_attention(attention: Option<&str>, since: Option<&str>) -> Result<Option<Attention>, String> {
    let Some(kind) = attention.map(str::trim).filter(|a| !a.is_empty()) else { return Ok(None) };
    match kind {
        "review" => Ok(Some(Attention::Review)),
        "open" => Ok(Some(Attention::Open)),
        "new" => match since.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) if parse_instant(s).is_some() => Ok(Some(Attention::New(s.to_string()))),
            _ => Err("attention=new needs since as an RFC 3339 instant".to_string()),
        },
        other => Err(format!("attention '{other}' is not one of: new, review, open")),
    }
}

/// GET /api/v1/projects/{id}/timeline
#[allow(clippy::too_many_lines)] // one linear assembly: filters, two streams, the cut, the links
pub async fn timeline(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<TimelineQuery>) -> Response {
    let uid = state.user_id.clone();
    let project = match state.projects.get(&id).await {
        Ok(Some(p)) => p,
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("project '{id}' not found")),
        Err(e) => return memory_error(&e),
    };
    if q.before.as_deref().is_some_and(|b| parse_instant(b).is_none()) {
        return error(StatusCode::BAD_REQUEST, &"before must be an RFC 3339 instant");
    }
    let tz = offset(q.tz);
    let attention = match parse_attention(q.attention.as_deref(), q.since.as_deref()) {
        Ok(a) => a,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    let kinds: Option<Vec<String>> = q.kinds.as_deref()
        .map(|k| k.split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect::<Vec<_>>())
        .filter(|k| !k.is_empty());
    // Commits do not wait for anyone: asking for what needs attention leaves them out.
    let want_commits = attention.is_none() && kinds.as_ref().is_none_or(|k| k.iter().any(|s| s == COMMITS));
    let entity_kinds: Option<Vec<String>> = kinds.map(|k| k.into_iter().filter(|s| s != COMMITS).collect());
    let want_entities = entity_kinds.as_ref().is_none_or(|k| !k.is_empty());
    let text = q.q.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);

    // A person filter: the entities linked to them, and the commits from their emails.
    let (person_ids, person_emails) = match q.person.as_deref().filter(|p| !p.is_empty()) {
        None => (None, None),
        Some(pid) => {
            let person = match state.people.get(&uid, pid).await {
                Ok(Some(p)) => p,
                Ok(None) => return error(StatusCode::NOT_FOUND, &format!("person '{pid}' not found")),
                Err(e) => return memory_error(&e),
            };
            let relations = match state.entities.relations_of(&uid, &person.id).await {
                Ok(r) => r,
                Err(e) => return memory_error(&e),
            };
            let ids: Vec<String> = relations.iter()
                .flat_map(|r| [r.from_ref.as_str(), r.to_ref.as_str()])
                .filter(|r| *r != person.id)
                .filter_map(bare_id).map(str::to_string).collect();
            (Some(ids), Some(person.emails))
        }
    };
    let request = Request {
        project_id: id.clone(), entity_kinds, want_entities, want_commits, text: text.clone(), person_ids, person_emails, attention,
    };

    let refresh = if want_commits { Some(crate::routes::activity::refresh_if_stale(&state, &id).await) } else { None };

    let (mut entities, mut commits) = match fetch_streams(&state, &request, None, q.before.clone(), ENTITY_PAGE, COMMIT_PAGE).await {
        Ok(v) => v,
        Err(e) => return internal(&e),
    };
    // The page cut is decided on the raw streams, before the text filter thins the commits.
    let next_before = match cut_page(&mut entities, &mut commits) {
        Cut::Whole => None,
        Cut::Partial { next_before } => Some(next_before),
        Cut::SameInstant(instant) => {
            // More facts share this instant than a page holds: read all of it, then move on to
            // what is strictly older. What does not fit even here is out of reach (see the caps).
            let upper = (instant + Duration::nanoseconds(1)).to_rfc3339();
            match fetch_streams(&state, &request, Some(instant.to_rfc3339()), Some(upper), MAX_TIMELINE_LIMIT, MAX_ACTIVITY_LIMIT).await {
                Ok((e, c)) => {
                    if e.len() >= MAX_TIMELINE_LIMIT || c.len() >= MAX_ACTIVITY_LIMIT {
                        tracing::warn!(%instant, "more facts share one instant than the timeline can show");
                    }
                    entities = e;
                    commits = c;
                }
                Err(e) => return internal(&e),
            }
            Some(instant.to_rfc3339())
        }
    };
    if let Some(t) = &text {
        let t = t.to_lowercase();
        commits.retain(|c| c.title.to_lowercase().contains(&t));
    }
    crate::routes::activity::attach_people(&state, &mut commits, &mut []).await;

    let names: HashMap<String, String> = state.people.list(&uid).await.unwrap_or_default()
        .into_iter().map(|p| (p.id, p.name)).collect();
    let component_titles: HashMap<String, String> = state.components.list(&uid, &id).await.unwrap_or_default()
        .into_iter().map(|c| (c.id, c.title)).collect();
    let matcher = match project.roots.iter().find(|r| r.role == RootRole::Primary) {
        Some(root) => state.components.matcher(&uid, &id, &root.id).await.unwrap_or_default(),
        None => elodyne_memory::ComponentMatcher::default(),
    };
    let components = |files: &[String]| -> Vec<String> {
        matcher.components_for(files).iter().filter_map(|c| component_titles.get(c).cloned()).collect()
    };

    let mut links = match links_for(&state, &entities).await {
        Ok(l) => l,
        Err(e) => return internal(&e),
    };
    let mut items: Vec<Item> = entities.into_iter().map(|e| {
        let l = links.remove(&e.id).unwrap_or_default();
        Item::Entity { entity: light(e), links: l }
    }).collect();
    items.extend(group_commits(commits, tz, &names, &components));
    // Newest first; the id settles ties so a page always comes out in the same order.
    items.sort_by(|a, b| {
        parse_instant(b.occurred_at()).cmp(&parse_instant(a.occurred_at())).then_with(|| a.id().cmp(b.id()))
    });

    let refresh = refresh.unwrap_or(crate::routes::activity::Refresh { error: None, importing: false });
    Json(serde_json::json!({
        "items": items,
        "next_before": next_before,
        "importing": refresh.importing,
        "import_error": refresh.error,
    })).into_response()
}

// ---------------------------------------------------------------------------
// Summary: activity strip and undated list
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct SummaryQuery {
    pub weeks: Option<i64>,
    pub tz:    Option<i32>,
    /// RFC 3339 instant: the attention counts include what was saved after it.
    pub since: Option<String>,
}

/// GET /api/v1/projects/{id}/timeline/summary
pub async fn summary(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<SummaryQuery>) -> Response {
    let uid = &state.user_id;
    match state.projects.get(&id).await {
        Ok(Some(_)) => {}
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("project '{id}' not found")),
        Err(e) => return memory_error(&e),
    }
    let since_visit = match q.since.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(s) if parse_instant(s).is_some() => Some(s.to_string()),
        Some(_) => return error(StatusCode::BAD_REQUEST, &"since must be an RFC 3339 instant"),
    };
    let tz = offset(q.tz);
    let weeks = q.weeks.unwrap_or(DEFAULT_WEEKS).clamp(4, 104);
    let today = Utc::now().with_timezone(&tz).date_naive();
    let first_monday = week_start(today) - Duration::weeks(weeks - 1);
    let since = first_monday.and_hms_opt(0, 0, 0).expect("midnight")
        .and_local_timezone(tz).single().map_or_else(|| Utc::now().to_rfc3339(), |d| d.to_rfc3339());

    let times = match state.activity.times_since(uid, &id, &since).await {
        Ok(t) => t,
        Err(e) => return memory_error(&e),
    };
    let week_count = usize::try_from(weeks).unwrap_or(0);
    let mut counts = vec![0usize; week_count];
    for t in &times {
        if let Some(c) = week_of(t, tz, first_monday, week_count).and_then(|i| counts.get_mut(i)) { *c += 1; }
    }

    // What was saved, by week and kind: the dots of the activity map.
    let exclude: Vec<String> = elodyne_memory::kinds_not_events();
    let saved = match state.entities.kind_times_since(uid, &id, &exclude, &since).await {
        Ok(rows) => rows,
        Err(e) => return memory_error(&e),
    };
    if saved.len() >= MAX_KIND_TIMES {
        tracing::warn!(project = %id, "more dated entities than the activity map counts: the oldest weeks may fall short");
    }
    let mut kinds_by_week: Vec<BTreeMap<String, usize>> = vec![BTreeMap::new(); week_count];
    for (kind, at) in saved {
        if let Some(week) = week_of(&at, tz, first_monday, week_count).and_then(|i| kinds_by_week.get_mut(i)) {
            *week.entry(kind).or_insert(0) += 1;
        }
    }
    let week_list: Vec<serde_json::Value> = counts.iter().zip(&kinds_by_week).enumerate().map(|(i, (n, kinds))| serde_json::json!({
        "start": (first_monday + Duration::weeks(i64::try_from(i).unwrap_or(0))).to_string(),
        "commits": n,
        "kinds": kinds,
    })).collect();

    let undated = match state.entities.undated(uid, &id, &exclude, UNDATED_LIMIT).await {
        Ok(v) => v.into_iter().map(light).collect::<Vec<_>>(),
        Err(e) => return memory_error(&e),
    };
    let attention = match state.entities.attention_counts(uid, &id, &exclude, since_visit.as_deref()).await {
        Ok(c) => c,
        Err(e) => return memory_error(&e),
    };
    Json(serde_json::json!({ "weeks": week_list, "undated": undated, "attention": attention })).into_response()
}

/// Which of the `weeks` weeks, counted from `first_monday`, the viewer's calendar day of an instant falls in.
fn week_of(instant: &str, tz: FixedOffset, first_monday: NaiveDate, weeks: usize) -> Option<usize> {
    let day = parse_instant(instant)?.with_timezone(&tz).date_naive();
    let days = (day - first_monday).num_days();
    if days < 0 {
        return None;
    }
    usize::try_from(days / 7).ok().filter(|i| *i < weeks)
}

fn week_start(day: NaiveDate) -> NaiveDate {
    use chrono::Datelike;
    day - Duration::days(i64::from(day.weekday().num_days_from_monday()))
}

// ---------------------------------------------------------------------------
// Thread
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ThreadQuery {
    /// `entity:<id>`.
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    /// Comma-separated shas: a group of commits.
    pub shas:      Option<String>,
}

/// Everything within `THREAD_DEPTH` hops of the start, without walking through people or
/// components (they connect everything). People and components reached are included.
async fn walk(state: &AppState, start: Vec<String>) -> Result<Vec<String>, String> {
    let uid = &state.user_id;
    let mut seen: HashSet<String> = start.iter().cloned().collect();
    let mut order: Vec<String> = start.clone();
    let mut frontier = start;
    for _ in 0..THREAD_DEPTH {
        if seen.len() >= MAX_THREAD {
            break;
        }
        // Never look further around than the thread can still grow.
        frontier.truncate(MAX_THREAD - seen.len());
        if frontier.is_empty() {
            break;
        }
        let relations: Vec<Relation> = state.entities.relations_touching(uid, &frontier).await.map_err(|e| e.to_string())?;
        let mut found = Vec::new();
        for r in relations {
            for other in [r.from_ref, r.to_ref] {
                if seen.insert(other.clone()) {
                    found.push(other);
                }
            }
        }
        let ids: Vec<String> = found.iter().filter_map(|r| bare_id(r)).map(str::to_string).collect();
        let hubs: HashSet<String> = state.entities.entities_by_ids(uid, &ids).await.map_err(|e| e.to_string())?
            .into_iter().filter(|e| HUB_KINDS.contains(&e.kind.as_str())).map(|e| e.id).collect();
        order.extend(found.iter().cloned());
        frontier = found.into_iter().filter(|r| !hubs.contains(r)).collect();
    }
    order.truncate(MAX_THREAD);
    Ok(order)
}

/// GET /api/v1/thread
pub async fn thread(State(state): State<AppState>, Query(q): Query<ThreadQuery>) -> Response {
    let start: Vec<String> = if let Some(r) = q.reference.as_deref() {
        if !is_entity_ref(r) {
            return error(StatusCode::BAD_REQUEST, &"ref must be entity:<id>");
        }
        vec![r.to_string()]
    } else if let Some(shas) = q.shas.as_deref() {
        let shas: Vec<String> = shas.split(',').map(|s| s.trim().to_lowercase())
            .filter(|s| s.len() >= MIN_SHA_PREFIX && s.chars().all(|c| c.is_ascii_hexdigit()))
            .take(MAX_THREAD_SHAS).collect();
        let relations = match state.entities.commit_relations(&state.user_id).await {
            Ok(r) => r,
            Err(e) => return memory_error(&e),
        };
        relations.iter()
            .flat_map(|r| [&r.from_ref, &r.to_ref])
            .filter(|r| shas.iter().any(|s| names_commit(r, s)))
            .cloned().collect::<HashSet<_>>().into_iter().collect()
    } else {
        return error(StatusCode::BAD_REQUEST, &"pass ref=entity:<id> or shas=<sha>,<sha>");
    };
    match walk(&state, start).await {
        Ok(refs) => Json(serde_json::json!({ "refs": refs })).into_response(),
        Err(e) => internal(&e),
    }
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionsQuery {
    /// Also what was archived (shown as such): the terminal's panel lets the person bring it back.
    pub archived: Option<bool>,
    /// Only the connections with this relation (`came_from`, `used_in`...): the limit then counts those alone.
    pub relation: Option<String>,
}

/// GET /api/v1/entities/{id}/connections[?archived=true][&relation=name]
pub async fn connections(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<ConnectionsQuery>) -> Response {
    let with_archived = q.archived.unwrap_or(false);
    let uid = &state.user_id;
    let entity = match state.entities.get(uid, &id).await {
        Ok(Some(e)) => e,
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("entity '{id}' not found")),
        Err(e) => return memory_error(&e),
    };
    let mut connections = match state.entities.connections_by(uid, &entity.id, q.relation.as_deref()).await {
        Ok(c) => c,
        Err(e) => return memory_error(&e),
    };
    let total = connections.len();
    connections.truncate(MAX_CONNECTIONS);

    // The commits behind the references: one read for all of them, from the entity's project.
    let prefixes: Vec<String> = connections.iter()
        .filter_map(|c| commit_sha_part(&c.other_ref)).map(str::to_string).collect();
    let commits = match (&entity.project_id, prefixes.is_empty()) {
        (Some(pid), false) => state.activity.commits_by_prefixes(uid, pid, &prefixes).await.unwrap_or_default(),
        _ => Vec::new(),
    };
    let commit_of = |reference: &str| -> Option<serde_json::Value> {
        let prefix = commit_sha_part(reference)?.to_lowercase();
        if prefix.len() < MIN_SHA_PREFIX {
            return None;
        }
        let mut matching = commits.iter().filter(|e| e.sha.starts_with(&prefix));
        let found = matching.next()?;
        // A prefix that several commits share names none of them.
        if matching.next().is_some() {
            return None;
        }
        Some(serde_json::json!({
            "sha": found.sha, "title": found.title, "author": found.author_name, "occurred_at": found.occurred_at,
        }))
    };

    let out: Vec<serde_json::Value> = connections.into_iter().map(|c| serde_json::json!({
        "relation": c.relation.relation,
        "direction": c.direction,
        "confirmation": c.relation.confirmation,
        "commit": commit_of(&c.other_ref),
        "ref": c.other_ref,
        "other": c.other.filter(|e| with_archived || e.status != "archived").map(light),
    })).collect();
    Json(serde_json::json!({
        "entity": light(entity),
        "connections": out,
        "truncated": total > MAX_CONNECTIONS,
    })).into_response()
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

/// Commits shown for a person or a component.
const DETAIL_COMMITS: usize = 10;

#[derive(Debug, Serialize)]
struct PersonDetail {
    emails:  Vec<String>,
    aliases: Vec<String>,
    is_self: bool,
}

#[derive(Debug, Serialize)]
struct AnchorDetail {
    /// The folder's name (its label), not its id.
    folder: String,
    glob:   String,
    symbol: Option<String>,
}

#[derive(Debug, Serialize)]
struct DetailCommit {
    sha:         String,
    title:       String,
    author:      String,
    occurred_at: String,
    files_total: usize,
}

/// GET /api/v1/entities/{id}/detail
pub async fn detail(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let uid = &state.user_id;
    let entity = match state.entities.get(uid, &id).await {
        Ok(Some(e)) => e,
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("entity '{id}' not found")),
        Err(e) => return memory_error(&e),
    };
    let project = match &entity.project_id {
        Some(pid) => state.projects.get(pid).await.ok().flatten(),
        None => None,
    };

    // The entity's own fields, without the ones the stores keep for themselves.
    let fields: serde_json::Map<String, serde_json::Value> = entity.fields.as_object().into_iter().flatten()
        .filter(|(k, _)| !crate::routes::mcp::INTERNAL_FIELDS.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone())).collect();

    let person = if entity.kind == "person" {
        match state.people.get(uid, &entity.id).await {
            Ok(p) => p.map(|p| PersonDetail { emails: p.emails, aliases: p.aliases, is_self: p.is_self }),
            Err(e) => return memory_error(&e),
        }
    } else {
        None
    };

    let anchors: Option<Vec<AnchorDetail>> = if entity.kind == "component" {
        match state.components.get(uid, &entity.id).await {
            Ok(component) => component.map(|c| c.anchors.into_iter().map(|a| AnchorDetail {
                folder: project.as_ref()
                    .and_then(|p| p.roots.iter().find(|r| r.id == a.root))
                    .map_or(a.root.clone(), |r| r.label.clone()),
                glob: a.glob,
                symbol: a.symbol,
            }).collect()),
            Err(e) => return memory_error(&e),
        }
    } else {
        None
    };

    let commits = match crate::routes::mcp::recent_commit_events(&state, &entity, DETAIL_COMMITS).await {
        Ok(events) => events,
        Err(e) => return internal(&e),
    };
    let by_email = state.people.by_email(uid).await.unwrap_or_default();
    let commits: Vec<DetailCommit> = commits.into_iter().map(|e| DetailCommit {
        author: by_email.get(&e.author_email.to_lowercase()).map_or(e.author_name.clone(), |p| p.name.clone()),
        sha: e.sha, title: e.title, occurred_at: e.occurred_at, files_total: e.files_total,
    }).collect();

    let content_chars = entity.content.as_deref().map_or(0, |c| c.chars().count());
    Json(serde_json::json!({
        "entity": light(entity),
        "project_name": project.map(|p| p.name),
        "fields": fields,
        "person": person,
        "anchors": anchors,
        "commits": commits,
        "content_chars": content_chars,
    })).into_response()
}

/// GET /api/v1/entities/{id}/content
pub async fn content(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    match state.entities.get(&state.user_id, &id).await {
        Ok(Some(e)) => Json(serde_json::json!({ "content": e.content })).into_response(),
        Ok(None) => error(StatusCode::NOT_FOUND, &format!("entity '{id}' not found")),
        Err(e) => memory_error(&e),
    }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const SEARCH_DEFAULT: usize = 20;
const SEARCH_MAX: usize = 50;
const SEARCH_MAX_CHARS: usize = 200;
const SEARCH_MAX_WORDS: usize = 6;
/// Shortest text worth searching inside the full texts too.
const SEARCH_TEXT_MIN: usize = 3;

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q:     Option<String>,
    pub kind:  Option<String>,
    pub limit: Option<usize>,
}

/// Lowercase, without accents: what someone types and what is written meet there.
pub(crate) fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).map(|c| match c {
        'á' | 'à' | 'â' | 'ä' | 'ã' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ñ' => 'n',
        'ç' => 'c',
        other => other,
    }).collect()
}

/// How well an entity matches the words typed: 0 its title starts with all of them as typed, 1 its
/// title has every word, 2 only its summary, aliases or emails do, `None` it does not match.
fn match_rank(words: &[String], typed: &str, title: &str, rest: &str) -> Option<u8> {
    let title = fold(title);
    if title.starts_with(typed) {
        return Some(0);
    }
    if words.iter().all(|w| title.contains(w.as_str())) {
        return Some(1);
    }
    let everything = format!("{title} {}", fold(rest));
    words.iter().all(|w| everything.contains(w.as_str())).then_some(2)
}

/// GET /api/v1/projects/{id}/entities
pub async fn search(State(state): State<AppState>, Path(project_id): Path<String>, Query(q): Query<SearchQuery>) -> Response {
    let uid = &state.user_id;
    match state.projects.get(&project_id).await {
        Ok(Some(_)) => {}
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("project '{project_id}' not found")),
        Err(e) => return memory_error(&e),
    }
    let text = q.q.as_deref().map(str::trim).unwrap_or_default();
    if text.chars().count() > SEARCH_MAX_CHARS {
        return error(StatusCode::BAD_REQUEST, &format!("the search is limited to {SEARCH_MAX_CHARS} characters"));
    }
    let kind = q.kind.as_deref().map(str::trim).filter(|k| !k.is_empty());
    if kind.is_some_and(|k| k.len() > 40 || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')) {
        return error(StatusCode::BAD_REQUEST, &"kind must be a type name such as person or component");
    }
    let limit = q.limit.unwrap_or(SEARCH_DEFAULT).clamp(1, SEARCH_MAX);

    let mut candidates = match state.entities.browse(uid, &project_id, kind, elodyne_memory::entity_store::MAX_BROWSE).await {
        Ok(list) => list,
        Err(e) => return memory_error(&e),
    };
    // A person belongs to no project, so the read above brings every person there is. This project shows
    // only those it has to do with (they wrote one of its commits, or something of it is related to them).
    let involved: HashSet<String> = if kind.is_none_or(|k| k == "person") {
        match state.people.list_for_project(uid, &project_id).await {
            Ok(people) => people.into_iter().map(|p| p.id).collect(),
            Err(e) => return memory_error(&e),
        }
    } else {
        HashSet::new()
    };
    candidates.retain(|e| e.kind != "person" || involved.contains(&e.id));
    let typed = fold(text);
    let words: Vec<String> = typed.split_whitespace().take(SEARCH_MAX_WORDS).map(str::to_string).collect();

    let mut found: Vec<Entity> = if words.is_empty() {
        // Nothing typed: the latest changed, to browse.
        candidates.into_iter().take(limit + 1).collect()
    } else {
        // People are also known by their aliases and emails, which the entity itself does not carry.
        let known_as: HashMap<String, String> = if kind.is_none_or(|k| k == "person") {
            state.people.list(uid).await.unwrap_or_default().into_iter()
                .map(|p| (p.id, p.aliases.into_iter().chain(p.emails).collect::<Vec<_>>().join(" "))).collect()
        } else {
            HashMap::new()
        };
        let mut ranked: Vec<(u8, usize, Entity)> = candidates.into_iter().enumerate().filter_map(|(i, e)| {
            let rest = format!("{} {}", e.summary, known_as.get(&e.id).map_or("", String::as_str));
            match_rank(&words, &typed, &e.title, &rest).map(|r| (r, i, e))
        }).collect();
        // Best match first; among equals, the one changed most recently (the order they came in).
        ranked.sort_by_key(|(rank, position, _)| (*rank, *position));
        ranked.into_iter().map(|(_, _, e)| e).collect()
    };

    // What has the words only inside its full text is found too, after what matched by name.
    if !words.is_empty() && found.len() <= limit && typed.chars().count() >= SEARCH_TEXT_MIN {
        let seen: HashSet<String> = found.iter().map(|e| e.id.clone()).collect();
        let more = state.entities.list(elodyne_memory::EntityFilter {
            user_id: uid.clone(),
            project_id: Some(project_id.clone()),
            with_global: true,
            kind: kind.map(str::to_string),
            text: Some(text.to_string()),
            limit: Some(limit + 1),
            ..Default::default()
        }).await;
        match more {
            Ok(list) => found.extend(list.into_iter().filter(|e| !seen.contains(&e.id) && (e.kind != "person" || involved.contains(&e.id)))),
            Err(e) => return memory_error(&e),
        }
    }

    let truncated = found.len() > limit;
    found.truncate(limit);
    let items: Vec<Entity> = found.into_iter().map(light).collect();
    Json(serde_json::json!({ "items": items, "truncated": truncated })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entity(at: &str) -> Entity {
        Entity {
            id: format!("entity:{at}"), project_id: None, kind: "decision".into(), subtype: None,
            title: at.into(), summary: String::new(), content: None, status: "active".into(),
            confirmation: "confirmed".into(), occurred_at: Some(at.into()), occurred_day_only: false,
            origin: serde_json::json!({}), fields: serde_json::json!({}), created_by: "agent".into(),
            created_by_name: None, agent_context: None, created_at: at.into(), updated_at: at.into(),
        }
    }

    fn commit(sha: &str, at: &str, email: &str) -> ActivityEvent {
        ActivityEvent {
            sha: sha.into(), kind: "commit".into(), author_name: email.into(), author_email: email.into(),
            person_id: None, occurred_at: at.into(), title: format!("work {sha}"), body: String::new(),
            files: vec!["src/a.rs".into()], files_total: 1,
        }
    }

    fn full_entities(at: &str) -> Vec<Entity> {
        (0..ENTITY_PAGE).map(|_| entity(at)).collect()
    }

    #[test]
    fn an_instant_falls_in_the_week_of_the_viewers_day() {
        let monday = NaiveDate::from_ymd_opt(2026, 11, 2).unwrap();
        let bogota = FixedOffset::west_opt(5 * 3600).unwrap();
        assert_eq!(week_of("2026-11-02T12:00:00+00:00", bogota, monday, 4), Some(0));
        assert_eq!(week_of("2026-11-09T04:59:00+00:00", bogota, monday, 4), Some(0), "still Sunday night in Bogota");
        assert_eq!(week_of("2026-11-09T05:00:00+00:00", bogota, monday, 4), Some(1));
        assert_eq!(week_of("2026-11-29T12:00:00+00:00", bogota, monday, 4), Some(3));
        assert_eq!(week_of("2026-11-30T12:00:00+00:00", bogota, monday, 4), None, "after the last week");
        assert_eq!(week_of("2026-10-31T12:00:00+00:00", bogota, monday, 4), None, "before the first week, even by less than a week");
        assert_eq!(week_of("not an instant", bogota, monday, 4), None);
    }

    #[test]
    fn the_attention_filter_is_read_and_a_bad_one_is_refused() {
        assert_eq!(parse_attention(None, None), Ok(None));
        assert_eq!(parse_attention(Some(""), None), Ok(None));
        assert_eq!(parse_attention(Some("review"), None), Ok(Some(Attention::Review)));
        assert_eq!(parse_attention(Some(" open "), Some("ignored")), Ok(Some(Attention::Open)));
        let since = "2026-11-10T16:15:00+00:00";
        assert_eq!(parse_attention(Some("new"), Some(since)), Ok(Some(Attention::New(since.into()))));
        // New without a moment to count from, or with one that is not an instant, has no meaning.
        assert!(parse_attention(Some("new"), None).is_err());
        assert!(parse_attention(Some("new"), Some("")).is_err());
        assert!(parse_attention(Some("new"), Some("yesterday")).is_err());
        assert!(parse_attention(Some("urgent"), None).is_err());
    }

    #[test]
    fn a_short_page_is_whole() {
        let mut e = vec![entity("2026-11-20T10:00:00+00:00")];
        let mut c = Vec::new();
        assert_eq!(cut_page(&mut e, &mut c), Cut::Whole);
        assert_eq!(e.len(), 1);
    }

    #[test]
    fn a_full_stream_cuts_the_page_and_the_next_one_starts_one_nanosecond_after_the_cut() {
        let mut commits: Vec<ActivityEvent> = (0..COMMIT_PAGE).map(|i| {
            commit(&format!("{i:07}"), &format!("2026-11-{:02}T12:00:00+00:00", 28 - (i * 20 / COMMIT_PAGE)), "a@x")
        }).collect();
        let oldest = commits.last().unwrap().occurred_at.clone();
        let mut entities = vec![entity("2026-11-25T09:00:00+00:00"), entity("2026-10-01T09:00:00+00:00")];
        let Cut::Partial { next_before } = cut_page(&mut entities, &mut commits) else { panic!("expected a partial cut") };
        // The October decision is older than what the commits cover: it waits for the next page.
        assert_eq!(entities.len(), 1);
        assert!(commits.iter().all(|c| c.occurred_at > oldest));
        let next = parse_instant(&next_before).unwrap();
        let cut = parse_instant(&oldest).unwrap();
        assert_eq!(next - cut, Duration::nanoseconds(1), "the next page includes the cutoff instant and nothing newer");
    }

    #[test]
    fn a_stream_full_of_one_instant_asks_for_that_instant_whole() {
        // 100 decisions saved with the same day: a page of them is all the same instant.
        let mut entities = full_entities("2026-09-02T12:00:00+00:00");
        let mut commits = Vec::new();
        let cut = cut_page(&mut entities, &mut commits);
        assert_eq!(cut, Cut::SameInstant(parse_instant("2026-09-02T12:00:00+00:00").unwrap()));
        assert_eq!(entities.len(), ENTITY_PAGE, "the page is left as it was; the caller reads the instant whole");

        // Newer commits that fit in the page keep the cut partial instead.
        let mut commits = vec![commit("aaaaaaa", "2026-09-03T08:00:00+00:00", "a@x")];
        let mut entities = full_entities("2026-09-02T12:00:00+00:00");
        assert!(matches!(cut_page(&mut entities, &mut commits), Cut::Partial { .. }));
        assert!(entities.is_empty() && commits.len() == 1);
    }

    #[test]
    fn commits_group_by_person_and_the_viewers_day() {
        let commits = vec![
            commit("aaaaaaa", "2026-11-26T03:00:00+00:00", "ana@x"), // 22:00 on the 25th in UTC-5
            commit("bbbbbbb", "2026-11-25T15:00:00+00:00", "ana@x"),
            commit("ccccccc", "2026-11-25T16:00:00+00:00", "luis@x"),
        ];
        let none = |_: &[String]| Vec::new();
        let items = group_commits(commits, offset(Some(-300)), &HashMap::new(), &none);
        assert_eq!(items.len(), 2);
        let sizes: Vec<(String, usize)> = items.iter().map(|i| match i {
            Item::Commits { id, commits, .. } => (id.clone(), commits.len()),
            Item::Entity { .. } => unreachable!(),
        }).collect();
        assert!(sizes.contains(&("commits:2026-11-25:ana@x".into(), 2)));
        assert!(sizes.contains(&("commits:2026-11-25:luis@x".into(), 1)));
    }

    #[test]
    fn a_days_files_are_matched_once_each() {
        let commits = vec![
            commit("aaaaaaa", "2026-11-25T10:00:00+00:00", "ana@x"),
            commit("bbbbbbb", "2026-11-25T11:00:00+00:00", "ana@x"),
            commit("ccccccc", "2026-11-25T12:00:00+00:00", "ana@x"),
        ];
        let seen = std::cell::RefCell::new(Vec::new());
        let record = |files: &[String]| {
            seen.borrow_mut().extend(files.iter().cloned());
            Vec::new()
        };
        group_commits(commits, offset(None), &HashMap::new(), &record);
        assert_eq!(seen.into_inner(), ["src/a.rs"], "three commits touching one file give one path");
    }

    #[test]
    fn commit_references_resolve_in_both_formats_and_short_ones_name_nothing() {
        assert_eq!(commit_sha_part("commit:abc1234def"), Some("abc1234def"));
        assert_eq!(commit_sha_part("commit:albi:3f2a9c1d"), Some("3f2a9c1d"));
        assert_eq!(commit_sha_part("entity:abc"), None);
        assert!(names_commit("commit:abc1234", "abc1234def5678"));
        assert!(names_commit("commit:ABC1234", "abc1234def5678"));
        assert!(names_commit("commit:albi:abc1234def", "abc1234def5678"));
        assert!(!names_commit("commit:abc", "abc1234def5678"), "too short to be trusted");
        assert!(!names_commit("entity:abc1234", "abc1234def5678"));
    }

    #[test]
    fn only_well_formed_entity_references_start_a_thread() {
        assert!(is_entity_ref("entity:00cf0973-c7db-452a-9f0d-becd69bd115b"));
        assert!(!is_entity_ref("entity:x"));
        assert!(!is_entity_ref("00cf0973-c7db-452a-9f0d-becd69bd115b"));
        assert!(!is_entity_ref("entity:00cf0973-c7db-452a-9f0d-becd69bd115b' OR 1=1"));
    }

    #[test]
    fn what_the_widget_never_shows_is_left_out() {
        let mut e = entity("2026-11-20T10:00:00+00:00");
        e.content = Some("a very long pasted transcript".into());
        e.agent_context = Some("session".into());
        let e = light(e);
        assert!(e.content.is_none() && e.agent_context.is_none());
        assert_eq!(e.title, "2026-11-20T10:00:00+00:00");
    }

    // ---- the detail of one entity ----

    use elodyne_memory::{Anchor, Confirmation, CreateOutcome, NewActivityEvent, NewComponent, NewEntity, NewProject, PersonUpsert};
    use tempfile::TempDir;

    const UID: &str = "u";

    async fn json_of(resp: Response) -> (StatusCode, serde_json::Value) {
        let status = resp.status();
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
    }

    async fn world(repo: Option<&TempDir>) -> (TempDir, AppState, String) {
        let dir = TempDir::new().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(NewProject {
            user_id: UID.into(), name: "Albi".into(), color: None,
            path: repo.map(|r| r.path().to_string_lossy().to_string()),
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        (dir, state, project)
    }

    fn event(sha: &str, at: &str, email: &str, files: &[&str]) -> NewActivityEvent {
        NewActivityEvent {
            sha: sha.into(), kind: "commit".into(), author_name: "git name".into(), author_email: email.into(),
            occurred_at: at.into(), title: format!("work {sha}"), body: String::new(),
            files: files.iter().map(|f| (*f).to_string()).collect(), files_total: files.len(),
        }
    }

    async fn saved(state: &AppState, project: &str, kind: &str, title: &str, fields: serde_json::Value, content: Option<&str>) -> String {
        let outcome = state.entities.create(NewEntity {
            user_id: UID.into(), project_id: Some(project.into()), kind: kind.into(), subtype: None, title: title.into(),
            summary: "a summary".into(), content: content.map(str::to_string), status: None, confirmation: Confirmation::Confirmed,
            occurred_at: None, origin: serde_json::json!({ "kind": "file", "ref": "decisions.md" }), fields,
            created_by: "agent".into(), created_by_name: Some("Claude".into()), agent_context: Some("session".into()),
        }, false).await.unwrap();
        match outcome {
            CreateOutcome::Created(e) => e.id,
            CreateOutcome::Similar(_) => panic!("unexpected duplicate"),
        }
    }

    #[tokio::test]
    async fn the_detail_of_a_source_file_shows_where_it_is_but_not_its_bookkeeping() {
        let (_dir, state, project) = world(None).await;
        let id = saved(&state, &project, "source", "Acta del lunes",
            serde_json::json!({ "hash": "abc", "root": "reuniones", "path": "acta.md", "original_name": "Acta.md", "bytes": 12 }), None).await;
        let (_, json) = json_of(detail(State(state), Path(id)).await).await;
        assert_eq!(json["fields"]["path"], "acta.md");
        assert_eq!(json["fields"]["original_name"], "Acta.md");
        assert_eq!(json["fields"]["bytes"], 12);
        assert!(json["fields"].get("hash").is_none() && json["fields"].get("root").is_none());
    }

    #[tokio::test]
    async fn the_detail_of_a_decision_has_its_fields_and_where_it_was_saved_but_not_its_text() {
        let (_dir, state, project) = world(None).await;
        let id = saved(&state, &project, "decision", "Cache for ten minutes",
            serde_json::json!({ "rationale": "reports are read in bulk", "priority": "high" }), Some("the whole pasted minutes")).await;

        let (status, json) = json_of(detail(State(state.clone()), Path(id.clone())).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["project_name"], "Albi");
        assert_eq!(json["fields"]["rationale"], "reports are read in bulk");
        assert_eq!(json["fields"]["priority"], "high");
        assert_eq!(json["entity"]["created_by_name"], "Claude");
        assert_eq!(json["entity"]["origin"]["ref"], "decisions.md");
        assert!(json["entity"]["content"].is_null(), "the text does not travel with the detail");
        assert!(json["entity"]["agent_context"].is_null());
        assert_eq!(json["content_chars"], 24, "but it says how long it is, so the widget can offer it");
        assert!(json["person"].is_null() && json["anchors"].is_null());
        assert_eq!(json["commits"], serde_json::json!([]));

        let (status, json) = json_of(content(State(state), Path(id)).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["content"], "the whole pasted minutes");
    }

    #[tokio::test]
    async fn an_entity_without_text_says_so() {
        let (_dir, state, project) = world(None).await;
        let id = saved(&state, &project, "idea", "No text", serde_json::json!({}), None).await;
        let (_, json) = json_of(detail(State(state.clone()), Path(id.clone())).await).await;
        assert_eq!(json["content_chars"], 0);
        let (status, json) = json_of(content(State(state), Path(id)).await).await;
        assert_eq!(status, StatusCode::OK);
        assert!(json["content"].is_null());
    }

    #[tokio::test]
    async fn the_detail_of_a_person_has_how_they_are_known_and_their_latest_commits() {
        let (_dir, state, project) = world(None).await;
        let ana = state.people.upsert(UID, PersonUpsert {
            id: None, name: Some("Ana Ruiz".into()), aliases: Some(vec!["ana".into()]), emails: Some(vec!["ana@x.co".into()]),
        }).await.unwrap();
        let mut events: Vec<NewActivityEvent> = (1..=12)
            .map(|d| event(&format!("aaa{d:04}"), &format!("2026-11-{d:02}T10:00:00+00:00"), "ANA@x.co", &["src/a.rs"])).collect();
        events.push(event("bbb0001", "2026-11-20T10:00:00+00:00", "luis@x.co", &["src/b.rs"]));
        state.activity.upsert_events(UID, &project, &events).await.unwrap();

        let (status, json) = json_of(detail(State(state), Path(ana.id)).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["person"]["emails"], serde_json::json!(["ana@x.co"]));
        assert_eq!(json["person"]["aliases"], serde_json::json!(["ana"]));
        let commits = json["commits"].as_array().unwrap();
        assert_eq!(commits.len(), DETAIL_COMMITS, "the latest ten, not all twelve");
        assert_eq!(commits[0]["sha"], "aaa0012", "newest first");
        assert!(commits.iter().all(|c| c["author"] == "Ana Ruiz"), "by the person's name, not the git name");
        assert!(commits.iter().all(|c| c["sha"].as_str().unwrap().starts_with("aaa")), "nobody else's");
    }

    #[tokio::test]
    async fn the_detail_of_a_component_has_its_folders_and_only_the_commits_that_touch_them() {
        let repo = TempDir::new().unwrap();
        let (_dir, state, project) = world(Some(&repo)).await;
        let root = state.projects.get(&project).await.unwrap().unwrap().roots[0].clone();
        let component = state.components.create(NewComponent {
            user_id: UID.into(), project_id: project.clone(), subtype: None, title: "Billing".into(), summary: String::new(),
            anchors: vec![Anchor { root: root.id.clone(), glob: "src/billing/**".into(), symbol: Some("Invoice".into()) }],
            created_by: "agent".into(), created_by_name: None, agent_context: None,
        }).await.unwrap();
        state.activity.upsert_events(UID, &project, &[
            event("ccc0001", "2026-11-10T10:00:00+00:00", "a@x.co", &["src/billing/invoice.rs"]),
            event("ccc0002", "2026-11-11T10:00:00+00:00", "a@x.co", &["docs/readme.md"]),
        ]).await.unwrap();

        let (status, json) = json_of(detail(State(state), Path(component.id)).await).await;
        assert_eq!(status, StatusCode::OK);
        let anchors = json["anchors"].as_array().unwrap();
        assert_eq!(anchors.len(), 1);
        assert_eq!(anchors[0]["glob"], "src/billing/**");
        assert_eq!(anchors[0]["symbol"], "Invoice");
        assert_eq!(anchors[0]["folder"], root.label, "the folder by its name, not its id");
        assert!(json["fields"].get("anchors").is_none(), "what the store keeps for itself is not a field");
        let commits = json["commits"].as_array().unwrap();
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0]["sha"], "ccc0001");
    }

    #[tokio::test]
    async fn the_detail_of_something_unknown_or_malformed_is_refused_plainly() {
        let (_dir, state, _) = world(None).await;
        let missing = "entity:00000000-0000-4000-8000-000000000000";
        for (path, expected) in [(missing, StatusCode::NOT_FOUND), ("nonsense", StatusCode::BAD_REQUEST)] {
            let (status, json) = json_of(detail(State(state.clone()), Path(path.to_string())).await).await;
            assert_eq!(status, expected, "{path}");
            assert!(json["error"].as_str().is_some_and(|m| !m.contains("surreal")), "{json}");
            let (status, _) = json_of(content(State(state.clone()), Path(path.to_string())).await).await;
            assert_eq!(status, expected, "content of {path}");
        }
    }
    // ---- the search ----

    use elodyne_memory::EntityPatch;

    #[test]
    fn typed_and_written_text_meet_without_case_or_accents() {
        assert_eq!(fold("Asignación Automática"), "asignacion automatica");
        assert_eq!(fold("PEÑA ÇÜ"), "pena cu");
        assert_eq!(fold("ana@x.co"), "ana@x.co");
    }

    #[test]
    fn a_match_by_name_ranks_above_one_by_summary() {
        let words = |s: &str| fold(s).split_whitespace().map(str::to_string).collect::<Vec<_>>();
        let rank = |typed: &str, title: &str, rest: &str| match_rank(&words(typed), &fold(typed), title, rest);
        assert_eq!(rank("asig", "Asignación por zona", ""), Some(0), "starts with it");
        assert_eq!(rank("zona", "Asignación por zona", ""), Some(1), "has the word in the title");
        assert_eq!(rank("zona por", "Por la zona sur", ""), Some(1), "every word, in any order");
        assert_eq!(rank("redis", "Cola", "usa Redis"), Some(2), "only in the summary");
        assert_eq!(rank("redis zona", "Cola", "usa Redis"), None, "every word has to be somewhere");
        assert_eq!(rank("MODULO", "Módulo de asignación", ""), Some(0), "case and accents do not matter");
    }

    async fn search_for(state: &AppState, project: &str, q: &str, kind: Option<&str>, limit: Option<usize>) -> (StatusCode, serde_json::Value) {
        json_of(search(
            State(state.clone()), Path(project.to_string()),
            Query(SearchQuery { q: Some(q.to_string()), kind: kind.map(str::to_string), limit }),
        ).await).await
    }

    fn titles(json: &serde_json::Value) -> Vec<String> {
        json["items"].as_array().unwrap().iter().map(|i| i["title"].as_str().unwrap().to_string()).collect()
    }

    /// A project with a person known by an alias and an email, a component, a decision, a meeting whose
    /// text mentions Redis, a lesson and something archived; plus a second project's decision.
    async fn searchable() -> (TempDir, AppState, String) {
        let (dir, state, project) = world(None).await;
        state.people.upsert(UID, PersonUpsert {
            id: None, name: Some("Ana Ruiz".into()), aliases: Some(vec!["anita".into()]), emails: Some(vec!["ana@x.co".into()]),
        }).await.unwrap();
        state.components.create(NewComponent {
            user_id: UID.into(), project_id: project.clone(), subtype: None, title: "Módulo de asignación".into(),
            summary: "Reparte los servicios del día".into(), anchors: vec![], created_by: "agent".into(), created_by_name: None, agent_context: None,
        }).await.unwrap();
        saved(&state, &project, "decision", "Asignación automática por zona", serde_json::json!({}), None).await;
        saved(&state, &project, "source", "Reunión con operaciones", serde_json::json!({}), Some("Se habló de usar Redis para la cola")).await;
        saved(&state, &project, "lesson", "Los secretos van en Key Vault", serde_json::json!({}), None).await;
        let archived = saved(&state, &project, "idea", "Asignación vieja archivada", serde_json::json!({}), None).await;
        state.entities.update(UID, &archived, EntityPatch { status: Some("archived".into()), ..Default::default() }).await.unwrap();
        let other = state.projects.create(NewProject {
            user_id: UID.into(), name: "Other".into(), color: None, path: None, description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        let other_decision = saved(&state, &other, "decision", "Asignación de otro proyecto", serde_json::json!({}), None).await;
        // Ana has to do with this project (she decided something in it); Ben only with the other one; Zoe with none.
        let ana = state.people.list(UID).await.unwrap().into_iter().find(|p| p.name == "Ana Ruiz").unwrap().id;
        let decision = state.entities.browse(UID, &project, Some("decision"), 5).await.unwrap().remove(0).id;
        let ben = state.people.upsert(UID, PersonUpsert { id: None, name: Some("Ben Otro".into()), aliases: None, emails: None }).await.unwrap().id;
        state.people.upsert(UID, PersonUpsert { id: None, name: Some("Zoe Sola".into()), aliases: None, emails: None }).await.unwrap();
        for (from, to) in [(decision, ana), (other_decision, ben)] {
            state.entities.add_relation(elodyne_memory::NewRelation {
                user_id: UID.into(), from, to, relation: "decided_by".into(), asserted_by: "agent".into(),
                asserted_by_name: None, confirmation: Confirmation::Confirmed, note: None,
            }).await.unwrap();
        }
        (dir, state, project)
    }

    #[tokio::test]
    async fn a_part_of_a_word_finds_things_of_every_kind_without_accents_or_case() {
        let (_dir, state, project) = searchable().await;
        let (status, json) = search_for(&state, &project, "ASIG", None, None).await;
        assert_eq!(status, StatusCode::OK);
        let found = titles(&json);
        assert!(found.contains(&"Módulo de asignación".to_string()), "a component, by part of a word: {found:?}");
        assert!(found.contains(&"Asignación automática por zona".to_string()));
        assert!(!found.iter().any(|t| t.contains("archivada")), "nothing archived");
        assert!(!found.iter().any(|t| t.contains("otro proyecto")), "nothing of another project");
        let (_, json) = search_for(&state, &project, "modulo", None, None).await;
        assert_eq!(titles(&json)[0], "Módulo de asignación", "without the accent");
    }

    #[tokio::test]
    async fn the_best_match_comes_first_even_when_something_worse_changed_more_recently() {
        let (_dir, state, project) = searchable().await;
        // Saved last, so it is the most recently changed, and it only has the letters in the middle.
        saved(&state, &project, "task", "Reasignación de turnos", serde_json::json!({}), None).await;
        let (_, json) = search_for(&state, &project, "asig", None, None).await;
        let found = titles(&json);
        assert_eq!(found[0], "Asignación automática por zona", "what starts with it, before the newer ones that merely contain it: {found:?}");
        let newer = found.iter().position(|t| t == "Reasignación de turnos").unwrap();
        let older = found.iter().position(|t| t == "Módulo de asignación").unwrap();
        assert!(newer < older, "among those that merely contain it, the newer comes first: {found:?}");

        // Found by its summary only: after everything that matched by name.
        let (_, json) = search_for(&state, &project, "servicios", None, None).await;
        assert_eq!(titles(&json), ["Módulo de asignación"]);
    }

    #[tokio::test]
    async fn a_person_is_found_by_an_alias_or_an_email() {
        let (_dir, state, project) = searchable().await;
        for typed in ["ana", "anita", "ana@x.co", "X.CO"] {
            let (_, json) = search_for(&state, &project, typed, Some("person"), None).await;
            assert_eq!(titles(&json), ["Ana Ruiz"], "typed {typed:?}");
        }
        let (_, json) = search_for(&state, &project, "anita", None, None).await;
        assert!(titles(&json).contains(&"Ana Ruiz".to_string()), "also without a kind");
        let (_, json) = search_for(&state, &project, "anita", Some("component"), None).await;
        assert!(titles(&json).is_empty(), "the kind filter applies");
    }

    #[tokio::test]
    async fn a_project_shows_only_the_people_it_has_to_do_with() {
        let (_dir, state, project) = searchable().await;
        let (_, json) = search_for(&state, &project, "", Some("person"), None).await;
        assert_eq!(titles(&json), ["Ana Ruiz"], "not the other project's Ben, not Zoe who is in none");
        for typed in ["ben", "otro", "zoe", "sola"] {
            let (_, json) = search_for(&state, &project, typed, None, None).await;
            assert!(!titles(&json).iter().any(|t| t == "Ben Otro" || t == "Zoe Sola"), "typed {typed:?}: {:?}", titles(&json));
        }
        let (_, everything) = search_for(&state, &project, "", None, None).await;
        assert!(!titles(&everything).iter().any(|t| t == "Ben Otro" || t == "Zoe Sola"), "{:?}", titles(&everything));
    }

    #[tokio::test]
    async fn the_other_project_sees_its_own_person() {
        let (_dir, state, _project) = searchable().await;
        let other = state.projects.list(UID).await.unwrap().into_iter().find(|p| p.name == "Other").unwrap().id;
        let (_, json) = search_for(&state, &other, "", Some("person"), None).await;
        assert_eq!(titles(&json), ["Ben Otro"]);
    }

    #[tokio::test]
    async fn what_has_the_words_only_inside_its_text_is_found_after_what_matched_by_name() {
        let (_dir, state, project) = searchable().await;
        let (_, json) = search_for(&state, &project, "redis", None, None).await;
        assert_eq!(titles(&json), ["Reunión con operaciones"], "found by what its minutes say");
        assert!(json["items"][0]["content"].is_null(), "and the minutes do not travel");
    }

    #[tokio::test]
    async fn with_nothing_typed_it_lists_the_latest_changed_and_respects_the_kind_and_the_limit() {
        let (_dir, state, project) = searchable().await;
        let (_, json) = search_for(&state, &project, "", None, None).await;
        let all = titles(&json);
        assert_eq!(all.len(), 5, "person, component, decision, meeting and lesson: {all:?}");
        assert_eq!(all[0], "Los secretos van en Key Vault", "the latest changed first");
        assert_eq!(json["truncated"], false);

        let (_, json) = search_for(&state, &project, "", None, Some(2)).await;
        assert_eq!(titles(&json).len(), 2);
        assert_eq!(json["truncated"], true, "there are more than it shows");

        let (_, json) = search_for(&state, &project, "", Some("lesson"), None).await;
        assert_eq!(titles(&json), ["Los secretos van en Key Vault"]);
    }

    #[tokio::test]
    async fn nothing_found_is_an_empty_list_not_an_error() {
        let (_dir, state, project) = searchable().await;
        let (status, json) = search_for(&state, &project, "zzzzqqq", None, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["items"], serde_json::json!([]));
        assert_eq!(json["truncated"], false);
    }

    #[tokio::test]
    async fn a_malformed_search_or_an_unknown_project_is_refused_plainly() {
        let (_dir, state, project) = searchable().await;
        let long = "a".repeat(201);
        let (status, _) = search_for(&state, &project, &long, None, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        for kind in ["person'; DROP", "a b", &"k".repeat(41)] {
            let (status, _) = search_for(&state, &project, "x", Some(kind), None).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "kind {kind:?}");
        }
        let (status, _) = search_for(&state, "no-such-project", "x", None, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        // A silly limit is brought into range instead of refused.
        let (status, json) = search_for(&state, &project, "", None, Some(0)).await;
        assert_eq!((status, titles(&json).len()), (StatusCode::OK, 1));
        let (_, json) = search_for(&state, &project, "", None, Some(10_000)).await;
        assert!(titles(&json).len() <= SEARCH_MAX);
    }
}
