// Home: one card of signals per project, answering "which project needs me today?".
//
//   GET /api/v1/home    every project with its progress, alerts and what others did lately
//
// Read-only and cheap on purpose: it never imports git history (a stale import is shown as
// such) so opening the Home can't stall on a big repository. Signals reuse the goals' own
// computed flags; the `attention` number only orders the cards.
// Design: docs/design/phase-2-living-project-map.md §4.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use chrono::{Duration, Utc};
use serde::Serialize;

use elodyne_memory::{ActivityEvent, ActivityFilter, Goal, GoalStatus, ACTIVITY_KIND_COMMIT};

use crate::state::AppState;

/// Window of "what others did lately", in days.
const RECENT_DAYS: i64 = 7;
const MAX_RECENT_EVENTS: usize = 1000;
/// Own stalled goals named on a card.
const MAX_YOURS_LISTED: usize = 3;
/// Open review items that count towards attention; more than this adds nothing.
const MAX_REVIEWS_COUNTED: usize = 3;

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct GoalCounts {
    /// Leaf goals only: a phase is the sum of its items and would count twice.
    pub total:       usize,
    pub done:        usize,
    pub in_progress: usize,
    pub blocked:     usize,
    pub todo:        usize,
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct Alerts {
    /// Goals where two or more people committed recently.
    pub overlap: usize,
    pub stalled: usize,
    pub blocked: usize,
}

#[derive(Debug, Serialize)]
pub struct YoursStalled {
    pub id:    String,
    pub title: String,
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct OthersRecent {
    pub commits: usize,
    pub people:  usize,
}

#[derive(Debug, Serialize)]
pub struct ProjectSignals {
    pub project_id:       String,
    pub name:             String,
    pub color:            String,
    pub has_folder:       bool,
    pub goals:            GoalCounts,
    pub alerts:           Alerts,
    /// The user's own goals that are in progress but went quiet.
    pub yours_stalled:    Vec<YoursStalled>,
    pub open_reviews:     usize,
    /// Commits by people other than the user in the last `RECENT_DAYS` days.
    pub others:           OthersRecent,
    pub last_activity_at: Option<String>,
    pub last_import_at:   Option<String>,
    /// Orders the cards; zero means nothing needs the user.
    pub attention:        usize,
}

/// Signals of one project, from its already-loaded data (unit-tested without a database).
pub fn project_signals(
    goals:        &[Goal],
    events:       &[ActivityEvent],
    open_reviews: usize,
    self_id:      Option<&str>,
) -> (GoalCounts, Alerts, Vec<YoursStalled>, OthersRecent, usize) {
    let parents: std::collections::HashSet<&str> = goals.iter().filter_map(|g| g.parent_id.as_deref()).collect();
    let mut counts = GoalCounts::default();
    for g in goals.iter().filter(|g| !parents.contains(g.id.as_str())) {
        match g.status {
            GoalStatus::Done => counts.done += 1,
            GoalStatus::InProgress => counts.in_progress += 1,
            GoalStatus::Blocked => counts.blocked += 1,
            GoalStatus::Todo => counts.todo += 1,
            GoalStatus::Dropped => continue,
        }
        counts.total += 1;
    }

    let alerts = Alerts {
        overlap: goals.iter().filter(|g| g.overlap).count(),
        stalled: goals.iter().filter(|g| g.stalled).count(),
        blocked: goals.iter().filter(|g| g.status == GoalStatus::Blocked).count(),
    };

    let yours: Vec<YoursStalled> = self_id.map_or_else(Vec::new, |me| {
        goals.iter()
            .filter(|g| g.status == GoalStatus::InProgress && g.stalled && g.contributor_ids.iter().any(|c| c == me))
            .map(|g| YoursStalled { id: g.id.clone(), title: g.title.clone() })
            .collect()
    });

    // The user's own commits are not news, and merges only integrate someone's work.
    let others_events: Vec<&ActivityEvent> = events.iter()
        .filter(|e| e.kind == ACTIVITY_KIND_COMMIT && !(self_id.is_some() && e.person_id.as_deref() == self_id))
        .collect();
    let people: std::collections::HashSet<&str> = others_events.iter()
        .map(|e| e.person_id.as_deref().unwrap_or(e.author_name.as_str()))
        .collect();
    let others = OthersRecent { commits: others_events.len(), people: people.len() };

    let attention = alerts.blocked * 3
        + alerts.overlap * 3
        + yours.len() * 2
        + alerts.stalled.saturating_sub(yours.len())
        + open_reviews.min(MAX_REVIEWS_COUNTED)
        + usize::from(others.commits > 0);

    (counts, alerts, yours.into_iter().take(MAX_YOURS_LISTED).collect(), others, attention)
}

fn error(e: &dyn std::fmt::Display) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e.to_string() }))).into_response()
}

