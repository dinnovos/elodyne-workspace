// REST API for the master `projects` table and the shared resolver.
//
//   GET    /api/v1/projects                     list projects (filters: kind, status)
//   POST   /api/v1/projects                     create a project
//   GET    /api/v1/projects/{id}                read one
//   PATCH  /api/v1/projects/{id}                update
//   DELETE /api/v1/projects/{id}                delete
//   POST   /api/v1/projects/resolve             resolve {id,path,name} → id

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    NewKnowledgeNode, NewProject, NodeFilter, NodeType, PatchProject, ProjectRef,
    ResolveError,
};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Query / body shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    // kept for backward-compat but ignored — projects no longer have kind/status in the table
    pub kind:   Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateBody {
    pub name:  String,
    pub color: Option<String>,
    pub path:  Option<String>,
    // These fields go to the knowledge_node properties (not stored in projects table).
    pub description: Option<String>,
    pub stack:       Option<String>,
    pub conventions: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateBody {
    pub name:  Option<String>,
    pub color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_optional_string")]
    pub path:  Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveBody {
    pub project_id:   Option<String>,
    pub project_path: Option<String>,
    pub project_name: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ResolveResponse {
    pub project_id: String,
}

fn deserialize_optional_optional_string<'de, D>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<Option<String>>::deserialize(deserializer)
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

fn store_err(e: elodyne_memory::MemoryError) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": e.to_string() })),
    )
}

fn unprocessable(msg: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(serde_json::json!({ "error": msg.to_string() })),
    )
}

/// Map a ResolveError to a structured HTTP response.
pub fn resolve_error_response(e: ResolveError) -> (StatusCode, Json<serde_json::Value>) {
    use ResolveError::*;
    match e {
        Missing => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({
                "error": "MISSING_PROJECT_REF",
                "hint":  "Provide project_id, project_path or project_name. \
                          Discover projects with GET /api/v1/projects.",
            })),
        ),
        NotFound { kind, value } => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error": "PROJECT_NOT_FOUND",
                "kind":  kind,
                "value": value,
            })),
        ),
        Ambiguous { value, candidates } => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error":      "AMBIGUOUS_PROJECT_NAME",
                "value":      value,
                "candidates": candidates,
                "hint":       "Retry with project_id from candidates.",
            })),
        ),
        Invalid(msg) => unprocessable(format!("invalid project reference: {msg}")),
        Storage(msg) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": msg })),
        ),
    }
}

// ---------------------------------------------------------------------------
// Resolver helpers (used by REST and MCP)
// ---------------------------------------------------------------------------

/// Build a ProjectRef from three optional inputs. Priority: id > path > name.
/// Returns `Ok(None)` only when all three are None — caller decides whether
/// that means "global" or an error.
pub fn project_ref_from<'a>(
    id:   Option<&'a str>,
    path: Option<&'a str>,
    name: Option<&'a str>,
) -> Option<ProjectRef<'a>> {
    if let Some(v) = id   { return Some(ProjectRef::Id(v)); }
    if let Some(v) = path { return Some(ProjectRef::Path(v)); }
    if let Some(v) = name { return Some(ProjectRef::Name(v)); }
    None
}

/// POST /api/v1/projects/resolve
pub async fn resolve(
    State(state): State<AppState>,
    Json(body):   Json<ResolveBody>,
) -> impl IntoResponse {
    let r = match project_ref_from(
        body.project_id.as_deref(),
        body.project_path.as_deref(),
        body.project_name.as_deref(),
    ) {
        Some(r) => r,
        None    => return resolve_error_response(ResolveError::Missing).into_response(),
    };

    match state.projects.resolve(r, &state.user_id).await {
        Ok(id) => (StatusCode::OK, Json(ResolveResponse { project_id: id })).into_response(),
        Err(e) => resolve_error_response(e).into_response(),
    }
}

// ---------------------------------------------------------------------------
// CRUD handlers
// ---------------------------------------------------------------------------

pub async fn list(
    State(state): State<AppState>,
    Query(_q):    Query<ListQuery>,
) -> impl IntoResponse {
    match state.projects.list(&state.user_id).await {
        Ok(items) => (StatusCode::OK, Json(serde_json::json!(items))).into_response(),
        Err(e)    => store_err(e).into_response(),
    }
}

pub async fn get(
    State(state): State<AppState>,
    Path(id):     Path<String>,
) -> impl IntoResponse {
    match state.projects.get(&id).await {
        Ok(Some(p)) => (StatusCode::OK, Json(serde_json::json!(p))).into_response(),
        Ok(None)    => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("project '{id}' not found") })),
        ).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn create(
    State(state): State<AppState>,
    Json(body):   Json<CreateBody>,
) -> impl IntoResponse {
    let input = NewProject {
        user_id: state.user_id.clone(),
        name:    body.name,
        color:   body.color,
        path:    body.path,
    };

    match state.projects.create(input).await {
        Ok(p) => {
            // Create the knowledge node synchronously so the frontend never sees
            // a "no node" state and creates a duplicate.
            create_project_graph_node(
                state.clone(),
                p.id.clone(),
                p.name.clone(),
                p.color.clone(),
                body.description,
                body.stack,
                body.conventions,
            ).await;
            broadcast_data_changed(&state.canvas_channel, "projects");
            (StatusCode::CREATED, Json(serde_json::json!(p))).into_response()
        }
        Err(e) => store_err(e).into_response(),
    }
}

