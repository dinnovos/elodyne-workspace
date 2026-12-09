// The neighbourhood of one entity, for the Relations graph:
//
//   GET /api/v1/entities/{id}/graph[?depth=2][&archived=true]
//
// Answers `{ center, nodes, edges, truncated, depth }`: the entities within `depth` hops of the
// centre (without their full text) and every relation among them. The walk does not go *through*
// people or components (everything touches them, they would swallow the graph); they appear as
// nodes when reached, and the relations they have with the other nodes are kept, except one between
// two of them (the final read leaves hubs out of what it looks up, so that a person with thousands
// of relations is not read whole). Commits are not nodes. The size is capped (`MAX_GRAPH_NODES`),
// the cap is applied before the entities are read, and `truncated` says when something was left
// out. Read-only.

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use serde::{Deserialize, Serialize};

use elodyne_memory::{Entity, Relation};

use super::history::{bare_id, error, light, memory_error, HUB_KINDS};
use crate::state::AppState;

/// Hops walked when the caller does not say.
const DEFAULT_DEPTH: usize = 2;
const MAX_DEPTH: usize = 3;
/// Entities in one graph, the centre included: more would not be readable in a scene.
pub(crate) const MAX_GRAPH_NODES: usize = 150;

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GraphQuery {
    /// Hops from the centre, 1 to `MAX_DEPTH`.
    pub depth:    Option<usize>,
    /// Also what was archived.
    pub archived: Option<bool>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Edge {
    pub id:           String,
    pub from:         String,
    pub to:           String,
    pub relation:     String,
    pub confirmation: String,
}

fn valid_depth(depth: Option<usize>) -> Result<usize, String> {
    let depth = depth.unwrap_or(DEFAULT_DEPTH);
    if (1..=MAX_DEPTH).contains(&depth) {
        Ok(depth)
    } else {
        Err(format!("depth must be between 1 and {MAX_DEPTH}"))
    }
}

/// The entity references at the far end of `relations` that are not in `known`, in the order
/// they were found, once each. References to anything else (commits) are skipped.
pub(crate) fn new_entity_refs(relations: &[Relation], known: &HashSet<String>) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut listed: HashSet<&str> = HashSet::new();
    for relation in relations {
        for reference in [&relation.from_ref, &relation.to_ref] {
            if bare_id(reference).is_some() && !known.contains(reference) && listed.insert(reference.as_str()) {
                found.push(reference.clone());
            }
        }
    }
    found
}

/// The relations with both ends among `nodes`, each once (a relation between two looked-up
/// references is returned by both of the store's queries).
pub(crate) fn edges_among(relations: &[Relation], nodes: &HashSet<String>) -> Vec<Edge> {
    let mut listed: HashSet<&str> = HashSet::new();
    relations.iter()
        .filter(|r| nodes.contains(&r.from_ref) && nodes.contains(&r.to_ref))
        .filter(|r| listed.insert(r.id.as_str()))
        .map(|r| Edge {
            id: r.id.clone(), from: r.from_ref.clone(), to: r.to_ref.clone(),
            relation: r.relation.clone(), confirmation: r.confirmation.clone(),
        })
        .collect()
}

fn is_hub(entity: &Entity) -> bool {
    HUB_KINDS.contains(&entity.kind.as_str())
}

