// SurrealDB connection factory and schema initializer.
//
// Provides a single embedded SurrealDB connection (SurrealKV backend) shared
// across the stores. Schemas are defined idempotently at
// open time so the caller never has to run migrations manually.
//
// Namespace: elodyne
// Database:  memory
//
// Tables:
//   knowledge_node  — knowledge graph nodes (includes task_group nodes)
//   links           — typed edges between knowledge_node records
//   projects        — slim path-resolution index (id, name, path, color)
//   users           — single-user profile + onboarding state
//   app_settings    — embedding provider configuration (local Ollama)

use std::path::Path;
use std::sync::Arc;

use surrealdb::Surreal;
use surrealdb::engine::local::{Db, SurrealKv};

use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Public type alias
// ---------------------------------------------------------------------------

pub type SurrealDb = Arc<Surreal<Db>>;

// ---------------------------------------------------------------------------
// Schema SQL — project activity (read from git)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Schema SQL — review inbox
// ---------------------------------------------------------------------------

// Things that need a human decision: a possible duplicate person, something Claude added
// without knowing where it belongs, a question. Workflow state, not knowledge, so it lives
// outside the graph; accepting an item creates the real nodes and links.
const REVIEW_SCHEMA: &str = "
DEFINE TABLE review_item SCHEMAFULL;
DEFINE FIELD user_id         ON TABLE review_item TYPE string;
DEFINE FIELD project_id      ON TABLE review_item TYPE string;
DEFINE FIELD kind            ON TABLE review_item TYPE string;
DEFINE FIELD state           ON TABLE review_item TYPE string DEFAULT 'open';
DEFINE FIELD title           ON TABLE review_item TYPE string;
DEFINE FIELD detail          ON TABLE review_item TYPE string DEFAULT '';
-- Identifies what the item is about (a pair of people), so it is raised only once.
DEFINE FIELD key             ON TABLE review_item TYPE option<string>;
DEFINE FIELD payload         ON TABLE review_item FLEXIBLE TYPE object DEFAULT {};
DEFINE FIELD created_by      ON TABLE review_item TYPE string DEFAULT 'agent';
DEFINE FIELD created_by_name ON TABLE review_item TYPE option<string>;
DEFINE FIELD agent_context   ON TABLE review_item TYPE option<string>;
DEFINE FIELD created_at      ON TABLE review_item TYPE datetime;
DEFINE FIELD resolved_at     ON TABLE review_item TYPE option<datetime>;
DEFINE INDEX ri_project_state_idx ON TABLE review_item FIELDS project_id, state;
DEFINE INDEX ri_key_idx           ON TABLE review_item FIELDS user_id, key;
";

const ACTIVITY_SCHEMA: &str = "
DEFINE TABLE activity_event SCHEMAFULL;
DEFINE FIELD user_id      ON TABLE activity_event TYPE string;
DEFINE FIELD project_id   ON TABLE activity_event TYPE string;
DEFINE FIELD source       ON TABLE activity_event TYPE string DEFAULT 'git';
DEFINE FIELD kind         ON TABLE activity_event TYPE string;
DEFINE FIELD sha          ON TABLE activity_event TYPE string;
DEFINE FIELD author_name  ON TABLE activity_event TYPE string;
DEFINE FIELD author_email ON TABLE activity_event TYPE string;
DEFINE FIELD person_id    ON TABLE activity_event TYPE option<string>;
DEFINE FIELD occurred_at  ON TABLE activity_event TYPE datetime;
DEFINE FIELD title        ON TABLE activity_event TYPE string;
DEFINE FIELD body         ON TABLE activity_event TYPE string DEFAULT '';
DEFINE FIELD files        ON TABLE activity_event TYPE array<string> DEFAULT [];
DEFINE FIELD files_total  ON TABLE activity_event TYPE int DEFAULT 0;
DEFINE FIELD module_ids   ON TABLE activity_event TYPE array<string> DEFAULT [];
DEFINE FIELD imported_at  ON TABLE activity_event TYPE datetime;
DEFINE INDEX ae_project_time_idx ON TABLE activity_event FIELDS project_id, occurred_at;
DEFINE INDEX ae_person_idx       ON TABLE activity_event FIELDS person_id;
DEFINE INDEX ae_module_idx       ON TABLE activity_event FIELDS module_ids;

DEFINE TABLE git_branch SCHEMAFULL;
DEFINE FIELD user_id        ON TABLE git_branch TYPE string;
DEFINE FIELD project_id     ON TABLE git_branch TYPE string;
DEFINE FIELD name           ON TABLE git_branch TYPE string;
DEFINE FIELD remote         ON TABLE git_branch TYPE bool;
DEFINE FIELD sha            ON TABLE git_branch TYPE string;
DEFINE FIELD last_commit_at ON TABLE git_branch TYPE datetime;
DEFINE FIELD author_name    ON TABLE git_branch TYPE string;
DEFINE FIELD author_email   ON TABLE git_branch TYPE string;
DEFINE FIELD person_id      ON TABLE git_branch TYPE option<string>;
DEFINE FIELD title          ON TABLE git_branch TYPE string;
DEFINE INDEX gb_project_idx ON TABLE git_branch FIELDS project_id;

DEFINE TABLE git_import_state SCHEMAFULL;
DEFINE FIELD user_id        ON TABLE git_import_state TYPE string;
DEFINE FIELD project_id     ON TABLE git_import_state TYPE string;
DEFINE FIELD last_import_at ON TABLE git_import_state TYPE option<datetime>;
DEFINE FIELD last_fetch_at  ON TABLE git_import_state TYPE option<datetime>;
DEFINE FIELD last_error     ON TABLE git_import_state TYPE option<string>;
";

// ---------------------------------------------------------------------------
// Schema SQL — knowledge graph
// ---------------------------------------------------------------------------

