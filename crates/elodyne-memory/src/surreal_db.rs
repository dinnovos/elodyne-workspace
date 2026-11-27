// SurrealDB connection factory and schema initializer.
//
// Provides a single embedded SurrealDB connection (SurrealKV backend) shared across the
// stores. Every schema statement is idempotent (`DEFINE ...`), so opening an existing database
// is safe. There are no data migrations: the model changes by redefining the schema.
//
// Namespace: elodyne
// Database:  memory

use std::path::Path;
use std::sync::Arc;

use surrealdb::Surreal;
use surrealdb::engine::local::{Db, SurrealKv};

use crate::error::MemoryError;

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
DEFINE FIELD payload         ON TABLE review_item FLEXIBLE TYPE object DEFAULT {};
DEFINE FIELD created_by      ON TABLE review_item TYPE string DEFAULT 'agent';
DEFINE FIELD created_by_name ON TABLE review_item TYPE option<string>;
DEFINE FIELD agent_context   ON TABLE review_item TYPE option<string>;
DEFINE FIELD created_at      ON TABLE review_item TYPE datetime;
DEFINE FIELD resolved_at     ON TABLE review_item TYPE option<datetime>;
DEFINE INDEX ri_project_state_idx ON TABLE review_item FIELDS project_id, state;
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
DEFINE FIELD occurred_at  ON TABLE activity_event TYPE datetime;
DEFINE FIELD title        ON TABLE activity_event TYPE string;
DEFINE FIELD body         ON TABLE activity_event TYPE string DEFAULT '';
DEFINE FIELD files        ON TABLE activity_event TYPE array<string> DEFAULT [];
DEFINE FIELD files_total  ON TABLE activity_event TYPE int DEFAULT 0;
DEFINE FIELD module_ids   ON TABLE activity_event TYPE array<string> DEFAULT [];
DEFINE FIELD imported_at  ON TABLE activity_event TYPE datetime;
DEFINE INDEX ae_author_idx       ON TABLE activity_event FIELDS project_id, author_email;
DEFINE INDEX ae_project_time_idx ON TABLE activity_event FIELDS project_id, occurred_at;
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
// Schema SQL — projects (the container of everything else)
// ---------------------------------------------------------------------------

const PROJECT_SCHEMA: &str = "
DEFINE TABLE project SCHEMAFULL;
DEFINE FIELD user_id     ON TABLE project TYPE string;
DEFINE FIELD name        ON TABLE project TYPE string;
DEFINE FIELD color       ON TABLE project TYPE string;
DEFINE FIELD description ON TABLE project TYPE option<string>;
DEFINE FIELD stack       ON TABLE project TYPE option<string>;
DEFINE FIELD conventions ON TABLE project TYPE option<string>;
DEFINE FIELD roots       ON TABLE project TYPE array<object>;
DEFINE FIELD roots[*].id              ON TABLE project TYPE string;
DEFINE FIELD roots[*].path            ON TABLE project TYPE string;
DEFINE FIELD roots[*].label           ON TABLE project TYPE string;
DEFINE FIELD roots[*].role            ON TABLE project TYPE string;
DEFINE FIELD roots[*].index_documents ON TABLE project TYPE bool;
DEFINE FIELD roots[*].exclude         ON TABLE project TYPE array<string>;
DEFINE FIELD created_at  ON TABLE project TYPE datetime;
DEFINE FIELD updated_at  ON TABLE project TYPE datetime;
DEFINE INDEX project_user_idx ON TABLE project FIELDS user_id;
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
DEFINE INDEX er_project_idx ON TABLE entity_relation FIELDS project_id;
DEFINE INDEX er_to_idx   ON TABLE entity_relation FIELDS user_id, to_ref;

-- How a person is recognised: an email (unique per user) or an alias (may be shared).
DEFINE TABLE person_identity SCHEMAFULL;
DEFINE FIELD user_id    ON TABLE person_identity TYPE string;
DEFINE FIELD person     ON TABLE person_identity TYPE string;
DEFINE FIELD kind       ON TABLE person_identity TYPE string;
DEFINE FIELD value      ON TABLE person_identity TYPE string;
DEFINE FIELD value_key  ON TABLE person_identity TYPE string;
DEFINE FIELD created_at ON TABLE person_identity TYPE datetime;
DEFINE INDEX pi_person_idx ON TABLE person_identity FIELDS user_id, person;
DEFINE INDEX pi_value_idx  ON TABLE person_identity FIELDS user_id, kind, value_key;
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

    let schemas: [(&str, &str); 11] = [
        ("knowledge", KNOWLEDGE_SCHEMA),
        ("project", PROJECT_SCHEMA),
        ("project memory", MODEL_SCHEMA),
        ("canvas_settings", CANVAS_SETTINGS_SCHEMA),
        ("activity", ACTIVITY_SCHEMA),
        ("review", REVIEW_SCHEMA),
        ("app_settings", APP_SETTINGS_SCHEMA),
        ("agent_learnings", AGENT_LEARNINGS_SCHEMA),
        ("work_sessions", WORK_SESSIONS_SCHEMA),
        ("work_session_logs", WORK_SESSION_LOGS_SCHEMA),
        ("users", USERS_SCHEMA),
    ];
    for (name, sql) in schemas {
        db.query(sql).await.and_then(surrealdb::Response::check).map_err(|e| {
            let msg = format!("{name} schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;
    }

    let db = Arc::new(db);
    // The built-in entity and relation types are part of the schema: every store relies on them.
    crate::catalog::CatalogStore::new(db.clone()).seed().await?;

    tracing::info!(path = %path.display(), "SurrealDB connection opened");
    Ok(db)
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
    #[test]
    fn parses_hnsw_dimension_from_index_definition() {
        let def = "DEFINE INDEX kn_vector_idx ON knowledge_node FIELDS embedding HNSW DIMENSION 768 DIST COSINE TYPE F32 EFC 150 M 12";
        assert_eq!(parse_hnsw_dimension(def), Some(768));
        assert_eq!(parse_hnsw_dimension("DEFINE INDEX x ON t FIELDS a"), None);
    }
}
