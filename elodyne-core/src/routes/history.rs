// The project's history, for the History widget: what happened, in the order it happened.
//
//   GET /api/v1/projects/{id}/timeline           dated entities and commits (grouped by person
//                                                and day), newest first, one page at a time
//   GET /api/v1/projects/{id}/timeline/summary   commits per week, milestones, undated entities
//   GET /api/v1/thread?ref=entity:<id>           everything connected to one thing (or to
//   GET /api/v1/thread?shas=<sha>,<sha>          a group of commits), up to three hops
//   GET /api/v1/entities/{id}/connections        one entity and what it connects to
//
// The timeline orders by when a fact happened (`occurred_at`), never by when it was saved;
// entities with no date are listed apart by the summary. People and components are not
// events: they appear through their links. Read-only; the app refreshes it when the canvas
// channel says the memory or the activity changed.

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

use elodyne_memory::{ActivityEvent, ActivityFilter, Entity, Relation, RootRole, TimelineFilter};

use crate::state::AppState;

/// Kinds that are not events.
pub(crate) const NOT_EVENTS: [&str; 3] = ["person", "component", "lesson"];
/// Kinds that end a thread walk: everything touches them.
const HUB_KINDS: [&str; 2] = ["person", "component"];
/// Kinds marked on the activity strip.
const MILESTONE_KINDS: [&str; 4] = ["decision", "source", "error", "idea"];
/// The pseudo-kind that asks for commits.
const COMMITS: &str = "commits";
const ENTITY_PAGE: usize = 100;
const COMMIT_PAGE: usize = 400;
const THREAD_DEPTH: usize = 3;
const MAX_THREAD: usize = 400;
const DEFAULT_WEEKS: i64 = 26;
const UNDATED_LIMIT: usize = 100;