const KNOWLEDGE_SCHEMA: &str = "
DEFINE TABLE knowledge_node SCHEMAFULL;
DEFINE FIELD title      ON TABLE knowledge_node TYPE string;
DEFINE FIELD content    ON TABLE knowledge_node TYPE string;
DEFINE FIELD node_type  ON TABLE knowledge_node TYPE string;
DEFINE FIELD status     ON TABLE knowledge_node TYPE string DEFAULT 'active';
DEFINE FIELD tags       ON TABLE knowledge_node TYPE array<string> DEFAULT [];
DEFINE FIELD aliases    ON TABLE knowledge_node TYPE array<string> DEFAULT [];
DEFINE FIELD properties ON TABLE knowledge_node FLEXIBLE TYPE object DEFAULT {};
DEFINE FIELD embedding     ON TABLE knowledge_node TYPE option<array<float>>;
DEFINE FIELD user_id       ON TABLE knowledge_node TYPE string;
DEFINE FIELD project_id    ON TABLE knowledge_node TYPE option<string>;
DEFINE FIELD parent_id     ON TABLE knowledge_node TYPE option<string>;
DEFINE FIELD module_ids    ON TABLE knowledge_node TYPE array<string> DEFAULT [];
DEFINE FIELD author_id     ON TABLE knowledge_node TYPE option<string>;
DEFINE FIELD created_by      ON TABLE knowledge_node TYPE string DEFAULT 'user';
DEFINE FIELD created_by_name ON TABLE knowledge_node TYPE option<string>;
DEFINE FIELD agent_context   ON TABLE knowledge_node TYPE option<string>;
DEFINE FIELD created_at    ON TABLE knowledge_node TYPE datetime;
DEFINE FIELD updated_at    ON TABLE knowledge_node TYPE datetime;

DEFINE INDEX kn_user_idx      ON TABLE knowledge_node FIELDS user_id;
DEFINE INDEX kn_status_idx    ON TABLE knowledge_node FIELDS status;
DEFINE INDEX kn_type_idx      ON TABLE knowledge_node FIELDS node_type;
DEFINE INDEX kn_user_type_idx ON TABLE knowledge_node FIELDS user_id, node_type;
DEFINE INDEX kn_user_stat_idx ON TABLE knowledge_node FIELDS user_id, status;
DEFINE INDEX kn_tags_idx      ON TABLE knowledge_node FIELDS tags;
DEFINE INDEX kn_project_idx   ON TABLE knowledge_node FIELDS project_id;
DEFINE INDEX kn_parent_idx    ON TABLE knowledge_node FIELDS parent_id;
DEFINE INDEX kn_module_idx    ON TABLE knowledge_node FIELDS module_ids;
DEFINE INDEX kn_author_idx    ON TABLE knowledge_node FIELDS author_id;

DEFINE ANALYZER kn_analyzer TOKENIZERS class FILTERS lowercase, ascii;
DEFINE INDEX kn_title_fts   ON TABLE knowledge_node
    FIELDS title   SEARCH ANALYZER kn_analyzer BM25 HIGHLIGHTS;
DEFINE INDEX kn_content_fts ON TABLE knowledge_node
    FIELDS content SEARCH ANALYZER kn_analyzer BM25 HIGHLIGHTS;

DEFINE TABLE links SCHEMAFULL TYPE RELATION
    FROM knowledge_node TO knowledge_node;
DEFINE FIELD relation_type ON TABLE links TYPE string;
DEFINE FIELD created_at    ON TABLE links TYPE datetime;
DEFINE FIELD metadata      ON TABLE links FLEXIBLE TYPE object DEFAULT {};

DEFINE INDEX links_type_idx ON TABLE links FIELDS relation_type;
DEFINE INDEX links_out_idx  ON TABLE links FIELDS out;
";

// ---------------------------------------------------------------------------
// Schema SQL — the project memory model (entities, relations and their catalogs)
// ---------------------------------------------------------------------------

// Entity and relation types are rows of a catalog, not code: adding one is an insert. An
// entity is any piece of project knowledge (a person, a decision, a meeting...). A relation
// connects two things by reference (`entity:<uuid>` or `commit:<repo>:<sha>`), so it can
// point at anything, and it records who asserted it and whether it is confirmed.
const MODEL_SCHEMA: &str = "
DEFINE TABLE entity_type SCHEMAFULL;
DEFINE FIELD key         ON TABLE entity_type TYPE string;
DEFINE FIELD name        ON TABLE entity_type TYPE string;
DEFINE FIELD parent      ON TABLE entity_type TYPE option<string>;
DEFINE FIELD description ON TABLE entity_type TYPE string;
DEFINE FIELD builtin     ON TABLE entity_type TYPE bool;
DEFINE FIELD created_by  ON TABLE entity_type TYPE string;
DEFINE FIELD created_at  ON TABLE entity_type TYPE datetime;
DEFINE INDEX et_key_idx ON TABLE entity_type FIELDS key UNIQUE;

DEFINE TABLE relation_type SCHEMAFULL;
DEFINE FIELD name        ON TABLE relation_type TYPE string;
DEFINE FIELD inverse     ON TABLE relation_type TYPE string;
DEFINE FIELD description ON TABLE relation_type TYPE string;
DEFINE FIELD pairs       ON TABLE relation_type TYPE array<string>;
DEFINE FIELD builtin     ON TABLE relation_type TYPE bool;
DEFINE FIELD created_by  ON TABLE relation_type TYPE string;
DEFINE FIELD created_at  ON TABLE relation_type TYPE datetime;
DEFINE INDEX rt_name_idx ON TABLE relation_type FIELDS name UNIQUE;

