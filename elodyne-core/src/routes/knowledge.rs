// Knowledge graph REST endpoints.
//
//   GET    /api/v1/knowledge/nodes               list nodes
//   POST   /api/v1/knowledge/nodes               create node
//   GET    /api/v1/knowledge/nodes/:id           get node by id
//   PATCH  /api/v1/knowledge/nodes/:id           update node
//   DELETE /api/v1/knowledge/nodes/:id           archive node
//   GET    /api/v1/knowledge/nodes/:id/edges     outgoing links
//   GET    /api/v1/knowledge/nodes/:id/backlinks incoming links
//   POST   /api/v1/knowledge/links               create link
//   DELETE /api/v1/knowledge/links/:id           delete link
//   GET    /api/v1/knowledge/search              full-text search
//   GET    /api/v1/knowledge/graph               full graph (nodes + edges)
//   GET    /api/v1/knowledge/graph/:id/local     local ego-network
//   GET    /api/v1/knowledge/stats               graph statistics
//   GET    /api/v1/knowledge/daily/:date         get or create daily note

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    KnowledgeNode, MemoryError, NewKnowledgeNode, NodeFilter, NodePatch, NodeType, RelationType,
    SearchScope, TreeNode,
};

use crate::state::AppState;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MAX_TITLE_LEN:      usize = 500;
const MAX_CONTENT_LEN:    usize = 200_000;
const MAX_PROPERTIES_LEN: usize = 20_000;

/// Shared by the REST `knowledge_node` boundary and the `knowledge_save` MCP tool.
pub(crate) fn validate_properties(properties: &Option<serde_json::Value>) -> Result<(), String> {
    let Some(v) = properties else { return Ok(()) };
    if !v.is_object() {
        return Err("'properties' must be a JSON object".to_string());
    }
    if serde_json::to_string(v).map(|s| s.len()).unwrap_or(0) > MAX_PROPERTIES_LEN {
        return Err(format!("'properties' exceeds {MAX_PROPERTIES_LEN} bytes serialized"));
    }
    Ok(())
}