/// Ensure a `project` knowledge node exists and is linked to the "Proyectos" hub.
/// Reuses the node created by the wizard if one already exists.
/// Rich metadata (color, description, stack, conventions) is stored in node properties.
pub async fn create_project_graph_node(
    state:       AppState,
    project_id:  String,
    project_name: String,
    color:       String,
    description: Option<String>,
    stack:       Option<String>,
    conventions: Option<String>,
) {
    let mut props = serde_json::json!({ "color": color });
    if let Some(d) = description  { props["description"] = serde_json::json!(d); }
    if let Some(s) = stack        { props["stack"]       = serde_json::json!(s); }
    if let Some(c) = conventions  { props["conventions"] = serde_json::json!(c); }

    // 1. Find an existing node for this project, or create one if absent.
    //    The wizard (ProjectHubTab) may have already created it — don't duplicate.
    let existing = state.store.list_nodes(NodeFilter {
        user_id:    Some(state.user_id.clone()),
        project_id: Some(project_id.clone()),
        node_type:  Some("project".to_string()),
        limit:      Some(1),
        ..Default::default()
    }).await;

    let project_node = match existing {
        Ok(mut v) if !v.is_empty() => v.remove(0),
        _ => {
            let node = NewKnowledgeNode {
                user_id:         state.user_id.clone(),
                project_id:      Some(project_id.clone()),
                parent_id:       None, // will be set after hub is found/created
                title:           project_name.clone(),
                content:         String::new(),
                node_type:       NodeType::Project,
                tags:            vec!["proyecto".to_string()],
                aliases:         vec![],
                properties:      props,
                embedding:       None,
                created_by:      Some("system".to_string()),
                created_by_name: None,
                agent_context:   None,
            };
            match state.store.create_node(node).await {
                Ok(n)  => n,
                Err(e) => { tracing::warn!("auto-create project node failed: {e}"); return; }
            }
        }
    };

    // 2. Find or create the "Proyectos" hub node.
    let hub = match find_or_create_hub(&state).await {
        Ok(h)  => h,
        Err(e) => { tracing::warn!("projects hub node failed: {e}"); return; }
    };

    // 3. Set parent_id on the project node (hub is the parent).
    if project_node.parent_id.as_deref() != Some(&hub.id) {
        let _ = state.store.update_node(
            &project_node.id,
            elodyne_memory::NodePatch {
                parent_id: Some(hub.id),
                ..Default::default()
            },
        ).await;
    }

    broadcast_data_changed(&state.canvas_channel, "knowledge");
}

/// Find the "Proyectos" hub node by title or tag, creating it only if absent.
async fn find_or_create_hub(state: &AppState) -> Result<elodyne_memory::KnowledgeNode, String> {
    // Try by title first — respects any existing node the user already named "Proyectos".
    if let Ok(Some(hub)) = state.store.get_node_by_title("Proyectos", &state.user_id).await {
        return Ok(hub);
    }

    // Fall back to the tag used when this function auto-creates the hub.
    let by_tag = state.store.list_nodes(NodeFilter {
        user_id:   Some(state.user_id.clone()),
        node_type: Some("moc".to_string()),
        tag:       Some("hub-projects".to_string()),
        limit:     Some(1),
        ..Default::default()
    }).await.map_err(|e| e.to_string())?;

    if let Some(hub) = by_tag.into_iter().next() {
        return Ok(hub);
    }

    // Attach hub to root node if available.
    let root_parent_id = state
        .users
        .get()
        .await
        .ok()
        .flatten()
        .and_then(|u| u.root_node_id);

    // Create the hub for the first time.
    let hub_node = NewKnowledgeNode {
        user_id:         state.user_id.clone(),
        project_id:      None,
        parent_id:       root_parent_id,
        title:           "Proyectos".to_string(),
        content:         "Hub de todos los proyectos del workspace.".to_string(),
        node_type:       NodeType::Moc,
        tags:            vec!["hub-projects".to_string()],
        aliases:         vec![],
        properties:      serde_json::Value::Object(Default::default()),
        embedding:       None,
        created_by:      Some("system".to_string()),
        created_by_name: None,
        agent_context:   None,
    };
    state.store.create_node(hub_node).await.map_err(|e| e.to_string())
}

pub async fn update(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<UpdateBody>,
) -> impl IntoResponse {
    let patch = PatchProject {
        name:  body.name,
        color: body.color,
        path:  body.path,
    };

    match state.projects.update(&id, patch).await {
        Ok(Some(p)) => {
            broadcast_data_changed(&state.canvas_channel, "projects");
            (StatusCode::OK, Json(serde_json::json!(p))).into_response()
        }
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("project '{id}' not found") })),
        ).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

pub async fn delete(
    State(state): State<AppState>,
    Path(id):     Path<String>,
) -> impl IntoResponse {
    match state.projects.delete(&id).await {
        Ok(true) => {
            broadcast_data_changed(&state.canvas_channel, "projects");
            broadcast_data_changed(&state.canvas_channel, "learnings");
            broadcast_data_changed(&state.canvas_channel, "kanban");
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("project '{id}' not found") })),
        ).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}