DEFINE TABLE entity SCHEMAFULL;
DEFINE FIELD user_id         ON TABLE entity TYPE string;
DEFINE FIELD project_id      ON TABLE entity TYPE option<string>;
DEFINE FIELD kind            ON TABLE entity TYPE string;
DEFINE FIELD subtype         ON TABLE entity TYPE option<string>;
DEFINE FIELD title           ON TABLE entity TYPE string;
DEFINE FIELD title_key       ON TABLE entity TYPE string;
DEFINE FIELD summary         ON TABLE entity TYPE string;
DEFINE FIELD content         ON TABLE entity TYPE option<string>;
DEFINE FIELD status          ON TABLE entity TYPE string;
DEFINE FIELD confirmation    ON TABLE entity TYPE string;
DEFINE FIELD occurred_at     ON TABLE entity TYPE option<datetime>;
DEFINE FIELD origin          ON TABLE entity FLEXIBLE TYPE object;
DEFINE FIELD fields          ON TABLE entity FLEXIBLE TYPE object;
DEFINE FIELD created_by      ON TABLE entity TYPE string;
DEFINE FIELD created_by_name ON TABLE entity TYPE option<string>;
DEFINE FIELD agent_context   ON TABLE entity TYPE option<string>;
DEFINE FIELD created_at      ON TABLE entity TYPE datetime;
DEFINE FIELD updated_at      ON TABLE entity TYPE datetime;
DEFINE INDEX ent_user_kind_idx ON TABLE entity FIELDS user_id, kind;
DEFINE INDEX ent_project_idx   ON TABLE entity FIELDS project_id;
DEFINE INDEX ent_title_idx     ON TABLE entity FIELDS user_id, project_id, kind, title_key;
DEFINE ANALYZER ent_analyzer TOKENIZERS class FILTERS lowercase, ascii;
DEFINE INDEX ent_title_fts   ON TABLE entity FIELDS title   SEARCH ANALYZER ent_analyzer BM25;
DEFINE INDEX ent_summary_fts ON TABLE entity FIELDS summary SEARCH ANALYZER ent_analyzer BM25;
DEFINE INDEX ent_content_fts ON TABLE entity FIELDS content SEARCH ANALYZER ent_analyzer BM25;

DEFINE TABLE entity_relation SCHEMAFULL;
DEFINE FIELD user_id           ON TABLE entity_relation TYPE string;
DEFINE FIELD project_id        ON TABLE entity_relation TYPE option<string>;
DEFINE FIELD from_ref          ON TABLE entity_relation TYPE string;
DEFINE FIELD to_ref            ON TABLE entity_relation TYPE string;
DEFINE FIELD relation          ON TABLE entity_relation TYPE string;
DEFINE FIELD asserted_by       ON TABLE entity_relation TYPE string;
DEFINE FIELD asserted_by_name  ON TABLE entity_relation TYPE option<string>;
DEFINE FIELD confirmation      ON TABLE entity_relation TYPE string;
DEFINE FIELD note              ON TABLE entity_relation TYPE option<string>;
DEFINE FIELD created_at        ON TABLE entity_relation TYPE datetime;
DEFINE FIELD ended_at          ON TABLE entity_relation TYPE option<datetime>;
DEFINE INDEX er_from_idx ON TABLE entity_relation FIELDS user_id, from_ref;
DEFINE INDEX er_to_idx   ON TABLE entity_relation FIELDS user_id, to_ref;
";

// ---------------------------------------------------------------------------
// Schema SQL — canvas settings
// ---------------------------------------------------------------------------

const CANVAS_SETTINGS_SCHEMA: &str = "
DEFINE TABLE canvas_settings SCHEMAFULL;
DEFINE FIELD user_id    ON TABLE canvas_settings TYPE string;
DEFINE FIELD theme      ON TABLE canvas_settings TYPE string DEFAULT 'dark';
DEFINE FIELD background ON TABLE canvas_settings TYPE string DEFAULT 'none';
DEFINE FIELD layout     ON TABLE canvas_settings FLEXIBLE TYPE object DEFAULT {};
DEFINE FIELD updated_at ON TABLE canvas_settings TYPE datetime;

DEFINE INDEX cs_user_idx ON TABLE canvas_settings FIELDS user_id UNIQUE;
";

// ---------------------------------------------------------------------------
// Schema SQL — app settings (embedding provider configuration)
// ---------------------------------------------------------------------------

const APP_SETTINGS_SCHEMA: &str = "
DEFINE TABLE app_settings SCHEMAFULL;
DEFINE FIELD user_id            ON TABLE app_settings TYPE string;
DEFINE FIELD embedding_provider ON TABLE app_settings TYPE string DEFAULT 'none';
DEFINE FIELD embedding_model    ON TABLE app_settings TYPE string DEFAULT '';
DEFINE FIELD ollama_base_url    ON TABLE app_settings TYPE string DEFAULT 'http://localhost:11434';
DEFINE FIELD active_fingerprint ON TABLE app_settings TYPE option<string>;
DEFINE FIELD active_dimension   ON TABLE app_settings TYPE option<int>;
DEFINE FIELD updated_at         ON TABLE app_settings TYPE datetime;

DEFINE INDEX as_user_idx ON TABLE app_settings FIELDS user_id UNIQUE;
";

// ---------------------------------------------------------------------------
// Schema SQL — schema metadata (migration tracking)
// ---------------------------------------------------------------------------

const SCHEMA_META: &str = "
DEFINE TABLE _schema_meta SCHEMAFULL;
DEFINE FIELD applied_at ON TABLE _schema_meta TYPE datetime;
";

// projects table was removed in migration 004 — projects now live as
// knowledge_node records with node_type='project'.

// ---------------------------------------------------------------------------
// Schema SQL — agent learnings (referencing projects via project_id)
// ---------------------------------------------------------------------------

const AGENT_LEARNINGS_SCHEMA: &str = "
DEFINE TABLE agent_learnings SCHEMAFULL;
DEFINE FIELD user_id    ON TABLE agent_learnings TYPE string;
DEFINE FIELD content    ON TABLE agent_learnings TYPE string;
DEFINE FIELD category   ON TABLE agent_learnings TYPE string;
DEFINE FIELD scope      ON TABLE agent_learnings TYPE string;
DEFINE FIELD project_id ON TABLE agent_learnings TYPE option<string>;
DEFINE FIELD agent_name ON TABLE agent_learnings TYPE string;
DEFINE FIELD created_at ON TABLE agent_learnings TYPE datetime;

DEFINE INDEX al_user_idx    ON TABLE agent_learnings FIELDS user_id;
DEFINE INDEX al_scope_idx   ON TABLE agent_learnings FIELDS user_id, scope;
DEFINE INDEX al_project_idx ON TABLE agent_learnings FIELDS project_id;
DEFINE INDEX al_cat_idx     ON TABLE agent_learnings FIELDS category;