fn internal_error(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

fn not_found(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::NOT_FOUND,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

fn bad_request(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

/// Thin wrapper around the global `broadcast_data_changed` helper —
/// kept for callers that already use the named function.
pub fn broadcast_knowledge_changed(channel: &crate::routes::canvas::CanvasChannel) {
    crate::routes::canvas::broadcast_data_changed(channel, "knowledge");
}

/// Returns the node only when it belongs to the current user; treats other-user nodes as 404.
async fn get_node_for_user(state: &AppState, id: &str) -> Result<Option<KnowledgeNode>, MemoryError> {
    match state.store.get_node(id).await? {
        Some(node) if node.user_id == state.user_id => Ok(Some(node)),
        _ => Ok(None),
    }
}

/// Generates the embedding for a node's `title + content`, using whichever provider is
/// currently active. Returns `None` (never an error) when no provider is configured or the
/// provider call fails — a save must never be blocked by an embeddings-API hiccup. Shared
/// by the REST handlers below and the `knowledge_save`/`knowledge_update` MCP tools.
pub(crate) async fn embed_node_text(state: &AppState, title: &str, content: &str) -> Option<Vec<f32>> {
    let provider = state.embedding_provider.read().await.clone()?;
    let text = format!("{title}\n\n{content}");
    match provider.embed(&text).await {
        Ok(v) => Some(v),
        Err(e) => {
            tracing::warn!(error = %e, "embedding generation failed, saving without vector");
            None
        }
    }
}

/// Computes the `NodePatch.embedding` for an update. Only when `title` or `content` is part
/// of the patch does the text change — a tags/status/properties-only edit returns `None`
/// ("keep the stored vector") without paying for an embedding call. When the text does
/// change, the result is `Some(new_vector)`, or `Some(None)` if no vector could be computed
/// (no provider, provider down): the old vector describes the old text, so it must be
/// cleared rather than kept. Shared by the REST `update_node` handler and the
/// `knowledge_update` MCP tool so the "fetch current node, fill in the unchanged half"
/// logic isn't duplicated between the two call sites.
pub(crate) async fn embed_for_update(
    state: &AppState,
    id: &str,
    title: Option<&str>,
    content: Option<&str>,
) -> Option<Option<Vec<f32>>> {
    if title.is_none() && content.is_none() {
        return None;
    }
    // Node missing or not owned: the update itself will report that; nothing to embed.
    let current = get_node_for_user(state, id).await.ok().flatten()?;
    let title = title.unwrap_or(&current.title);
    let content = content.unwrap_or(&current.content);
    Some(embed_node_text(state, title, content).await)
}

// ---------------------------------------------------------------------------
// Request/Response types
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListNodesQuery {
    pub user_id: Option<String>,
    pub node_type: Option<String>,
    pub tag: Option<String>,
    pub status: Option<String>,
    pub title_contains: Option<String>,
    pub project_id: Option<String>,
    /// Only nodes belonging to this module (`knowledge_node:<uuid>`).
    pub module_id: Option<String>,
    /// Only nodes authored by this person (`knowledge_node:<uuid>`).
    pub author_id: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q: String,
    pub user_id: Option<String>,
    pub limit: Option<usize>,
    pub project_id: Option<String>,
    pub module_id: Option<String>,
    pub author_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GraphQuery {
    pub user_id: Option<String>,
    pub project_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LocalGraphQuery {
    pub depth: Option<u8>,
}

#[derive(Debug, Deserialize)]
pub struct CreateNodeRequest {
    pub title: String,
    pub content: Option<String>,
    pub node_type: Option<String>,
    pub tags: Option<Vec<String>>,
    pub aliases: Option<Vec<String>>,
    pub properties: Option<serde_json::Value>,
    pub user_id: Option<String>,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    /// Modules of the node's project, by id or name.
    pub module_ids: Option<Vec<String>>,
    /// Who decided / did it: person id, email, name or "self". Defaults to the user.
    pub author: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNodeRequest {
    pub title: Option<String>,
    pub content: Option<String>,
    pub node_type: Option<String>,
    pub status: Option<String>,
    pub tags: Option<Vec<String>>,
    pub aliases: Option<Vec<String>>,
    pub properties: Option<serde_json::Value>,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    /// Replaces the node's modules (ids or names of modules in the node's project).
    pub module_ids: Option<Vec<String>>,
    /// Person reference; `null` clears the author.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub author: Option<Option<String>>,
}

/// Distinguishes an absent field (`None`) from an explicit `null` (`Some(None)`).
fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}


#[derive(Debug, Deserialize)]
pub struct CreateLinkRequest {
    pub from_id: String,
    pub to_id: String,
    #[serde(alias = "relation_type")]
    pub relation: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchHitResponse {
    pub node: KnowledgeNode,
    pub score: f32,
    pub highlights: Option<String>,
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/// GET /api/v1/knowledge/nodes
pub async fn list_nodes(
    State(state): State<AppState>,
    Query(q): Query<ListNodesQuery>,
) -> impl IntoResponse {
    let uid = q.user_id.unwrap_or_else(|| state.user_id.clone());
    let limit = Some(q.limit.unwrap_or(200).min(1000));
    let filter = NodeFilter {
        user_id: Some(uid),
        node_type: q.node_type,
        tag: q.tag,
        status: q.status,
        title_contains: q.title_contains,
        project_id: q.project_id,
        module_id: q.module_id,
        author_id: q.author_id,
        limit,
        offset: q.offset,
    };
    match state.store.list_nodes(filter).await {
        Ok(nodes) => {
            let count = nodes.len();
            (StatusCode::OK, Json(serde_json::json!({ "nodes": nodes, "count": count }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// POST /api/v1/knowledge/nodes
pub async fn create_node(
    State(state): State<AppState>,
    Json(body): Json<CreateNodeRequest>,
) -> impl IntoResponse {
    if body.title.len() > MAX_TITLE_LEN {
        return bad_request(format!("title exceeds {MAX_TITLE_LEN} characters")).into_response();
    }
    if body.content.as_deref().unwrap_or("").len() > MAX_CONTENT_LEN {
        return bad_request(format!("content exceeds {MAX_CONTENT_LEN} characters")).into_response();
    }
    if let Err(e) = validate_properties(&body.properties) {
        return bad_request(e).into_response();
    }
    let node_type = match NodeType::try_from(body.node_type.as_deref().unwrap_or("atomic")) {
        Ok(t) => t,
        Err(e) => return bad_request(e).into_response(),
    };
    if node_type == NodeType::Project {
        return bad_request("use POST /api/v1/projects to create project nodes").into_response();
    }
    if node_type == NodeType::Module {
        return bad_request("use POST /api/v1/projects/:id/modules to create modules").into_response();
    }
    if node_type == NodeType::Goal {
        return bad_request("use POST /api/v1/projects/:id/goals to create goals").into_response();
    }
    let user_id = body.user_id.unwrap_or_else(|| state.user_id.clone());
    let module_ids = match state.modules
        .resolve_module_refs(&user_id, body.project_id.as_deref(), &body.module_ids.unwrap_or_default())
        .await
    {
        Ok(ids) => ids,
        Err(e) => return bad_request(e).into_response(),
    };
    // What the user creates in the UI is theirs unless another author is named.
    let author_id = match body.author.as_deref() {
        Some(reference) => crate::routes::people::resolve_author_ref(&state, reference).await,
        None => crate::routes::people::self_person_id(&state).await,
    };
    let author_id = match author_id {
        Ok(id) => Some(id),
        Err(e) => return bad_request(e).into_response(),
    };
    let title = body.title;
    let content = body.content.unwrap_or_default();
    let embedding = embed_node_text(&state, &title, &content).await;
    let new_node = NewKnowledgeNode {
        title,
        content,
        node_type,
        tags: body.tags.unwrap_or_default(),
        aliases: body.aliases.unwrap_or_default(),
        properties: body.properties.unwrap_or_else(|| serde_json::Value::Object(Default::default())),
        embedding,
        user_id,
        project_id: body.project_id,
        parent_id: body.parent_id,
        module_ids,
        author_id,
        created_by: None,
        created_by_name: None,
        agent_context: None,
    };
    match state.store.create_node(new_node).await {
        Ok(node) => {
            broadcast_knowledge_changed(&state.canvas_channel);
            match serde_json::to_value(node) {
                Ok(v) => (StatusCode::CREATED, Json(v)).into_response(),
                Err(e) => internal_error(e).into_response(),
            }
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/nodes/:id
pub async fn get_node(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match get_node_for_user(&state, &id).await {
        Ok(Some(node)) => match serde_json::to_value(node) {
            Ok(v) => (StatusCode::OK, Json(v)).into_response(),
            Err(e) => internal_error(e).into_response(),
        },
        Ok(None) => not_found(format!("node {id} not found")).into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

/// PATCH /api/v1/knowledge/nodes/:id
pub async fn update_node(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<UpdateNodeRequest>,
) -> impl IntoResponse {
    if body.title.as_deref().unwrap_or("").len() > MAX_TITLE_LEN {
        return bad_request(format!("title exceeds {MAX_TITLE_LEN} characters")).into_response();
    }
    if body.content.as_deref().unwrap_or("").len() > MAX_CONTENT_LEN {
        return bad_request(format!("content exceeds {MAX_CONTENT_LEN} characters")).into_response();
    }
    if let Err(e) = validate_properties(&body.properties) {
        return bad_request(e).into_response();
    }
    if let Some(nt) = &body.node_type {
        if nt == "project" || nt == "module" || nt == "goal" {
            return bad_request(format!(
                "node_type '{nt}' cannot be set via this endpoint; use the projects/modules API"
            )).into_response();
        }
        if let Err(e) = NodeType::try_from(nt.as_str()) {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(serde_json::json!({ "error": e })),
            ).into_response();
        }
    }

    let module_ids = match body.module_ids {
        None => None,
        Some(refs) => {
            let current = match get_node_for_user(&state, &id).await {
                Ok(Some(node)) => node,
                Ok(None) => return not_found(format!("node {id} not found")).into_response(),
                Err(e) => return internal_error(e).into_response(),
            };
            let project_id = body.project_id.as_deref().or(current.project_id.as_deref());
            match state.modules.resolve_module_refs(&state.user_id, project_id, &refs).await {
                Ok(ids) => Some(ids),
                Err(e) => return bad_request(e).into_response(),
            }
        }
    };

    let author_id = match body.author {
        None => None,
        Some(None) => Some(None),
        Some(Some(reference)) => match crate::routes::people::resolve_author_ref(&state, &reference).await {
            Ok(id) => Some(Some(id)),
            Err(e) => return bad_request(e).into_response(),
        },
    };

    let embedding = embed_for_update(&state, &id, body.title.as_deref(), body.content.as_deref()).await;

    let patch = NodePatch {
        title: body.title,
        content: body.content,
        node_type: body.node_type,
        status: body.status,
        tags: body.tags,
        aliases: body.aliases,
        properties: body.properties,
        embedding,
        project_id: body.project_id,
        parent_id: body.parent_id,
        module_ids,
        author_id,
    };
    match state.store.update_node(&id, patch).await {
        Ok(node) => {
            broadcast_knowledge_changed(&state.canvas_channel);
            match serde_json::to_value(node) {
                Ok(v) => (StatusCode::OK, Json(v)).into_response(),
                Err(e) => internal_error(e).into_response(),
            }
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// DELETE /api/v1/knowledge/nodes/:id
pub async fn archive_node(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match state.store.archive_node(&id).await {
        Ok(true) => {
            broadcast_knowledge_changed(&state.canvas_channel);
            (StatusCode::OK, Json(serde_json::json!({ "archived": true, "id": id }))).into_response()
        }
        Ok(false) => not_found(format!("node {id} not found")).into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/nodes/:id/edges
pub async fn get_edges(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match get_node_for_user(&state, &id).await {
        Ok(None)    => return not_found(format!("node {id} not found")).into_response(),
        Err(e)      => return internal_error(e).into_response(),
        Ok(Some(_)) => {}
    }
    match state.store.get_edges(&id).await {
        Ok(edges) => {
            let count = edges.len();
            (StatusCode::OK, Json(serde_json::json!({ "edges": edges, "count": count }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/nodes/:id/backlinks
pub async fn get_backlinks(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match get_node_for_user(&state, &id).await {
        Ok(None)    => return not_found(format!("node {id} not found")).into_response(),
        Err(e)      => return internal_error(e).into_response(),
        Ok(Some(_)) => {}
    }
    match state.store.get_backlinks(&id).await {
        Ok(links) => {
            let count = links.len();
            (StatusCode::OK, Json(serde_json::json!({ "backlinks": links, "count": count }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// POST /api/v1/knowledge/links
pub async fn create_link(
    State(state): State<AppState>,
    Json(body): Json<CreateLinkRequest>,
) -> impl IntoResponse {
    let relation = match RelationType::try_from(body.relation.as_deref().unwrap_or("related")) {
        Ok(r) => r,
        Err(e) => return bad_request(e).into_response(),
    };
    // Verify both endpoint nodes belong to the current user.
    let (from_check, to_check) = tokio::join!(
        get_node_for_user(&state, &body.from_id),
        get_node_for_user(&state, &body.to_id),
    );
    match from_check {
        Ok(None)    => return not_found(format!("node {} not found", body.from_id)).into_response(),
        Err(e)      => return internal_error(e).into_response(),
        Ok(Some(_)) => {}
    }
    match to_check {
        Ok(None)    => return not_found(format!("node {} not found", body.to_id)).into_response(),
        Err(e)      => return internal_error(e).into_response(),
        Ok(Some(_)) => {}
    }
    match state.store.create_link(&body.from_id, &body.to_id, relation, None).await {
        Ok(link) => {
            broadcast_knowledge_changed(&state.canvas_channel);
            match serde_json::to_value(link) {
                Ok(v) => (StatusCode::CREATED, Json(v)).into_response(),
                Err(e) => internal_error(e).into_response(),
            }
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// DELETE /api/v1/knowledge/links/:id
pub async fn delete_link(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    // Verify the link's source node belongs to the current user before deleting.
    match state.store.get_link_by_id(&id).await {
        Err(e) => return internal_error(e).into_response(),
        Ok(None) => return not_found(format!("link {id} not found")).into_response(),
        Ok(Some(link)) => {
            match get_node_for_user(&state, &link.from_id).await {
                Ok(None) => return not_found(format!("link {id} not found")).into_response(),
                Err(e)   => return internal_error(e).into_response(),
                Ok(Some(_)) => {}
            }
        }
    }
    match state.store.delete_link(&id).await {
        Ok(true) => {
            broadcast_knowledge_changed(&state.canvas_channel);
            (StatusCode::OK, Json(serde_json::json!({ "deleted": true, "id": id }))).into_response()
        }
        Ok(false) => not_found(format!("link {id} not found")).into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/search?q=...
pub async fn search_nodes(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> impl IntoResponse {
    let query = q.q.trim().to_string();
    if query.len() < 2 {
        return bad_request("query 'q' must be at least 2 characters").into_response();
    }
    let uid = q.user_id.unwrap_or_else(|| state.user_id.clone());
    let limit = q.limit.unwrap_or(10).clamp(1, 50);
    let provider = state.embedding_provider.read().await.clone();
    let scope = SearchScope {
        project_id: q.project_id.as_deref(),
        module_id:  q.module_id.as_deref(),
        author_id:  q.author_id.as_deref(),
    };
    match state.store.search_hybrid(&query, &uid, limit, scope, provider).await {
        Ok(hits) => {
            let results: Vec<SearchHitResponse> = hits
                .into_iter()
                .map(|h| SearchHitResponse { node: h.node, score: h.score, highlights: h.highlights })
                .collect();
            let count = results.len();
            (StatusCode::OK, Json(serde_json::json!({ "results": results, "count": count, "query": query }))).into_response()
        }
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/graph
/// Accepts optional `?project_id=<uuid>` to scope the graph to a single project.
pub async fn get_full_graph(
    State(state): State<AppState>,
    Query(q): Query<GraphQuery>,
) -> impl IntoResponse {
    let uid = q.user_id.unwrap_or_else(|| state.user_id.clone());
    let result = if let Some(pid) = q.project_id {
        state.store.get_project_full_graph(&uid, &pid).await
    } else {
        state.store.get_full_graph(&uid).await
    };
    match result {
        Ok(graph) => match serde_json::to_value(graph) {
            Ok(v)  => (StatusCode::OK, Json(v)).into_response(),
            Err(e) => internal_error(e).into_response(),
        },
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/graph/:id/local
pub async fn get_local_graph(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<LocalGraphQuery>,
) -> impl IntoResponse {
    match get_node_for_user(&state, &id).await {
        Ok(None)    => return not_found(format!("node {id} not found")).into_response(),
        Err(e)      => return internal_error(e).into_response(),
        Ok(Some(_)) => {}
    }
    let depth = q.depth.unwrap_or(2);
    match state.store.get_local_graph(&id, depth).await {
        Ok(graph) => match serde_json::to_value(graph) {
            Ok(v)  => (StatusCode::OK, Json(v)).into_response(),
            Err(e) => internal_error(e).into_response(),
        },
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/stats
pub async fn get_stats(
    State(state): State<AppState>,
    Query(q): Query<GraphQuery>,
) -> impl IntoResponse {
    let uid = q.user_id.unwrap_or_else(|| state.user_id.clone());
    match state.store.get_stats(&uid).await {
        Ok(stats) => match serde_json::to_value(stats) {
            Ok(v)  => (StatusCode::OK, Json(v)).into_response(),
            Err(e) => internal_error(e).into_response(),
        },
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/daily/:date
pub async fn get_or_create_daily(
    State(state): State<AppState>,
    Path(date): Path<String>,
    Query(q): Query<GraphQuery>,
) -> impl IntoResponse {
    let uid = q.user_id.unwrap_or_else(|| state.user_id.clone());
    match state.store.get_or_create_daily_note(&uid, &date).await {
        Ok(node) => match serde_json::to_value(node) {
            Ok(v)  => (StatusCode::OK, Json(v)).into_response(),
            Err(e) => internal_error(e).into_response(),
        },
        Err(e) => internal_error(e).into_response(),
    }
}

// ---------------------------------------------------------------------------
// Tree + Inbox
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct TreeQuery {
    pub depth:   Option<u8>,
    /// If provided, use this node as tree root instead of the user's root node.
    pub root_id: Option<String>,
}

/// GET /api/v1/knowledge/tree
/// Returns a hierarchical tree. If `root_id` is given, starts from that node;
/// otherwise starts from the user's root node.
pub async fn get_tree(
    State(state): State<AppState>,
    Query(q): Query<TreeQuery>,
) -> impl IntoResponse {
    let root_id = if let Some(id) = q.root_id {
        id
    } else {
        let user = match state.users.get().await {
            Ok(Some(u)) => u,
            Ok(None)    => return not_found("user not found").into_response(),
            Err(e)      => return internal_error(e).into_response(),
        };
        match user.root_node_id {
            Some(id) => id,
            None     => return not_found("user has no root node").into_response(),
        }
    };
    let depth = q.depth.unwrap_or(3).min(5);
    match state.store.get_tree(&root_id, depth).await {
        Ok(tree) => Json(tree).into_response(),
        Err(e)   => internal_error(e).into_response(),
    }
}

/// GET /api/v1/knowledge/inbox
/// Returns the user's inbox node (tagged __inbox__).
pub async fn get_inbox(State(state): State<AppState>) -> impl IntoResponse {
    match state.store.get_inbox_node(&state.user_id).await {
        Ok(Some(node)) => Json(node).into_response(),
        Ok(None)       => not_found("inbox node not found").into_response(),
        Err(e)         => internal_error(e).into_response(),
    }
}

// Suppress unused import warning — TreeNode is used via the get_tree return type.
const _: fn() = || { let _: TreeNode; };