fn error(status: StatusCode, msg: &dyn std::fmt::Display) -> Response {
    (status, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

fn internal(e: &dyn std::fmt::Display) -> Response {
    error(StatusCode::INTERNAL_SERVER_ERROR, e)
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

fn bare_id(reference: &str) -> Option<&str> {
    reference.strip_prefix("entity:")
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct TimelineQuery {
    /// Page cursor: only what happened before it (the previous page's `next_before`).
    pub before: Option<String>,
    /// Comma-separated kinds; `commits` asks for commits. Everything when absent.
    pub kinds:  Option<String>,
    /// Only what this person took part in (entity id).
    pub person: Option<String>,
    /// Text search over entities' titles and summaries and commits' titles.
    pub q:      Option<String>,
    /// Minutes east of UTC.
    pub tz:     Option<i32>,
}

/// A link from a timeline entity to something else.
#[derive(Debug, Serialize)]
struct Link {
    relation:  String,
    /// `outgoing` when the entity is the subject (a decision `came_from` a meeting).
    direction: &'static str,
    #[serde(rename = "ref")]
    reference: String,
    title:     Option<String>,
    kind:      Option<String>,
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
}

/// Where a page stops: the later of the two streams' oldest item, for whichever stream was
/// cut by its page size. Everything after it is complete in both streams.
fn page_cutoff(entities: &[Entity], commits: &[ActivityEvent]) -> Option<String> {
    let entity_cut = (entities.len() == ENTITY_PAGE)
        .then(|| entities.last().and_then(|e| e.occurred_at.clone())).flatten();
    let commit_cut = (commits.len() == COMMIT_PAGE).then(|| commits.last().map(|c| c.occurred_at.clone())).flatten();
    match (entity_cut, commit_cut) {
        (Some(a), Some(b)) => Some(if parse_instant(&a) >= parse_instant(&b) { a } else { b }),
        (a, b) => a.or(b),
    }
}

/// Keeps what is strictly after the cutoff; the next page starts a second after it so facts
/// sharing the cutoff's second come again (the app drops repeats by id). When everything
/// shares that second, the page keeps it all instead of looping.
fn cut_page(entities: &mut Vec<Entity>, commits: &mut Vec<ActivityEvent>, cutoff: Option<&str>) -> Option<String> {
    let cut = cutoff.and_then(parse_instant)?;
    let after = |s: &str| parse_instant(s).is_some_and(|d| d > cut);
    let kept = entities.iter().filter(|e| e.occurred_at.as_deref().is_some_and(after)).count()
        + commits.iter().filter(|c| after(&c.occurred_at)).count();
    if kept == 0 {
        return Some(cut.to_rfc3339());
    }
    entities.retain(|e| e.occurred_at.as_deref().is_some_and(after));
    commits.retain(|c| after(&c.occurred_at));
    Some((cut + Duration::seconds(1)).to_rfc3339())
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
        let files: Vec<String> = list.iter().flat_map(|c| c.files.iter().cloned()).collect();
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

/// The links of each entity of a page, with the title and kind of the other end.
async fn links_for(state: &AppState, entities: &[Entity]) -> Result<HashMap<String, Vec<Link>>, String> {
    let refs: Vec<String> = entities.iter().map(|e| e.id.clone()).collect();
    let relations = state.entities.relations_touching(&state.user_id, &refs).await.map_err(|e| e.to_string())?;
    let others: Vec<String> = relations.iter()
        .flat_map(|r| [r.from_ref.as_str(), r.to_ref.as_str()])
        .filter_map(bare_id).map(str::to_string)
        .collect::<HashSet<_>>().into_iter().collect();
    let known: HashMap<String, Entity> = state.entities.entities_by_ids(&state.user_id, &others).await
        .map_err(|e| e.to_string())?
        .into_iter().map(|e| (e.id.clone(), e)).collect();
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
                title: o.map(|e| e.title.clone()),
                kind: o.map(|e| e.kind.clone()),
            });
        }
    }
    Ok(out)
}

/// GET /api/v1/projects/{id}/timeline
#[allow(clippy::too_many_lines)] // one linear assembly: filters, two streams, the cut, the links
pub async fn timeline(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<TimelineQuery>) -> Response {
    let uid = state.user_id.clone();
    let project = match state.projects.get(&id).await {
        Ok(Some(p)) => p,
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("project '{id}' not found")),
        Err(e) => return internal(&e),
    };
    if let Some(b) = &q.before {
        if parse_instant(b).is_none() {
            return error(StatusCode::BAD_REQUEST, &"before must be an RFC 3339 instant");
        }
    }
    let tz = offset(q.tz);
    let kinds: Option<Vec<String>> = q.kinds.as_deref().map(|k| {
        k.split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()
    });
    let want_commits = kinds.as_ref().is_none_or(|k| k.iter().any(|s| s == COMMITS));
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
                Err(e) => return internal(&e),
            };
            let relations = match state.entities.relations_of(&uid, &person.id).await {
                Ok(r) => r,
                Err(e) => return internal(&e),
            };
            let ids: Vec<String> = relations.iter()
                .flat_map(|r| [r.from_ref.as_str(), r.to_ref.as_str()])
                .filter(|r| *r != person.id)
                .filter_map(bare_id).map(str::to_string).collect();
            (Some(ids), Some(person.emails))
        }
    };

    let refresh = if want_commits { Some(crate::routes::activity::refresh_if_stale(&state, &id).await) } else { None };

    let mut entities = if want_entities {
        match state.entities.timeline(TimelineFilter {
            user_id: uid.clone(),
            project_id: id.clone(),
            before: q.before.clone(),
            kinds: entity_kinds,
            exclude_kinds: NOT_EVENTS.iter().map(|s| (*s).to_string()).collect(),
            ids: person_ids,
            text: text.clone(),
            limit: Some(ENTITY_PAGE),
        }).await {
            Ok(v) => v,
            Err(e) => return internal(&e),
        }
    } else {
        Vec::new()
    };

    let mut commits = if want_commits {
        match state.activity.list(&uid, &id, ActivityFilter {
            until: q.before.clone(),
            author_emails: person_emails,
            limit: Some(COMMIT_PAGE),
            ..Default::default()
        }).await {
            Ok(v) => v,
            Err(e) => return internal(&e),
        }
    } else {
        Vec::new()
    };
    // The page cut is decided on the raw page, before the text filter thins the commits.
    let cutoff = page_cutoff(&entities, &commits);
    let next_before = cut_page(&mut entities, &mut commits, cutoff.as_deref());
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
        Item::Entity { entity: e, links: l }
    }).collect();
    items.extend(group_commits(commits, tz, &names, &components));
    items.sort_by_key(|i| std::cmp::Reverse(parse_instant(i.occurred_at())));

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
}