DEFINE ANALYZER al_analyzer TOKENIZERS class FILTERS lowercase, ascii;
DEFINE INDEX al_content_fts ON TABLE agent_learnings
    FIELDS content SEARCH ANALYZER al_analyzer BM25;
";

// ---------------------------------------------------------------------------
// Schema SQL — work sessions (agent work log per project)
// ---------------------------------------------------------------------------

const WORK_SESSIONS_SCHEMA: &str = "
DEFINE TABLE work_sessions SCHEMAFULL;
DEFINE FIELD user_id          ON TABLE work_sessions TYPE string;
DEFINE FIELD project_id       ON TABLE work_sessions TYPE option<string>;
DEFINE FIELD agent_name       ON TABLE work_sessions TYPE string;
DEFINE FIELD agent_session_id ON TABLE work_sessions TYPE option<string>;
DEFINE FIELD agent_model      ON TABLE work_sessions TYPE option<string>;
DEFINE FIELD status           ON TABLE work_sessions TYPE string DEFAULT 'in_progress';
DEFINE FIELD summary          ON TABLE work_sessions TYPE option<string>;
DEFINE FIELD created_at       ON TABLE work_sessions TYPE datetime;
DEFINE FIELD last_activity_at ON TABLE work_sessions TYPE datetime;
DEFINE FIELD completed_at     ON TABLE work_sessions TYPE option<datetime>;

DEFINE INDEX ws_user_idx              ON TABLE work_sessions FIELDS user_id;
DEFINE INDEX ws_project_idx           ON TABLE work_sessions FIELDS project_id;
DEFINE INDEX ws_agent_session_idx     ON TABLE work_sessions FIELDS agent_session_id;
DEFINE INDEX ws_status_idx            ON TABLE work_sessions FIELDS user_id, status;
DEFINE INDEX ws_last_activity_idx     ON TABLE work_sessions FIELDS status, last_activity_at;
DEFINE INDEX ws_created_idx           ON TABLE work_sessions FIELDS user_id, created_at;
DEFINE INDEX ws_user_project_idx      ON TABLE work_sessions FIELDS user_id, project_id, created_at;

DEFINE ANALYZER ws_analyzer TOKENIZERS class FILTERS lowercase, ascii;
DEFINE INDEX ws_summary_fts ON TABLE work_sessions
    FIELDS summary SEARCH ANALYZER ws_analyzer BM25;
";

const WORK_SESSION_LOGS_SCHEMA: &str = "
DEFINE TABLE work_session_logs SCHEMAFULL;
DEFINE FIELD session_id    ON TABLE work_session_logs TYPE string;
DEFINE FIELD user_id       ON TABLE work_session_logs TYPE string;
DEFINE FIELD tool_name     ON TABLE work_session_logs TYPE string;
DEFINE FIELD file_path     ON TABLE work_session_logs TYPE option<string>;
DEFINE FIELD command       ON TABLE work_session_logs TYPE option<string>;
DEFINE FIELD count         ON TABLE work_session_logs TYPE int DEFAULT 1;
DEFINE FIELD exit_code     ON TABLE work_session_logs TYPE option<int>;
DEFINE FIELD duration_ms   ON TABLE work_session_logs TYPE option<int>;
DEFINE FIELD error_message ON TABLE work_session_logs TYPE option<string>;
DEFINE FIELD created_at    ON TABLE work_session_logs TYPE datetime;

DEFINE INDEX wsl_session_idx      ON TABLE work_session_logs FIELDS session_id;
DEFINE INDEX wsl_session_time_idx ON TABLE work_session_logs FIELDS session_id, created_at;
DEFINE INDEX wsl_user_idx         ON TABLE work_session_logs FIELDS user_id;
";

// ---------------------------------------------------------------------------
// Schema SQL — users (single-user profile + onboarding)
// ---------------------------------------------------------------------------

const USERS_SCHEMA: &str = "
DEFINE TABLE users SCHEMAFULL;
DEFINE FIELD name                 ON TABLE users TYPE string;
DEFINE FIELD root_node_id         ON TABLE users TYPE option<string>;
DEFINE FIELD onboarding_completed ON TABLE users TYPE bool DEFAULT false;
DEFINE FIELD created_at           ON TABLE users TYPE datetime;
DEFINE FIELD updated_at           ON TABLE users TYPE datetime;
";

// ---------------------------------------------------------------------------
// Connection factory
// ---------------------------------------------------------------------------

