// SurrealDB connection factory and schema initializer.
//
// Provides a single embedded SurrealDB connection (SurrealKV backend) shared
// across span_buffer and knowledge_store. Schemas are defined idempotently at
// open time so the caller never has to run migrations manually.
//
// Namespace: elodyne
// Database:  memory
//
// Tables:
//   span_buffer     — episodic conversation spans (replaces LanceDB)
//   knowledge_node  — knowledge graph nodes (new)
//   links           — typed edges between knowledge_node records (new)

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
// Schema SQL — span_buffer
// ---------------------------------------------------------------------------

const SPAN_BUFFER_SCHEMA: &str = "
DEFINE TABLE span_buffer SCHEMAFULL;
DEFINE FIELD span_id            ON TABLE span_buffer TYPE string;
DEFINE FIELD parent_span_id     ON TABLE span_buffer TYPE option<string>;
DEFINE FIELD session_id         ON TABLE span_buffer TYPE string;
DEFINE FIELD operator_id        ON TABLE span_buffer TYPE string;
DEFINE FIELD user_id            ON TABLE span_buffer TYPE option<string>;
DEFINE FIELD scope              ON TABLE span_buffer TYPE string;
DEFINE FIELD summary            ON TABLE span_buffer TYPE string;
DEFINE FIELD content            ON TABLE span_buffer TYPE string;
DEFINE FIELD embedding          ON TABLE span_buffer TYPE array<float>;
DEFINE FIELD embedding_model_ver ON TABLE span_buffer TYPE string;
DEFINE FIELD embedding_dim      ON TABLE span_buffer TYPE int;
DEFINE FIELD close_reason       ON TABLE span_buffer TYPE string;
DEFINE FIELD created_at         ON TABLE span_buffer TYPE datetime;
DEFINE FIELD archived           ON TABLE span_buffer TYPE bool DEFAULT false;

DEFINE INDEX span_user_idx  ON TABLE span_buffer FIELDS user_id;
DEFINE INDEX span_scope_idx ON TABLE span_buffer FIELDS scope;
DEFINE INDEX span_arch_idx  ON TABLE span_buffer FIELDS archived;

DEFINE ANALYZER span_analyzer TOKENIZERS class FILTERS lowercase, ascii;
DEFINE INDEX span_summary_fts ON TABLE span_buffer
    FIELDS summary SEARCH ANALYZER span_analyzer BM25;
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
// Schema SQL — kanban
// ---------------------------------------------------------------------------

const KANBAN_SCHEMA: &str = "
DEFINE TABLE kanban_projects SCHEMAFULL;
DEFINE FIELD user_id     ON TABLE kanban_projects TYPE string;
DEFINE FIELD name        ON TABLE kanban_projects TYPE string;
DEFINE FIELD color       ON TABLE kanban_projects TYPE string DEFAULT '#6366f1';
DEFINE FIELD description ON TABLE kanban_projects TYPE option<string>;
DEFINE FIELD path        ON TABLE kanban_projects TYPE option<string>;
DEFINE FIELD created_at  ON TABLE kanban_projects TYPE datetime;

DEFINE INDEX kp_user_idx ON TABLE kanban_projects FIELDS user_id;

DEFINE TABLE kanban_tasks SCHEMAFULL;
DEFINE FIELD user_id       ON TABLE kanban_tasks TYPE string;
DEFINE FIELD project_id    ON TABLE kanban_tasks TYPE option<string>;
DEFINE FIELD title         ON TABLE kanban_tasks TYPE string;
DEFINE FIELD description   ON TABLE kanban_tasks TYPE option<string>;
DEFINE FIELD priority      ON TABLE kanban_tasks TYPE option<string>;
DEFINE FIELD status        ON TABLE kanban_tasks TYPE string DEFAULT 'todo';
DEFINE FIELD due_date      ON TABLE kanban_tasks TYPE option<string>;
DEFINE FIELD position      ON TABLE kanban_tasks TYPE int DEFAULT 0;
DEFINE FIELD created_by      ON TABLE kanban_tasks TYPE string DEFAULT 'user';
DEFINE FIELD created_by_name ON TABLE kanban_tasks TYPE option<string>;
DEFINE FIELD agent_context   ON TABLE kanban_tasks TYPE option<string>;
DEFINE FIELD created_at    ON TABLE kanban_tasks TYPE datetime;
DEFINE FIELD updated_at    ON TABLE kanban_tasks TYPE datetime;

DEFINE INDEX kt_user_idx        ON TABLE kanban_tasks FIELDS user_id;
DEFINE INDEX kt_status_idx      ON TABLE kanban_tasks FIELDS status;
DEFINE INDEX kt_project_idx     ON TABLE kanban_tasks FIELDS project_id;
DEFINE INDEX kt_user_status_idx ON TABLE kanban_tasks FIELDS user_id, status;
DEFINE INDEX kt_user_pos_idx    ON TABLE kanban_tasks FIELDS user_id, position;
DEFINE INDEX kp_user_name_idx   ON TABLE kanban_projects FIELDS user_id, name;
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

    db.query(SPAN_BUFFER_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("span_buffer schema init failed: {e}");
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

    db.query(CANVAS_SETTINGS_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("canvas_settings schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    db.query(KANBAN_SCHEMA)
        .await
        .map_err(|e| {
            let msg = format!("kanban schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;

    tracing::info!(path = %path.display(), "SurrealDB connection opened");

    Ok(Arc::new(db))
}

// ---------------------------------------------------------------------------
// HNSW vector index helpers
// ---------------------------------------------------------------------------

/// (Re)create the HNSW vector index on span_buffer for the given embedding
/// dimension. Called by SpanBuffer when it detects a dimension change.
pub async fn rebuild_span_vector_index(db: &Surreal<Db>, dim: usize) -> Result<(), MemoryError> {
    let sql = format!(
        "REMOVE INDEX IF EXISTS span_vector_idx ON TABLE span_buffer;
         DEFINE INDEX span_vector_idx ON TABLE span_buffer FIELDS embedding
             HNSW DIMENSION {dim} DIST COSINE EFC 150 M 12;"
    );
    db.query(&sql)
        .await
        .map_err(|e| MemoryError::Storage(format!("rebuild span vector index failed: {e}")))?;
    Ok(())
}

/// (Re)create the HNSW vector index on knowledge_node for the given embedding
/// dimension. Called by KnowledgeStore when embeddings are first written.
pub async fn rebuild_knowledge_vector_index(
    db: &Surreal<Db>,
    dim: usize,
) -> Result<(), MemoryError> {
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
