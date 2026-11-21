// REST API for the master `projects` table and the shared resolver.
//
//   GET    /api/v1/projects                     list projects (filters: kind, status)
//   POST   /api/v1/projects                     create a project
//   GET    /api/v1/projects/{id}                read one
//   PATCH  /api/v1/projects/{id}                update
//   DELETE /api/v1/projects/{id}                delete
//   POST   /api/v1/projects/resolve             resolve {id,path,name} → id
//
//   GET    /api/v1/projects/{id}/roots                 list the project's folders
//   POST   /api/v1/projects/{id}/roots                 add a folder
//   PATCH  /api/v1/projects/{id}/roots/{root_id}       update a folder
//   DELETE /api/v1/projects/{id}/roots/{root_id}       remove a folder (documents are kept)

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use serde::{Deserialize, Serialize};

use elodyne_memory::{
    MemoryError, NewKnowledgeNode, NewProject, NewProjectRoot, NodeFilter, NodeType, PatchProject,
    Project, ProjectRef, ProjectRootPatch, ResolveError, RootRole,
};

use crate::routes::canvas::broadcast_data_changed;
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Query / body shapes
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[allow(dead_code)]
pub struct ListQuery {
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

fn store_err(e: MemoryError) -> (StatusCode, Json<serde_json::Value>) {
    let status = match e {
        MemoryError::Invalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(serde_json::json!({ "error": e.to_string() })))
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
        user_id:     state.user_id.clone(),
        name:        body.name,
        color:       body.color,
        path:        body.path,
        description: body.description,
        stack:       body.stack,
        conventions: body.conventions,
    };

    match state.projects.create(input).await {
        Ok(p) => {
            // Link the project node to the "Proyectos" hub in the graph.
            link_project_to_hub(state.clone(), p.id.clone()).await;
            broadcast_data_changed(&state.canvas_channel, "projects");
            (StatusCode::CREATED, Json(serde_json::json!(p))).into_response()
        }
        Err(e) => store_err(e).into_response(),
    }
}

/// Find the project's knowledge_node and attach it to the "Proyectos" hub.
/// The node was already created by ProjectStore::create(); this only sets parent_id.
pub async fn link_project_to_hub(state: AppState, project_id: String) {
    // Find the node just created by ProjectStore::create().
    let existing = state.store.list_nodes(NodeFilter {
        user_id:    Some(state.user_id.clone()),
        project_id: Some(project_id.clone()),
        node_type:  Some("project".to_string()),
        limit:      Some(1),
        ..Default::default()
    }).await;

    let project_node = match existing {
        Ok(mut v) if !v.is_empty() => v.remove(0),
        _ => { tracing::warn!(project_id, "project node not found for hub linking"); return; }
    };

    let hub = match find_or_create_hub(&state).await {
        Ok(h)  => h,
        Err(e) => { tracing::warn!("projects hub node failed: {e}"); return; }
    };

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
        module_ids:      Vec::new(),
        author_id:       None,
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

// ---------------------------------------------------------------------------
// Roots (project folders)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddRootBody {
    pub path:            String,
    pub id:              Option<String>,
    pub label:           Option<String>,
    /// Defaults to `documents`: the primary folder is set through the project's `path`.
    pub role:            Option<RootRole>,
    #[serde(default)]
    pub index_documents: bool,
    #[serde(default)]
    pub exclude:         Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateRootBody {
    pub path:            Option<String>,
    pub label:           Option<String>,
    pub index_documents: Option<bool>,
    pub exclude:         Option<Vec<String>>,
}

fn project_not_found(id: &str) -> axum::response::Response {
    (
        StatusCode::NOT_FOUND,
        Json(serde_json::json!({ "error": format!("project '{id}' not found") })),
    ).into_response()
}

fn roots_response(status: StatusCode, project: &Project, warnings: &[String]) -> axum::response::Response {
    (status, Json(serde_json::json!({ "roots": project.roots, "warnings": warnings }))).into_response()
}

/// GET /api/v1/projects/{id}/roots
pub async fn list_roots(State(state): State<AppState>, Path(id): Path<String>) -> impl IntoResponse {
    match state.projects.get(&id).await {
        Ok(Some(p)) => roots_response(StatusCode::OK, &p, &[]),
        Ok(None)    => project_not_found(&id),
        Err(e)      => store_err(e).into_response(),
    }
}

/// POST /api/v1/projects/{id}/roots
pub async fn add_root(
    State(state): State<AppState>,
    Path(id):     Path<String>,
    Json(body):   Json<AddRootBody>,
) -> impl IntoResponse {
    let input = NewProjectRoot {
        id:              body.id,
        path:            body.path,
        label:           body.label,
        role:            body.role.unwrap_or(RootRole::Documents),
        index_documents: body.index_documents,
        exclude:         body.exclude,
    };
    match state.projects.add_root(&id, input).await {
        Ok(Some((p, warnings))) => {
            broadcast_data_changed(&state.canvas_channel, "projects");
            roots_response(StatusCode::CREATED, &p, &warnings)
        }
        Ok(None) => project_not_found(&id),
        Err(e)   => store_err(e).into_response(),
    }
}

/// PATCH /api/v1/projects/{id}/roots/{root_id}
pub async fn update_root(
    State(state):        State<AppState>,
    Path((id, root_id)): Path<(String, String)>,
    Json(body):          Json<UpdateRootBody>,
) -> impl IntoResponse {
    let patch = ProjectRootPatch {
        path:            body.path,
        label:           body.label,
        index_documents: body.index_documents,
        exclude:         body.exclude,
    };
    match state.projects.update_root(&id, &root_id, patch).await {
        Ok(Some((p, warnings))) => {
            broadcast_data_changed(&state.canvas_channel, "projects");
            roots_response(StatusCode::OK, &p, &warnings)
        }
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("folder '{root_id}' not found in project '{id}'") })),
        ).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}

/// DELETE /api/v1/projects/{id}/roots/{root_id}
pub async fn remove_root(
    State(state):        State<AppState>,
    Path((id, root_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match state.projects.remove_root(&id, &root_id).await {
        Ok(Some(p)) => {
            broadcast_data_changed(&state.canvas_channel, "projects");
            roots_response(StatusCode::OK, &p, &[])
        }
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("folder '{root_id}' not found in project '{id}'") })),
        ).into_response(),
        Err(e) => store_err(e).into_response(),
    }
}