/// Open (or create) the embedded SurrealDB at `path` and initialize all
/// schemas idempotently. Returns an `Arc`-wrapped connection ready for use.
pub async fn open_surreal_connection(path: &Path) -> Result<SurrealDb, MemoryError> {
    if !path.exists() {
        std::fs::create_dir_all(path).map_err(|e| {
            MemoryError::Storage(format!(
                "failed to create SurrealDB dir {}: {e}",
                path.display()
            ))
        })?;
    }

    let uri = path
        .to_str()
        .ok_or_else(|| MemoryError::Storage("SurrealDB path is not valid UTF-8".into()))?;

    let db: Surreal<Db> = Surreal::new::<SurrealKv>(uri)
        .await
        .map_err(|e| {
            let msg = format!("failed to open SurrealDB at {uri}: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.use_ns("elodyne")
        .use_db("memory")
        .await
        .map_err(|e| {
            let msg = format!("failed to select namespace/db: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(KNOWLEDGE_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("knowledge schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(MODEL_SCHEMA)
        .await
        .and_then(surrealdb::Response::check)
        .map_err(|e| {
            let msg = format!("project memory schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(CANVAS_SETTINGS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("canvas_settings schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(ACTIVITY_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("activity schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(REVIEW_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("review schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(APP_SETTINGS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("app_settings schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    // Schema metadata table — must exist before any migration runs.
    db.query(SCHEMA_META)
        .await
        .map_err(|e| {
            let msg = format!("_schema_meta init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    // Migration 001 — drop legacy kanban_projects + recreate kanban_tasks /
    // agent_learnings under the new `projects` model.
    run_migration_001_promote_projects(&db).await?;

    // Migration 002 — graph-first: drop kanban_tasks, slim projects schema.
    // Task groups now live as knowledge_node records with node_type='task_group'.
    run_migration_002_graph_first(&db).await?;

    // Migration 003 — flat tasks: delete task_group nodes, add task-specific indexes.
    // Tasks now live as individual knowledge_node records with node_type='task'.
    run_migration_003_flat_tasks(&db).await?;

    // Migration 004 — graph-first projects: drop the `projects` table.
    // Projects now live exclusively as knowledge_node records with node_type='project'.
    run_migration_004_drop_projects(&db).await?;

    // Migration 005 — embeddings are local-only (Ollama): purge stored cloud API keys and
    // disable any OpenAI/Gemini provider configured by an earlier version.
    run_migration_005_local_only_embeddings(&db).await?;

    // Migration 006 — project foundations: projects get a `roots` list (their legacy
    // `path` becomes the primary root) and every node gets an explicit `module_ids` list.
    run_migration_006_project_foundations(&db).await?;

    // Migration 007 — people: every user gets their own person, and what they created
    // themselves is attributed to it. Agent-created nodes stay "unknown author".
    run_migration_007_people(&db).await?;

    db.query(AGENT_LEARNINGS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("agent_learnings schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(WORK_SESSIONS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("work_sessions schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(WORK_SESSION_LOGS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("work_session_logs schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(USERS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("users schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    tracing::info!(path = %path.display(), "SurrealDB connection opened");

    Ok(Arc::new(db))
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------

/// Drops the legacy `kanban_projects` table and recreates `kanban_tasks` and
/// `agent_learnings` so their fields align with the new `projects` model.
///
/// Idempotent: a sentinel row is written to `_schema_meta:001` after the
/// migration completes; subsequent boots check for it and skip.
async fn run_migration_001_promote_projects(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct AppliedRow {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }

    let mut check = db
        .query("SELECT applied_at FROM _schema_meta:`001_promote_projects`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration check failed: {e}")))?;

    let applied: Vec<AppliedRow> = check.take(0).unwrap_or_default();
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 001_promote_projects");

    // REMOVE TABLE is idempotent: it doesn't error when the table is missing,
    // so this is safe on a fresh DB too.
    for stmt in [
        "REMOVE TABLE kanban_projects;",
        "REMOVE TABLE kanban_tasks;",
        "REMOVE TABLE agent_learnings;",
    ] {
        db.query(stmt).await.map_err(|e| {
            MemoryError::Storage(format!("migration 001 — `{stmt}` failed: {e}"))
        })?;
    }

    db.query("CREATE _schema_meta:`001_promote_projects` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 001 mark failed: {e}")))?;

    tracing::info!("migration 001_promote_projects done");
    Ok(())
}

/// Graph-first migration: drop kanban_tasks (tasks now live as knowledge_node
/// records with node_type='task_group'). Also removes legacy extra columns from
/// projects — SurrealDB SCHEMAFULL redefines them on boot, so existing extra data
/// becomes inaccessible without explicit REMOVE FIELD; we DROP and rely on fresh start.
async fn run_migration_002_graph_first(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct AppliedRow {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }

    let mut check = db
        .query("SELECT applied_at FROM _schema_meta:`002_graph_first`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 002 check failed: {e}")))?;

    let applied: Vec<AppliedRow> = check.take(0).unwrap_or_default();
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 002_graph_first");

    // Safety check: abort if kanban_tasks still has rows to prevent data loss.
    let kanban_rows: Vec<serde_json::Value> = db
        .query("SELECT * FROM kanban_tasks LIMIT 1")
        .await
        .ok()
        .and_then(|mut r| r.take(0).ok())
        .unwrap_or_default();

    if !kanban_rows.is_empty() {
        tracing::error!(
            "migration 002: kanban_tasks has existing rows — aborting to prevent data loss"
        );
        return Err(MemoryError::Storage(
            "migration 002 aborted: kanban_tasks has existing rows; migrate data manually first".into()
        ));
    }

    db.query("REMOVE TABLE IF EXISTS kanban_tasks;")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 002 — remove kanban_tasks failed: {e}")))?;

    db.query("CREATE _schema_meta:`002_graph_first` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 002 mark failed: {e}")))?;

    tracing::info!("migration 002_graph_first done");
    Ok(())
}

/// Flat-tasks migration: delete all task_group nodes (dev environment — no data
/// worth preserving), drop the now-obsolete group project index, and add indexes
/// optimised for individual task queries on `properties.task_status` / `.position`.
///
/// Idempotent: sentinel `_schema_meta:003_flat_tasks` prevents re-running.
async fn run_migration_003_flat_tasks(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct AppliedRow {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }

    let mut check = db
        .query("SELECT applied_at FROM _schema_meta:`003_flat_tasks`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 003 check failed: {e}")))?;

    let applied: Vec<AppliedRow> = check.take(0).unwrap_or_default();
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 003_flat_tasks");

    // Remove all task_group nodes; they are superseded by individual task nodes.
    db.query("DELETE FROM knowledge_node WHERE node_type = 'task_group';")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 003 — delete task_groups failed: {e}")))?;

    // Remove the old group-project composite index (may not exist on a fresh DB).
    db.query("REMOVE INDEX IF EXISTS kn_task_group_proj_idx ON TABLE knowledge_node;")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 003 — remove old index failed: {e}")))?;

    // Add indexes optimised for flat task queries.
    db.query("DEFINE INDEX IF NOT EXISTS kn_task_user_status_pos_idx ON TABLE knowledge_node FIELDS user_id, node_type, properties.task_status, properties.position;")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 003 — add status/pos index failed: {e}")))?;

    db.query("DEFINE INDEX IF NOT EXISTS kn_task_proj_status_idx ON TABLE knowledge_node FIELDS project_id, node_type, properties.task_status;")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 003 — add proj/status index failed: {e}")))?;

    db.query("CREATE _schema_meta:`003_flat_tasks` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 003 mark failed: {e}")))?;

    tracing::info!("migration 003_flat_tasks done");
    Ok(())
}

/// Drop the legacy `projects` table — projects now live as knowledge_node records.
/// Idempotent: sentinel `_schema_meta:004_drop_projects` prevents re-running.
async fn run_migration_004_drop_projects(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct AppliedRow {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }

    let mut check = db
        .query("SELECT applied_at FROM _schema_meta:`004_drop_projects`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 004 check failed: {e}")))?;

    let applied: Vec<AppliedRow> = check.take(0).unwrap_or_default();
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 004_drop_projects");

    db.query("REMOVE TABLE IF EXISTS projects;")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 004 — remove projects failed: {e}")))?;

    db.query("CREATE _schema_meta:`004_drop_projects` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 004 mark failed: {e}")))?;

    tracing::info!("migration 004_drop_projects done");
    Ok(())
}

/// Migration 005: embeddings became local-only (Ollama).
///
/// Earlier versions stored OpenAI/Gemini API keys in clear text in `app_settings`. This
/// removes them (row values AND field definitions) and resets any cloud provider to
/// `none`. Vectors produced by a cloud model are cleared too: they are not comparable with
/// any local model's vectors and would otherwise just occupy space in the HNSW index.
///
/// Idempotent: sentinel `_schema_meta:005_local_only_embeddings` prevents re-running.
async fn run_migration_005_local_only_embeddings(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct Applied {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }
    #[derive(serde::Deserialize)]
    struct Count {
        count: usize,
    }

    let mut res = db
        .query("SELECT applied_at FROM _schema_meta:`005_local_only_embeddings`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 005 check failed: {e}")))?;
    let applied: Vec<Applied> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("migration 005 check deserialize: {e}")))?;
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 005_local_only_embeddings");

    let mut res = db
        .query(
            "SELECT count() FROM app_settings
             WHERE embedding_provider NOT IN ['none', 'ollama'] GROUP ALL",
        )
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 005 count failed: {e}")))?;
    let cloud_rows: Vec<Count> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("migration 005 count deserialize: {e}")))?;
    let had_cloud_provider = cloud_rows.first().is_some_and(|c| c.count > 0);

    if had_cloud_provider {
        db.query("UPDATE knowledge_node SET embedding = NONE WHERE embedding != NONE RETURN NONE")
            .await
            .map_err(|e| MemoryError::Storage(format!("migration 005 — clear embeddings failed: {e}")))?;
    }

    db.query(
        "UPDATE app_settings SET
             embedding_provider = 'none', active_fingerprint = NONE, active_dimension = NONE
         WHERE embedding_provider NOT IN ['none', 'ollama'] RETURN NONE;
         UPDATE app_settings UNSET openai_api_key, gemini_api_key RETURN NONE;
         REMOVE FIELD IF EXISTS openai_api_key ON TABLE app_settings;
         REMOVE FIELD IF EXISTS gemini_api_key ON TABLE app_settings;",
    )
    .await
    .and_then(surrealdb::Response::check)
    .map_err(|e| MemoryError::Storage(format!("migration 005 — purge api keys failed: {e}")))?;

    db.query("CREATE _schema_meta:`005_local_only_embeddings` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 005 mark failed: {e}")))?;

    tracing::info!(had_cloud_provider, "migration 005_local_only_embeddings done");
    Ok(())
}