/// GET /api/v1/projects/{id}/timeline/summary
pub async fn summary(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<SummaryQuery>) -> Response {
    let uid = &state.user_id;
    match state.projects.get(&id).await {
        Ok(Some(_)) => {}
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("project '{id}' not found")),
        Err(e) => return internal(&e),
    }
    let tz = offset(q.tz);
    let weeks = q.weeks.unwrap_or(DEFAULT_WEEKS).clamp(4, 104);
    let today = Utc::now().with_timezone(&tz).date_naive();
    let first_monday = week_start(today) - Duration::weeks(weeks - 1);
    let since = first_monday.and_hms_opt(0, 0, 0).expect("midnight")
        .and_local_timezone(tz).single().map_or_else(|| Utc::now().to_rfc3339(), |d| d.to_rfc3339());

    let times = match state.activity.times_since(uid, &id, &since).await {
        Ok(t) => t,
        Err(e) => return internal(&e),
    };
    let mut counts = vec![0usize; usize::try_from(weeks).unwrap_or(0)];
    for t in &times {
        if let Some(d) = parse_instant(t) {
            let day = d.with_timezone(&tz).date_naive();
            if let Ok(i) = usize::try_from((day - first_monday).num_days() / 7) {
                if let Some(c) = counts.get_mut(i) { *c += 1; }
            }
        }
    }
    let week_list: Vec<serde_json::Value> = counts.iter().enumerate().map(|(i, n)| serde_json::json!({
        "start": (first_monday + Duration::weeks(i64::try_from(i).unwrap_or(0))).to_string(),
        "commits": n,
    })).collect();

    let milestones = match state.entities.timeline(TimelineFilter {
        user_id: uid.clone(),
        project_id: id.clone(),
        kinds: Some(MILESTONE_KINDS.iter().map(|s| (*s).to_string()).collect()),
        limit: Some(elodyne_memory::entity_store::MAX_TIMELINE_LIMIT),
        ..Default::default()
    }).await {
        Ok(v) => v,
        Err(e) => return internal(&e),
    };
    let since_instant = parse_instant(&since);
    let milestones: Vec<serde_json::Value> = milestones.into_iter()
        .filter(|e| e.occurred_at.as_deref().and_then(parse_instant) >= since_instant)
        .map(|e| serde_json::json!({
            "id": e.id, "kind": e.kind, "subtype": e.subtype, "title": e.title,
            "occurred_at": e.occurred_at, "occurred_day_only": e.occurred_day_only,
        }))
        .collect();

    let exclude: Vec<String> = NOT_EVENTS.iter().map(|s| (*s).to_string()).collect();
    let undated = match state.entities.undated(uid, &id, &exclude, UNDATED_LIMIT).await {
        Ok(v) => v,
        Err(e) => return internal(&e),
    };
    Json(serde_json::json!({ "weeks": week_list, "milestones": milestones, "undated": undated })).into_response()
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
    /// Comma-separated full shas: a group of commits.
    pub shas:      Option<String>,
}

/// Does a stored commit reference (`commit:<prefix>`) name this sha?
fn names_commit(reference: &str, sha: &str) -> bool {
    reference.strip_prefix("commit:").is_some_and(|p| p.len() >= 4 && sha.starts_with(&p.to_lowercase()))
}