/// GET /api/v1/entities/{id}/graph
pub async fn neighbourhood(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<GraphQuery>) -> Response {
    let depth = match valid_depth(q.depth) {
        Ok(d) => d,
        Err(msg) => return error(StatusCode::BAD_REQUEST, &msg),
    };
    let with_archived = q.archived.unwrap_or(false);
    let uid = &state.user_id;
    let center = match state.entities.get(uid, &id).await {
        Ok(Some(e)) => e,
        Ok(None) => return error(StatusCode::NOT_FOUND, &format!("entity '{id}' not found")),
        Err(e) => return memory_error(&e),
    };

    let center_ref = center.id.clone();
    // Everything already looked at, kept or not, so nothing is fetched twice.
    let mut visited: HashSet<String> = HashSet::from([center_ref.clone()]);
    let mut members: HashSet<String> = HashSet::from([center_ref.clone()]);
    let mut nodes: Vec<Entity> = vec![center];
    let mut frontier: Vec<String> = vec![center_ref.clone()];
    let mut truncated = false;

    for _ in 0..depth {
        if frontier.is_empty() {
            break;
        }
        let relations = match state.entities.relations_touching(uid, &frontier).await {
            Ok(r) => r,
            Err(e) => return memory_error(&e),
        };
        let mut candidates = new_entity_refs(&relations, &visited);
        // Only as many as can still be kept are read: a thing with thousands of relations costs the same as one with a few.
        let room = MAX_GRAPH_NODES.saturating_sub(nodes.len());
        if candidates.len() > room {
            candidates.truncate(room);
            truncated = true;
        }
        visited.extend(candidates.iter().cloned());
        let ids: Vec<String> = candidates.iter().filter_map(|r| bare_id(r)).map(str::to_string).collect();
        let mut fetched = match state.entities.entities_by_ids(uid, &ids).await {
            Ok(v) => v,
            Err(e) => return memory_error(&e),
        };
        // Keep the order the relations gave, not the store's.
        let order: HashMap<&str, usize> = candidates.iter().enumerate().map(|(i, c)| (c.as_str(), i)).collect();
        fetched.sort_by_key(|e| order.get(e.id.as_str()).copied().unwrap_or(usize::MAX));
        frontier = Vec::new();
        for entity in fetched.into_iter().filter(|e| with_archived || e.status != "archived") {
            members.insert(entity.id.clone());
            if !is_hub(&entity) {
                frontier.push(entity.id.clone());
            }
            nodes.push(entity);
        }
        if truncated {
            break;
        }
    }
    if truncated {
        tracing::debug!(center = %center_ref, nodes = nodes.len(), "graph neighbourhood cut at the node cap");
    }

    // One more read for the relations between the members themselves (two entities on the last
    // ring can be related to each other). Hubs are not looked up: a relation of theirs with
    // another member is found from that member's side.
    let lookup: Vec<String> = nodes.iter().filter(|e| !is_hub(e)).map(|e| e.id.clone()).collect();
    let edges = match state.entities.relations_touching(uid, &lookup).await {
        Ok(r) => edges_among(&r, &members),
        Err(e) => return memory_error(&e),
    };
    let nodes: Vec<Entity> = nodes.into_iter().map(light).collect();
    Json(serde_json::json!({
        "center": center_ref, "nodes": nodes, "edges": edges, "truncated": truncated, "depth": depth,
    })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    use elodyne_memory::{Confirmation, CreateOutcome, NewEntity, NewProject, NewRelation};
    use tempfile::TempDir;

    const UID: &str = "u";

    fn relation(id: &str, from: &str, to: &str) -> Relation {
        Relation {
            id: id.into(), from_ref: from.into(), to_ref: to.into(), relation: "related_to".into(),
            asserted_by: "agent".into(), asserted_by_name: None, confirmation: "confirmed".into(),
            note: None, created_at: "2026-12-01T10:00:00+00:00".into(),
        }
    }

    fn set(refs: &[&str]) -> HashSet<String> {
        refs.iter().map(|r| (*r).to_string()).collect()
    }

    #[test]
    fn depth_defaults_to_two_and_must_be_in_range() {
        assert_eq!(valid_depth(None), Ok(2));
        assert_eq!(valid_depth(Some(1)), Ok(1));
        assert_eq!(valid_depth(Some(3)), Ok(3));
        assert!(valid_depth(Some(0)).is_err());
        assert!(valid_depth(Some(4)).is_err());
    }

    #[test]
    fn new_refs_skip_what_is_known_commits_and_repeats() {
        let relations = vec![
            relation("r1", "entity:a", "entity:b"),
            relation("r2", "entity:a", "commit:abc1234"),
            relation("r3", "entity:c", "entity:a"),
            relation("r4", "entity:b", "entity:c"),
        ];
        let found = new_entity_refs(&relations, &set(&["entity:a"]));
        assert_eq!(found, vec!["entity:b".to_string(), "entity:c".to_string()]);
    }

    #[test]
    fn edges_keep_only_both_ends_in_the_graph_and_once() {
        let relations = vec![
            relation("r1", "entity:a", "entity:b"),
            relation("r1", "entity:a", "entity:b"),
            relation("r2", "entity:b", "entity:outside"),
            relation("r3", "entity:a", "commit:abc1234"),
            relation("r4", "entity:c", "entity:b"),
        ];
        let edges = edges_among(&relations, &set(&["entity:a", "entity:b", "entity:c"]));
        let ids: Vec<&str> = edges.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["r1", "r4"]);
        assert_eq!((edges[1].from.as_str(), edges[1].to.as_str()), ("entity:c", "entity:b"), "direction is kept");
    }

    // ---- the route over a real store ----

    async fn json_of(resp: Response) -> (StatusCode, serde_json::Value) {
        let status = resp.status();
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
    }

    async fn world() -> (TempDir, AppState, String) {
        let dir = TempDir::new().unwrap();
        let state = AppState::for_tests(dir.path()).await;
        let project = state.projects.create(NewProject {
            user_id: UID.into(), name: "Albi".into(), color: None, path: None,
            description: None, stack: None, conventions: None,
        }).await.unwrap().id;
        (dir, state, project)
    }

    async fn saved(state: &AppState, project: &str, kind: &str, title: &str) -> String {
        let outcome = state.entities.create(NewEntity {
            user_id: UID.into(), project_id: Some(project.into()), kind: kind.into(), subtype: None, title: title.into(),
            summary: "a summary".into(), content: Some("the long text".into()), status: None,
            confirmation: Confirmation::Confirmed, occurred_at: None, origin: serde_json::json!({}),
            fields: serde_json::json!({}), created_by: "agent".into(), created_by_name: None, agent_context: Some("ctx".into()),
        }, true).await.unwrap();
        match outcome {
            CreateOutcome::Created(e) => e.id,
            CreateOutcome::Similar(_) => panic!("unexpected duplicate"),
        }
    }

    async fn link(state: &AppState, from: &str, to: &str) {
        state.entities.add_relation(NewRelation {
            user_id: UID.into(), from: from.into(), to: to.into(), relation: "related_to".into(),
            asserted_by: "agent".into(), asserted_by_name: None, confirmation: Confirmation::Confirmed, note: None,
        }).await.unwrap();
    }

    fn ids_of(json: &serde_json::Value) -> Vec<String> {
        json["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect()
    }

    fn query(depth: Option<usize>, archived: Option<bool>) -> Query<GraphQuery> {
        Query(GraphQuery { depth, archived })
    }

    #[tokio::test]
    async fn the_graph_has_the_neighbours_within_depth_and_the_edges_among_them() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        let b = saved(&state, &project, "task", "B").await;
        let c = saved(&state, &project, "task", "C").await;
        let d = saved(&state, &project, "task", "D").await;
        link(&state, &a, &b).await;
        link(&state, &b, &c).await;
        link(&state, &c, &d).await;
        link(&state, &c, &b).await; // a second, opposite relation between the same two

        let (status, json) = json_of(neighbourhood(State(state.clone()), Path(a.clone()), query(Some(2), None)).await).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["center"], a.as_str());
        assert_eq!(ids_of(&json), vec![a.clone(), b.clone(), c.clone()], "two hops, nearest first; D is three away");
        assert_eq!(json["edges"].as_array().unwrap().len(), 3, "A-B, B-C and C-B; C-D leaves the graph");
        assert_eq!(json["truncated"], false);
        assert_eq!(json["depth"], 2);
        assert!(json["nodes"][0]["content"].is_null() && json["nodes"][0]["agent_context"].is_null(), "no full text");

        let (_, json) = json_of(neighbourhood(State(state.clone()), Path(a.clone()), query(Some(1), None)).await).await;
        assert_eq!(ids_of(&json), vec![a.clone(), b.clone()]);

        let (_, json) = json_of(neighbourhood(State(state), Path(a.clone()), query(Some(3), None)).await).await;
        assert_eq!(ids_of(&json).len(), 4, "three hops reach D");
    }

    #[tokio::test]
    async fn two_entities_on_the_last_ring_keep_the_relation_between_them() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        let b = saved(&state, &project, "task", "B").await;
        let c = saved(&state, &project, "task", "C").await;
        link(&state, &a, &b).await;
        link(&state, &a, &c).await;
        link(&state, &b, &c).await;

        let (_, json) = json_of(neighbourhood(State(state), Path(a), query(Some(1), None)).await).await;
        assert_eq!(json["edges"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn a_person_is_a_node_but_the_walk_does_not_go_through_them() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        let ana = saved(&state, &project, "person", "Ana").await;
        let stranger = saved(&state, &project, "task", "Someone else's task").await;
        link(&state, &a, &ana).await;
        link(&state, &stranger, &ana).await;

        let (_, json) = json_of(neighbourhood(State(state), Path(a.clone()), query(Some(3), None)).await).await;
        let ids = ids_of(&json);
        assert!(ids.contains(&ana), "the person is shown");
        assert!(!ids.contains(&stranger), "what only she connects to is not pulled in");
    }

    #[tokio::test]
    async fn a_component_is_a_hub_too_and_keeps_its_relation_with_a_member() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        let module = saved(&state, &project, "component", "Assignment module").await;
        let other = saved(&state, &project, "task", "Another task").await;
        link(&state, &a, &module).await;
        link(&state, &other, &module).await;
        link(&state, &a, &other).await;

        let (_, json) = json_of(neighbourhood(State(state), Path(a.clone()), query(Some(3), None)).await).await;
        assert_eq!(ids_of(&json).len(), 3);
        assert_eq!(json["edges"].as_array().unwrap().len(), 3, "the hub's edges are found from the other members' side");
    }

    #[tokio::test]
    async fn starting_from_a_person_does_walk_out_of_them() {
        let (_dir, state, project) = world().await;
        let ana = saved(&state, &project, "person", "Ana").await;
        let a = saved(&state, &project, "decision", "A").await;
        link(&state, &a, &ana).await;

        let (_, json) = json_of(neighbourhood(State(state), Path(ana.clone()), query(Some(1), None)).await).await;
        assert_eq!(ids_of(&json), vec![ana, a]);
    }

    #[tokio::test]
    async fn archived_entities_only_come_when_asked() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        let b = saved(&state, &project, "task", "B").await;
        link(&state, &a, &b).await;
        state.entities.update(UID, &b, elodyne_memory::EntityPatch {
            status: Some("archived".into()), ..Default::default()
        }).await.unwrap();

        let (_, json) = json_of(neighbourhood(State(state.clone()), Path(a.clone()), query(None, None)).await).await;
        assert_eq!(ids_of(&json), vec![a.clone()]);
        assert_eq!(json["edges"], serde_json::json!([]), "no edge to something that is not shown");

        let (_, json) = json_of(neighbourhood(State(state), Path(a.clone()), query(None, Some(true))).await).await;
        assert_eq!(ids_of(&json), vec![a, b]);
    }

    #[tokio::test]
    async fn a_commit_reference_is_not_a_node() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        link(&state, &a, "commit:abc1234").await;

        let (_, json) = json_of(neighbourhood(State(state), Path(a.clone()), query(None, None)).await).await;
        assert_eq!(ids_of(&json), vec![a]);
        assert_eq!(json["edges"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn the_graph_is_capped_and_says_so() {
        let (_dir, state, project) = world().await;
        let hub = saved(&state, &project, "decision", "Hub").await;
        for i in 0..(MAX_GRAPH_NODES + 5) {
            let leaf = saved(&state, &project, "task", &format!("Leaf {i}")).await;
            link(&state, &hub, &leaf).await;
        }
        let (_, json) = json_of(neighbourhood(State(state), Path(hub), query(Some(1), None)).await).await;
        assert_eq!(ids_of(&json).len(), MAX_GRAPH_NODES);
        assert_eq!(json["truncated"], true);
        assert_eq!(json["edges"].as_array().unwrap().len(), MAX_GRAPH_NODES - 1, "the hub and each leaf that was kept");
    }

    #[tokio::test]
    async fn a_bad_depth_or_an_unknown_entity_is_refused() {
        let (_dir, state, project) = world().await;
        let a = saved(&state, &project, "decision", "A").await;
        let (status, _) = json_of(neighbourhood(State(state.clone()), Path(a.clone()), query(Some(0), None)).await).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, _) = json_of(neighbourhood(State(state.clone()), Path(a), query(Some(9), None)).await).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, _) = json_of(neighbourhood(State(state), Path("entity:00000000-0000-0000-0000-000000000000".into()), query(None, None)).await).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
}