/// Migration 006: project foundations (docs/design/phase-1-project-foundations.md §8).
///
/// - Every project with a legacy `properties.path` and no `properties.roots` gets a single
///   primary root `main` pointing at that path; projects without a path get `roots = []`.
/// - Nodes written before `module_ids` existed get an explicit empty list (and any other
///   defaulted field they lack), so they can be updated at all — see the comment below —
///   and filters / `array::complement` behave the same on old and new rows.
///
/// No data is rewritten beyond that, and nothing is deleted. Idempotent: sentinel
/// `_schema_meta:006_project_foundations` prevents re-running.
async fn run_migration_006_project_foundations(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct Applied {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }

    let mut res = db
        .query("SELECT applied_at FROM _schema_meta:`006_project_foundations`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 006 check failed: {e}")))?;
    let applied: Vec<Applied> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("migration 006 check deserialize: {e}")))?;
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 006_project_foundations");

    // Heal first. Field DEFAULTs only apply when a record is created, and an UPDATE
    // re-validates the whole record: rows written before `module_ids` existed (or before
    // other defaulted fields were added) would otherwise make every UPDATE below fail with
    // "Found NONE for field ...". `??` keeps any value already present.
    db.query(
        "UPDATE knowledge_node SET
             module_ids = module_ids ?? [],
             tags       = tags ?? [],
             aliases    = aliases ?? [],
             properties = properties ?? {},
             content    = content ?? '',
             status     = status ?? 'active',
             created_by = created_by ?? 'user'
         WHERE module_ids = NONE
         RETURN NONE;
         UPDATE knowledge_node SET properties.roots = [{
             id: 'main', path: properties.path, label: title, role: 'primary',
             index_documents: false, exclude: []
         }]
         WHERE node_type = 'project' AND properties.roots = NONE
           AND properties.path != NONE AND properties.path != NULL
         RETURN NONE;
         UPDATE knowledge_node SET properties.roots = []
         WHERE node_type = 'project' AND properties.roots = NONE
         RETURN NONE;",
    )
    .await
    .and_then(surrealdb::Response::check)
    .map_err(|e| MemoryError::Storage(format!("migration 006 failed: {e}")))?;

    db.query("CREATE _schema_meta:`006_project_foundations` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 006 mark failed: {e}")))?;

    tracing::info!("migration 006_project_foundations done");
    Ok(())
}