/// Everything within `THREAD_DEPTH` hops of the start, without walking through people or
/// components (they connect everything). People and components reached are included.
async fn walk(state: &AppState, start: Vec<String>) -> Result<Vec<String>, String> {
    let uid = &state.user_id;
    let mut seen: HashSet<String> = start.iter().cloned().collect();
    let mut order: Vec<String> = start.clone();
    let mut frontier = start;
    for _ in 0..THREAD_DEPTH {
        if frontier.is_empty() || seen.len() >= MAX_THREAD {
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
    let start: Vec<String> = if let Some(r) = q.reference.as_deref().filter(|r| r.starts_with("entity:")) {
        vec![r.to_string()]
    } else if let Some(shas) = q.shas.as_deref() {
        let shas: Vec<String> = shas.split(',').map(|s| s.trim().to_lowercase()).filter(|s| s.len() >= 7).collect();
        let relations = match state.entities.commit_relations(&state.user_id).await {
            Ok(r) => r,
            Err(e) => return internal(&e),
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

/// GET /api/v1/entities/{id}/connections
pub async fn connections(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let uid = &state.user_id;
    let entity = match state.entities.get(uid, &id).await {
        Ok(Some(e)) => e,
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("entity '{id}' not found")),
        Err(e) => return error(StatusCode::BAD_REQUEST, &e),
    };
    let connections = match state.entities.connections(uid, &entity.id).await {
        Ok(c) => c,
        Err(e) => return internal(&e),
    };
    let mut out = Vec::with_capacity(connections.len());
    for c in connections {
        let commit = match c.other_ref.strip_prefix("commit:") {
            Some(prefix) => state.activity.find_by_sha_prefix(uid, prefix).await.ok().flatten().map(|e| serde_json::json!({
                "sha": e.sha, "title": e.title, "author": e.author_name, "occurred_at": e.occurred_at,
            })),
            None => None,
        };
        out.push(serde_json::json!({
            "relation": c.relation.relation,
            "direction": c.direction,
            "confirmation": c.relation.confirmation,
            "ref": c.other_ref,
            "other": c.other,
            "commit": commit,
        }));
    }
    Json(serde_json::json!({ "entity": entity, "connections": out })).into_response()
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

    #[test]
    fn a_short_page_has_no_cutoff() {
        assert_eq!(page_cutoff(&[entity("2026-11-20T10:00:00+00:00")], &[]), None);
    }

    #[test]
    fn a_full_stream_cuts_the_page_and_the_next_page_repeats_its_second() {
        let commits: Vec<ActivityEvent> = (0..COMMIT_PAGE).map(|i| {
            commit(&format!("{i:07}"), &format!("2026-11-{:02}T12:00:00+00:00", 28 - (i * 20 / COMMIT_PAGE)), "a@x")
        }).collect();
        let oldest = commits.last().unwrap().occurred_at.clone();
        let mut entities = vec![entity("2026-11-25T09:00:00+00:00"), entity("2026-10-01T09:00:00+00:00")];
        let mut commits = commits;
        let cutoff = page_cutoff(&entities, &commits);
        assert_eq!(cutoff.as_deref(), Some(oldest.as_str()));
        let next = cut_page(&mut entities, &mut commits, cutoff.as_deref()).unwrap();
        // The October decision is older than what the commits cover: it waits for the next page.
        assert_eq!(entities.len(), 1);
        assert!(commits.iter().all(|c| c.occurred_at > oldest));
        assert!(parse_instant(&next) > parse_instant(&oldest));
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
    fn a_commit_reference_matches_by_prefix() {
        assert!(names_commit("commit:abc1234", "abc1234def5678"));
        assert!(names_commit("commit:ABC1234", "abc1234def5678"));
        assert!(!names_commit("commit:abc", "abc1234def5678"), "too short to be trusted");
        assert!(!names_commit("entity:abc1234", "abc1234def5678"));
    }
}