/// GET /api/v1/home
pub async fn home(State(state): State<AppState>) -> impl IntoResponse {
    let projects = match state.projects.list(&state.user_id).await {
        Ok(p) => p,
        Err(e) => return error(&e),
    };
    let self_id = state.people.get_self(&state.user_id).await.ok().flatten().map(|p| p.id);
    let since = (Utc::now() - Duration::days(RECENT_DAYS)).to_rfc3339();

    let mut cards = Vec::with_capacity(projects.len());
    for p in projects {
        let goals = state.goals.list(&state.user_id, &p.id).await.unwrap_or_default();
        let open_reviews = state.reviews.count_open(&state.user_id, &p.id).await.unwrap_or(0);
        let events = if p.path.is_some() {
            state.activity.list(&state.user_id, &p.id, ActivityFilter {
                since: Some(since.clone()), limit: Some(MAX_RECENT_EVENTS), ..Default::default()
            }).await.unwrap_or_default()
        } else {
            Vec::new()
        };
        let import = state.activity.import_state(&p.id).await.unwrap_or_default();
        let (counts, alerts, yours_stalled, others, attention) =
            project_signals(&goals, &events, open_reviews, self_id.as_deref());
        cards.push(ProjectSignals {
            project_id: p.id, name: p.name, color: p.color, has_folder: p.path.is_some(),
            goals: counts, alerts, yours_stalled, open_reviews, others,
            last_activity_at: events.first().map(|e| e.occurred_at.clone()),
            last_import_at: import.last_import_at,
            attention,
        });
    }
    // Needs-me-first; ties keep the creation order.
    cards.sort_by_key(|c| std::cmp::Reverse(c.attention));
    Json(serde_json::json!(cards)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use elodyne_memory::TaskCounts;

    fn goal(id: &str, parent: Option<&str>, status: GoalStatus) -> Goal {
        Goal {
            id: id.into(), project_id: "p".into(), parent_id: parent.map(Into::into), title: id.into(),
            description: String::new(), status, status_override: None, position: 0, terms: vec![],
            due_date: None, owner_ids: vec![], contributor_ids: vec![], commits: 0, last_activity_at: None,
            tasks: TaskCounts::default(), stalled: false, overlap: false, source: None,
            created_by: "user".into(), created_by_name: None, created_at: None,
        }
    }

    fn commit(person: Option<&str>, name: &str, kind: &str) -> ActivityEvent {
        ActivityEvent {
            sha: format!("{name}{kind}"), kind: kind.into(), author_name: name.into(), author_email: String::new(),
            person_id: person.map(Into::into), occurred_at: "2026-11-20T10:00:00Z".into(), title: "t".into(),
            body: String::new(), files: vec![], files_total: 0, module_ids: vec![], goal_ids: vec![],
        }
    }

    #[test]
    fn counts_only_leaf_goals_and_ignores_dropped_ones() {
        let goals = vec![
            goal("phase", None, GoalStatus::InProgress),
            goal("a", Some("phase"), GoalStatus::Done),
            goal("b", Some("phase"), GoalStatus::InProgress),
            goal("c", Some("phase"), GoalStatus::Dropped),
            goal("solo", None, GoalStatus::Todo),
        ];
        let (counts, ..) = project_signals(&goals, &[], 0, None);
        assert_eq!(counts, GoalCounts { total: 3, done: 1, in_progress: 1, blocked: 0, todo: 1 });
    }

    #[test]
    fn attention_weighs_what_needs_a_decision_and_lists_the_users_own_stalled_goals() {
        let mut overlap = goal("overlap", None, GoalStatus::InProgress);
        overlap.overlap = true;
        let mut mine = goal("mine", None, GoalStatus::InProgress);
        mine.stalled = true;
        mine.contributor_ids = vec!["me".into()];
        let mut theirs = goal("theirs", None, GoalStatus::InProgress);
        theirs.stalled = true;
        theirs.contributor_ids = vec!["ana".into()];
        let blocked = goal("blocked", None, GoalStatus::Blocked);

        let (_, alerts, yours, _, attention) = project_signals(&[overlap, mine, theirs, blocked], &[], 5, Some("me"));
        assert_eq!(alerts, Alerts { overlap: 1, stalled: 2, blocked: 1 });
        assert_eq!(yours.iter().map(|y| y.id.as_str()).collect::<Vec<_>>(), vec!["mine"]);
        // blocked 3 + overlap 3 + own stalled 2 + other stalled 1 + reviews capped at 3 = 12
        assert_eq!(attention, 12);
        assert_eq!(project_signals(&[], &[], 0, Some("me")).4, 0, "a quiet project asks for nothing");
    }

    #[test]
    fn the_users_own_commits_and_merges_are_not_news() {
        let events = vec![
            commit(Some("me"), "Jorge", "commit"),
            commit(Some("ana"), "Ana", "commit"),
            commit(Some("ana"), "Ana", "merge"),
            commit(None, "Visitor", "commit"),
        ];
        let (_, _, _, others, attention) = project_signals(&[], &events, 0, Some("me"));
        assert_eq!(others, OthersRecent { commits: 2, people: 2 });
        assert_eq!(attention, 1);
    }
}