/// Migration 007: people (docs/design/phase-1-project-foundations.md §8).
///
/// For each user owning nodes: create their self person (named after the `users:local`
/// profile) if missing, and attribute to it the nodes they created themselves
/// (`created_by = 'user'`, no author yet). Agent-created nodes keep `author_id = NONE`:
/// guessing who decided them would invent history.
///
/// Idempotent: sentinel `_schema_meta:007_people` prevents re-running.
async fn run_migration_007_people(db: &Surreal<Db>) -> Result<(), MemoryError> {
    #[derive(serde::Deserialize)]
    struct Applied {
        #[allow(dead_code)]
        applied_at: surrealdb::sql::Datetime,
    }

    let mut res = db
        .query("SELECT applied_at FROM _schema_meta:`007_people`")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 007 check failed: {e}")))?;
    let applied: Vec<Applied> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("migration 007 check deserialize: {e}")))?;
    if !applied.is_empty() {
        return Ok(());
    }

    tracing::info!("running migration 007_people");

    let mut res = db
        .query(
            "RETURN array::distinct((SELECT VALUE user_id FROM knowledge_node));
             SELECT VALUE name FROM users:local;",
        )
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 007 lookup failed: {e}")))?;
    let user_ids: Vec<String> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("migration 007 users deserialize: {e}")))?;
    let profile_names: Vec<Option<String>> = res
        .take(1)
        .map_err(|e| MemoryError::Storage(format!("migration 007 profile deserialize: {e}")))?;
    let self_name = profile_names.into_iter().flatten()
        .find(|n| !n.trim().is_empty())
        .unwrap_or_else(|| crate::person_store::DEFAULT_SELF_NAME.to_string());

    let people = crate::person_store::PersonStore::new(std::sync::Arc::new(db.clone()));
    for uid in user_ids {
        let me = people.ensure_self(&uid, &self_name).await?;
        db.query(
            "UPDATE knowledge_node SET author_id = $me
             WHERE user_id = $uid AND created_by = 'user' AND author_id = NONE
               AND node_type != 'person'
             RETURN NONE",
        )
        .bind(("me", me.id))
        .bind(("uid", uid))
        .await
        .and_then(surrealdb::Response::check)
        .map_err(|e| MemoryError::Storage(format!("migration 007 backfill failed: {e}")))?;
    }

    db.query("CREATE _schema_meta:`007_people` SET applied_at = time::now()")
        .await
        .map_err(|e| MemoryError::Storage(format!("migration 007 mark failed: {e}")))?;

    tracing::info!("migration 007_people done");
    Ok(())
}

// ---------------------------------------------------------------------------
// HNSW vector index helpers
// ---------------------------------------------------------------------------

const HNSW_MIN_DIM: usize = 32;
const HNSW_MAX_DIM: usize = 4096;

/// (Re)create the HNSW vector index on knowledge_node for the given embedding
/// dimension. Called by KnowledgeStore when embeddings are first written.
pub async fn rebuild_knowledge_vector_index(
    db: &Surreal<Db>,
    dim: usize,
) -> Result<(), MemoryError> {
    if !(HNSW_MIN_DIM..=HNSW_MAX_DIM).contains(&dim) {
        return Err(MemoryError::Storage(format!(
            "invalid HNSW dimension {dim}: must be {HNSW_MIN_DIM}..={HNSW_MAX_DIM}"
        )));
    }
    let sql = format!(
        "REMOVE INDEX IF EXISTS kn_vector_idx ON TABLE knowledge_node;
         DEFINE INDEX kn_vector_idx ON TABLE knowledge_node FIELDS embedding
             HNSW DIMENSION {dim} DIST COSINE EFC 150 M 12;"
    );
    db.query(&sql)
        .await
        .map_err(|e| MemoryError::Storage(format!("rebuild knowledge vector index failed: {e}")))?;
    Ok(())
}

/// Dimension of the existing `kn_vector_idx` HNSW index, or `None` if it doesn't exist.
/// Lets a restart reuse the index built in a previous run instead of rebuilding it.
pub async fn knowledge_vector_index_dim(db: &Surreal<Db>) -> Result<Option<usize>, MemoryError> {
    let mut res = db
        .query("INFO FOR TABLE knowledge_node")
        .await
        .map_err(|e| MemoryError::Storage(format!("knowledge vector index lookup failed: {e}")))?;
    let indexes: Option<std::collections::HashMap<String, String>> = res
        .take((0, "indexes"))
        .map_err(|e| MemoryError::Storage(format!("knowledge vector index lookup deserialize: {e}")))?;
    Ok(indexes
        .as_ref()
        .and_then(|idx| idx.get("kn_vector_idx"))
        .and_then(|definition| parse_hnsw_dimension(definition)))
}

/// Extracts `N` from an index definition containing `... HNSW DIMENSION N ...`.
fn parse_hnsw_dimension(definition: &str) -> Option<usize> {
    let (_, rest) = definition.split_once("DIMENSION ")?;
    rest.split_whitespace().next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_hnsw_dimension_from_index_definition() {
        let def = "DEFINE INDEX kn_vector_idx ON knowledge_node FIELDS embedding HNSW DIMENSION 768 DIST COSINE TYPE F32 EFC 150 M 12";
        assert_eq!(parse_hnsw_dimension(def), Some(768));
        assert_eq!(parse_hnsw_dimension("DEFINE INDEX x ON t FIELDS a"), None);
    }

    #[tokio::test]
    async fn migration_005_purges_cloud_keys_and_disables_cloud_provider() {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();

        // Recreate the pre-005 state: key fields defined, a cloud provider with a stored key
        // and vectors it produced, and the migration not yet applied.
        db.query(
            "DEFINE FIELD openai_api_key ON TABLE app_settings TYPE option<string>;
             CREATE app_settings CONTENT {
                 user_id: 'alice', embedding_provider: 'openai',
                 embedding_model: 'text-embedding-3-small', openai_api_key: 'sk-secret-1234',
                 ollama_base_url: 'http://localhost:11434', active_fingerprint: 'openai:x',
                 active_dimension: 32, updated_at: time::now()
             };
             CREATE knowledge_node CONTENT {
                 title: 't', content: 'c', node_type: 'atomic', status: 'active', tags: [],
                 aliases: [], properties: {}, embedding: [0.1, 0.2], user_id: 'alice',
                 created_by: 'user', created_at: time::now(), updated_at: time::now()
             };
             DELETE _schema_meta:`005_local_only_embeddings`;",
        )
        .await
        .and_then(surrealdb::Response::check)
        .unwrap();

        run_migration_005_local_only_embeddings(&db).await.unwrap();

        #[derive(serde::Deserialize)]
        struct Row {
            embedding_provider: String,
            active_fingerprint: Option<String>,
            openai_api_key: Option<String>,
        }
        let rows: Vec<Row> = db
            .query("SELECT embedding_provider, active_fingerprint, openai_api_key FROM app_settings")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].embedding_provider, "none");
        assert_eq!(rows[0].active_fingerprint, None);
        assert_eq!(rows[0].openai_api_key, None, "stored API key must be purged");

        let vectors: Vec<serde_json::Value> = db
            .query("SELECT VALUE embedding FROM knowledge_node WHERE embedding != NONE")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        assert!(vectors.is_empty(), "cloud-model vectors must be cleared");
    }

    #[tokio::test]
    async fn migration_006_turns_legacy_paths_into_primary_roots() {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();

        // Recreate a real pre-006 database: rows written while `module_ids` (and, on very
        // old rows, `created_by`) did not exist yet, so they lack those fields entirely.
        // DEFAULT does not backfill existing rows, which is what broke the first version
        // of this migration on a real database.
        db.query(
            "REMOVE FIELD module_ids ON TABLE knowledge_node;
             REMOVE FIELD created_by ON TABLE knowledge_node;
             CREATE knowledge_node CONTENT {
                 title: 'Old note', content: 'x', node_type: 'atomic', status: 'active',
                 tags: [], aliases: [], properties: {}, user_id: 'alice',
                 created_at: time::now(), updated_at: time::now()
             };",
        )
        .await
        .and_then(surrealdb::Response::check)
        .unwrap();

        db.query(
            "CREATE knowledge_node CONTENT {
                 title: 'Legacy', content: '', node_type: 'project', status: 'active', tags: [],
                 aliases: [], properties: { color: '#6366f1', path: 'D:/work/legacy' },
                 user_id: 'alice', project_id: 'p1',
                 created_at: time::now(), updated_at: time::now()
             };
             CREATE knowledge_node CONTENT {
                 title: 'No folder', content: '', node_type: 'project', status: 'active', tags: [],
                 aliases: [], properties: { color: '#6366f1' },
                 user_id: 'alice', project_id: 'p2',
                 created_at: time::now(), updated_at: time::now()
             };
             DELETE _schema_meta:`006_project_foundations`;
             DEFINE FIELD module_ids ON TABLE knowledge_node TYPE array<string> DEFAULT [];
             DEFINE FIELD created_by ON TABLE knowledge_node TYPE string DEFAULT 'user';",
        )
        .await
        .and_then(surrealdb::Response::check)
        .unwrap();

        run_migration_006_project_foundations(&db).await.unwrap();
        // Idempotent: a second run is a no-op.
        run_migration_006_project_foundations(&db).await.unwrap();

        #[derive(serde::Deserialize)]
        struct Row {
            project_id: String,
            roots: Vec<crate::project_roots::ProjectRoot>,
        }
        let mut rows: Vec<Row> = db
            .query("SELECT project_id, properties.roots AS roots FROM knowledge_node WHERE node_type = 'project'")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        rows.sort_by(|a, b| a.project_id.cmp(&b.project_id));

        assert_eq!(rows[0].roots.len(), 1);
        let root = &rows[0].roots[0];
        assert_eq!(root.id, "main");
        assert_eq!(root.path, "D:/work/legacy");
        assert_eq!(root.label, "Legacy");
        assert_eq!(root.role, crate::project_roots::RootRole::Primary);
        assert!(!root.index_documents, "document indexing stays opt-in");
        assert!(rows[1].roots.is_empty());

        // Every legacy row was healed and can be updated again.
        let unhealed: Vec<serde_json::Value> = db
            .query("SELECT VALUE id FROM knowledge_node WHERE module_ids = NONE OR created_by = NONE")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        assert!(unhealed.is_empty(), "rows left without module_ids/created_by");
        db.query("UPDATE knowledge_node SET updated_at = time::now() RETURN NONE")
            .await
            .and_then(surrealdb::Response::check)
            .expect("legacy rows must be updatable after migration 006");
    }

    #[tokio::test]
    async fn migration_007_attributes_user_created_nodes_to_the_self_person() {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();

        db.query(
            "CREATE users:local CONTENT { name: 'Jorge', onboarding_completed: true,
                 created_at: time::now(), updated_at: time::now() };
             CREATE knowledge_node CONTENT {
                 title: 'Mine', content: '', node_type: 'decision', status: 'active', tags: [],
                 aliases: [], properties: {}, user_id: 'alice', created_by: 'user',
                 created_at: time::now(), updated_at: time::now()
             };
             CREATE knowledge_node CONTENT {
                 title: 'By Claude', content: '', node_type: 'decision', status: 'active', tags: [],
                 aliases: [], properties: {}, user_id: 'alice', created_by: 'agent',
                 created_at: time::now(), updated_at: time::now()
             };
             DELETE _schema_meta:`007_people`;",
        )
        .await
        .and_then(surrealdb::Response::check)
        .unwrap();

        run_migration_007_people(&db).await.unwrap();
        run_migration_007_people(&db).await.unwrap();

        let people = crate::person_store::PersonStore::new(db.clone());
        let me = people.get_self("alice").await.unwrap().expect("self person created");
        assert_eq!(me.name, "Jorge");
        assert_eq!(people.list("alice").await.unwrap().len(), 1, "idempotent");

        #[derive(serde::Deserialize)]
        struct Row {
            title: String,
            author_id: Option<String>,
        }
        let rows: Vec<Row> = db
            .query("SELECT title, author_id FROM knowledge_node WHERE node_type = 'decision' ORDER BY title")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        assert_eq!(rows[0].title, "By Claude");
        assert_eq!(rows[0].author_id, None, "agent-created stays unknown");
        assert_eq!(rows[1].author_id.as_deref(), Some(me.id.as_str()));
    }
}
