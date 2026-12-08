// SurrealDB connection factory and schema initializer.
//
// Provides a single embedded SurrealDB connection (SurrealKV backend) shared across the
// stores. Every schema statement can run again on an existing database: tables and fields are
// `DEFINE ... OVERWRITE` (so a changed definition applies) and indexes `IF NOT EXISTS` (so they
// are not rebuilt on every start). There are no data migrations: the model changes by redefining the schema.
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
DEFINE TABLE IF NOT EXISTS review_item SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id         ON TABLE review_item TYPE string;
DEFINE FIELD OVERWRITE project_id      ON TABLE review_item TYPE string;
DEFINE FIELD OVERWRITE kind            ON TABLE review_item TYPE string;
DEFINE FIELD OVERWRITE state           ON TABLE review_item TYPE string DEFAULT 'open';
DEFINE FIELD OVERWRITE title           ON TABLE review_item TYPE string;
DEFINE FIELD OVERWRITE detail          ON TABLE review_item TYPE string DEFAULT '';
-- Identifies what the item is about (a pair of people), so it is raised only once.
DEFINE FIELD OVERWRITE payload         ON TABLE review_item FLEXIBLE TYPE object DEFAULT {};
DEFINE FIELD OVERWRITE created_by      ON TABLE review_item TYPE string DEFAULT 'agent';
DEFINE FIELD OVERWRITE created_by_name ON TABLE review_item TYPE option<string>;
DEFINE FIELD OVERWRITE agent_context   ON TABLE review_item TYPE option<string>;
DEFINE FIELD OVERWRITE created_at      ON TABLE review_item TYPE datetime;
DEFINE FIELD OVERWRITE resolved_at     ON TABLE review_item TYPE option<datetime>;
DEFINE INDEX IF NOT EXISTS ri_project_state_idx ON TABLE review_item FIELDS project_id, state;
";

const TRANSCRIPT_SCHEMA: &str = "
DEFINE TABLE IF NOT EXISTS transcript_message SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id    ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE project_id ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE session_id ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE seq        ON TABLE transcript_message TYPE int;
DEFINE FIELD OVERWRITE uid        ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE role       ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE kind       ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE text       ON TABLE transcript_message TYPE string;
DEFINE FIELD OVERWRITE at         ON TABLE transcript_message TYPE option<datetime>;
DEFINE FIELD OVERWRITE cut        ON TABLE transcript_message TYPE bool DEFAULT false;
DEFINE INDEX IF NOT EXISTS tm_seq_idx  ON TABLE transcript_message FIELDS project_id, session_id, seq;

DEFINE TABLE IF NOT EXISTS transcript_state SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id    ON TABLE transcript_state TYPE string;
DEFINE FIELD OVERWRITE project_id ON TABLE transcript_state TYPE string;
DEFINE FIELD OVERWRITE session_id ON TABLE transcript_state TYPE string;
DEFINE FIELD OVERWRITE offset     ON TABLE transcript_state TYPE int;
DEFINE FIELD OVERWRITE next_seq   ON TABLE transcript_state TYPE int;
DEFINE FIELD OVERWRITE file_size  ON TABLE transcript_state TYPE int;
DEFINE FIELD OVERWRITE updated_at ON TABLE transcript_state TYPE datetime;
";

const ACTIVITY_SCHEMA: &str = "
DEFINE TABLE IF NOT EXISTS activity_event SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id      ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE project_id   ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE source       ON TABLE activity_event TYPE string DEFAULT 'git';
DEFINE FIELD OVERWRITE kind         ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE sha          ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE author_name  ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE author_email ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE occurred_at  ON TABLE activity_event TYPE datetime;
DEFINE FIELD OVERWRITE title        ON TABLE activity_event TYPE string;
DEFINE FIELD OVERWRITE body         ON TABLE activity_event TYPE string DEFAULT '';
DEFINE FIELD OVERWRITE files        ON TABLE activity_event TYPE array<string> DEFAULT [];
DEFINE FIELD OVERWRITE files_total  ON TABLE activity_event TYPE int DEFAULT 0;
DEFINE FIELD OVERWRITE imported_at  ON TABLE activity_event TYPE datetime;
DEFINE INDEX IF NOT EXISTS ae_author_idx       ON TABLE activity_event FIELDS project_id, author_email;
DEFINE INDEX IF NOT EXISTS ae_project_time_idx ON TABLE activity_event FIELDS project_id, occurred_at;

DEFINE TABLE IF NOT EXISTS git_branch SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id        ON TABLE git_branch TYPE string;
DEFINE FIELD OVERWRITE project_id     ON TABLE git_branch TYPE string;
DEFINE FIELD OVERWRITE name           ON TABLE git_branch TYPE string;
DEFINE FIELD OVERWRITE remote         ON TABLE git_branch TYPE bool;
DEFINE FIELD OVERWRITE sha            ON TABLE git_branch TYPE string;
DEFINE FIELD OVERWRITE last_commit_at ON TABLE git_branch TYPE datetime;
DEFINE FIELD OVERWRITE author_name    ON TABLE git_branch TYPE string;
DEFINE FIELD OVERWRITE author_email   ON TABLE git_branch TYPE string;
DEFINE FIELD OVERWRITE title          ON TABLE git_branch TYPE string;
DEFINE INDEX IF NOT EXISTS gb_project_idx ON TABLE git_branch FIELDS project_id;

DEFINE TABLE IF NOT EXISTS git_import_state SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id        ON TABLE git_import_state TYPE string;
DEFINE FIELD OVERWRITE project_id     ON TABLE git_import_state TYPE string;
DEFINE FIELD OVERWRITE last_import_at ON TABLE git_import_state TYPE option<datetime>;
DEFINE FIELD OVERWRITE last_fetch_at  ON TABLE git_import_state TYPE option<datetime>;
DEFINE FIELD OVERWRITE last_error     ON TABLE git_import_state TYPE option<string>;
";

// ---------------------------------------------------------------------------
// Schema SQL — projects (the container of everything else)
// ---------------------------------------------------------------------------

const PROJECT_SCHEMA: &str = "
DEFINE TABLE IF NOT EXISTS project SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id     ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE name        ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE color       ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE description ON TABLE project TYPE option<string>;
DEFINE FIELD OVERWRITE stack       ON TABLE project TYPE option<string>;
DEFINE FIELD OVERWRITE conventions ON TABLE project TYPE option<string>;
DEFINE FIELD OVERWRITE roots       ON TABLE project TYPE array<object>;
DEFINE FIELD OVERWRITE roots[*].id              ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE roots[*].path            ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE roots[*].label           ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE roots[*].role            ON TABLE project TYPE string;
DEFINE FIELD OVERWRITE roots[*].index_documents ON TABLE project TYPE bool;
DEFINE FIELD OVERWRITE roots[*].exclude         ON TABLE project TYPE array<string>;
DEFINE FIELD OVERWRITE created_at  ON TABLE project TYPE datetime;
DEFINE FIELD OVERWRITE updated_at  ON TABLE project TYPE datetime;
DEFINE INDEX IF NOT EXISTS project_user_idx ON TABLE project FIELDS user_id;
";

// ---------------------------------------------------------------------------
// Schema SQL — the project memory model (entities, relations and their catalogs)
// ---------------------------------------------------------------------------

// Entity and relation types are rows of a catalog, not code: adding one is an insert. An
// entity is any piece of project knowledge (a person, a decision, a meeting...). A relation
// connects two things by reference (`entity:<uuid>` or `commit:<repo>:<sha>`), so it can
// point at anything, and it records who asserted it and whether it is confirmed.
const MODEL_SCHEMA: &str = "
DEFINE TABLE IF NOT EXISTS entity_type SCHEMAFULL;
DEFINE FIELD OVERWRITE key         ON TABLE entity_type TYPE string;
DEFINE FIELD OVERWRITE name        ON TABLE entity_type TYPE string;
DEFINE FIELD OVERWRITE parent      ON TABLE entity_type TYPE option<string>;
DEFINE FIELD OVERWRITE description ON TABLE entity_type TYPE string;
DEFINE FIELD OVERWRITE builtin     ON TABLE entity_type TYPE bool;
DEFINE FIELD OVERWRITE created_by  ON TABLE entity_type TYPE string;
DEFINE FIELD OVERWRITE created_at  ON TABLE entity_type TYPE datetime;
DEFINE INDEX IF NOT EXISTS et_key_idx ON TABLE entity_type FIELDS key UNIQUE;

DEFINE TABLE IF NOT EXISTS relation_type SCHEMAFULL;
DEFINE FIELD OVERWRITE name        ON TABLE relation_type TYPE string;
DEFINE FIELD OVERWRITE inverse     ON TABLE relation_type TYPE string;
DEFINE FIELD OVERWRITE description ON TABLE relation_type TYPE string;
DEFINE FIELD OVERWRITE pairs       ON TABLE relation_type TYPE array<string>;
DEFINE FIELD OVERWRITE builtin     ON TABLE relation_type TYPE bool;
DEFINE FIELD OVERWRITE created_by  ON TABLE relation_type TYPE string;
DEFINE FIELD OVERWRITE created_at  ON TABLE relation_type TYPE datetime;
DEFINE INDEX IF NOT EXISTS rt_name_idx ON TABLE relation_type FIELDS name UNIQUE;

DEFINE TABLE IF NOT EXISTS entity SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id         ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE project_id      ON TABLE entity TYPE option<string>;
DEFINE FIELD OVERWRITE kind            ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE subtype         ON TABLE entity TYPE option<string>;
DEFINE FIELD OVERWRITE title           ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE title_key       ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE summary         ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE content         ON TABLE entity TYPE option<string>;
DEFINE FIELD OVERWRITE status          ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE confirmation    ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE occurred_at     ON TABLE entity TYPE option<datetime>;
DEFINE FIELD OVERWRITE occurred_day_only ON TABLE entity TYPE option<bool>;
DEFINE FIELD OVERWRITE origin          ON TABLE entity FLEXIBLE TYPE object;
DEFINE FIELD OVERWRITE fields          ON TABLE entity FLEXIBLE TYPE object;
DEFINE FIELD OVERWRITE created_by      ON TABLE entity TYPE string;
DEFINE FIELD OVERWRITE created_by_name ON TABLE entity TYPE option<string>;
DEFINE FIELD OVERWRITE agent_context   ON TABLE entity TYPE option<string>;
DEFINE FIELD OVERWRITE created_at      ON TABLE entity TYPE datetime;
DEFINE FIELD OVERWRITE updated_at      ON TABLE entity TYPE datetime;
DEFINE FIELD OVERWRITE embedding       ON TABLE entity TYPE option<array<float>>;
DEFINE INDEX IF NOT EXISTS ent_user_kind_idx ON TABLE entity FIELDS user_id, kind;
DEFINE INDEX IF NOT EXISTS ent_project_idx   ON TABLE entity FIELDS project_id;
DEFINE INDEX IF NOT EXISTS ent_project_time_idx ON TABLE entity FIELDS project_id, occurred_at;
DEFINE INDEX IF NOT EXISTS ent_title_idx     ON TABLE entity FIELDS user_id, project_id, kind, title_key;
DEFINE INDEX IF NOT EXISTS ent_session_idx   ON TABLE entity FIELDS fields.session_id;
DEFINE ANALYZER IF NOT EXISTS ent_analyzer TOKENIZERS class FILTERS lowercase, ascii;
DEFINE INDEX IF NOT EXISTS ent_title_fts   ON TABLE entity FIELDS title   SEARCH ANALYZER ent_analyzer BM25;
DEFINE INDEX IF NOT EXISTS ent_summary_fts ON TABLE entity FIELDS summary SEARCH ANALYZER ent_analyzer BM25;
DEFINE INDEX IF NOT EXISTS ent_content_fts ON TABLE entity FIELDS content SEARCH ANALYZER ent_analyzer BM25;

DEFINE TABLE IF NOT EXISTS entity_relation SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id           ON TABLE entity_relation TYPE string;
DEFINE FIELD OVERWRITE project_id        ON TABLE entity_relation TYPE option<string>;
DEFINE FIELD OVERWRITE from_ref          ON TABLE entity_relation TYPE string;
DEFINE FIELD OVERWRITE to_ref            ON TABLE entity_relation TYPE string;
DEFINE FIELD OVERWRITE relation          ON TABLE entity_relation TYPE string;
DEFINE FIELD OVERWRITE asserted_by       ON TABLE entity_relation TYPE string;
DEFINE FIELD OVERWRITE asserted_by_name  ON TABLE entity_relation TYPE option<string>;
DEFINE FIELD OVERWRITE confirmation      ON TABLE entity_relation TYPE string;
DEFINE FIELD OVERWRITE note              ON TABLE entity_relation TYPE option<string>;
DEFINE FIELD OVERWRITE created_at        ON TABLE entity_relation TYPE datetime;
DEFINE FIELD OVERWRITE ended_at          ON TABLE entity_relation TYPE option<datetime>;
DEFINE INDEX IF NOT EXISTS er_from_idx ON TABLE entity_relation FIELDS user_id, from_ref;
DEFINE INDEX IF NOT EXISTS er_project_idx ON TABLE entity_relation FIELDS project_id;
DEFINE INDEX IF NOT EXISTS er_to_idx   ON TABLE entity_relation FIELDS user_id, to_ref;

-- How a person is recognised: an email (unique per user) or an alias (may be shared).
DEFINE TABLE IF NOT EXISTS person_identity SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id    ON TABLE person_identity TYPE string;
DEFINE FIELD OVERWRITE person     ON TABLE person_identity TYPE string;
DEFINE FIELD OVERWRITE kind       ON TABLE person_identity TYPE string;
DEFINE FIELD OVERWRITE value      ON TABLE person_identity TYPE string;
DEFINE FIELD OVERWRITE value_key  ON TABLE person_identity TYPE string;
DEFINE FIELD OVERWRITE created_at ON TABLE person_identity TYPE datetime;
DEFINE INDEX IF NOT EXISTS pi_person_idx ON TABLE person_identity FIELDS user_id, person;
DEFINE INDEX IF NOT EXISTS pi_value_idx  ON TABLE person_identity FIELDS user_id, kind, value_key;
";

// ---------------------------------------------------------------------------
// Schema SQL — app settings (embedding provider configuration)
// ---------------------------------------------------------------------------

const APP_SETTINGS_SCHEMA: &str = "
DEFINE TABLE IF NOT EXISTS app_settings SCHEMAFULL;
DEFINE FIELD OVERWRITE user_id            ON TABLE app_settings TYPE string;
DEFINE FIELD OVERWRITE embedding_provider ON TABLE app_settings TYPE string DEFAULT 'none';
DEFINE FIELD OVERWRITE embedding_model    ON TABLE app_settings TYPE string DEFAULT '';
DEFINE FIELD OVERWRITE ollama_base_url    ON TABLE app_settings TYPE string DEFAULT 'http://localhost:11434';
DEFINE FIELD OVERWRITE active_fingerprint ON TABLE app_settings TYPE option<string>;
DEFINE FIELD OVERWRITE active_dimension   ON TABLE app_settings TYPE option<int>;
DEFINE FIELD OVERWRITE updated_at         ON TABLE app_settings TYPE datetime;

DEFINE INDEX IF NOT EXISTS as_user_idx ON TABLE app_settings FIELDS user_id UNIQUE;
";

// ---------------------------------------------------------------------------
// Schema SQL — users (single-user profile + onboarding)
// ---------------------------------------------------------------------------

const USERS_SCHEMA: &str = "
DEFINE TABLE IF NOT EXISTS users SCHEMAFULL;
DEFINE FIELD OVERWRITE name                 ON TABLE users TYPE string;
DEFINE FIELD OVERWRITE onboarding_completed ON TABLE users TYPE bool DEFAULT false;
DEFINE FIELD OVERWRITE created_at           ON TABLE users TYPE datetime;
DEFINE FIELD OVERWRITE updated_at           ON TABLE users TYPE datetime;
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

    let schemas: [(&str, &str); 7] = [
        ("project", PROJECT_SCHEMA),
        ("project memory", MODEL_SCHEMA),
        ("activity", ACTIVITY_SCHEMA),
        ("transcripts", TRANSCRIPT_SCHEMA),
        ("review", REVIEW_SCHEMA),
        ("app_settings", APP_SETTINGS_SCHEMA),
        ("users", USERS_SCHEMA),
    ];
    for (name, sql) in schemas {
        db.query(sql).await.and_then(surrealdb::Response::check).map_err(|e| {
            let msg = format!("{name} schema init failed: {e}");
            tracing::error!("{msg}");
            MemoryError::Storage(msg)
        })?;
    }

    backfill_day_only_dates(&db).await?;

    let db = Arc::new(db);
    // The built-in entity and relation types are part of the schema: every store relies on them.
    crate::catalog::CatalogStore::new(db.clone()).seed().await?;

    tracing::info!(path = %path.display(), "SurrealDB connection opened");
    Ok(db)
}

/// Facts saved before `occurred_day_only` existed carry no precision. A date given as a bare day
/// was stored at 00:00 UTC, which is the evening of the day before in the Americas: those move to
/// 12:00 UTC and are flagged as day-only; every other dated fact is flagged as having a time.
/// Safe to run on every start: only rows without the flag are touched.
async fn backfill_day_only_dates(db: &Surreal<Db>) -> Result<(), MemoryError> {
    db.query(
        "UPDATE entity SET occurred_at = occurred_at + 12h, occurred_day_only = true
           WHERE occurred_at != NONE AND occurred_day_only = NONE
             AND time::hour(occurred_at) = 0 AND time::minute(occurred_at) = 0 AND time::second(occurred_at) = 0;
         UPDATE entity SET occurred_day_only = false
           WHERE occurred_at != NONE AND occurred_day_only = NONE;",
    )
    .await
    .and_then(surrealdb::Response::check)
    .map_err(|e| MemoryError::Storage(format!("dated facts backfill failed: {e}")))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// HNSW vector index helpers
// ---------------------------------------------------------------------------

const HNSW_MIN_DIM: usize = 32;
const HNSW_MAX_DIM: usize = 4096;

/// (Re)creates the HNSW vector index on `entity.embedding` for the given dimension.
pub async fn rebuild_entity_vector_index(db: &Surreal<Db>, dim: usize) -> Result<(), MemoryError> {
    if !(HNSW_MIN_DIM..=HNSW_MAX_DIM).contains(&dim) {
        return Err(MemoryError::Storage(format!(
            "invalid HNSW dimension {dim}: must be {HNSW_MIN_DIM}..={HNSW_MAX_DIM}"
        )));
    }
    let sql = format!(
        "REMOVE INDEX IF EXISTS ent_vector_idx ON TABLE entity;
         DEFINE INDEX IF NOT EXISTS ent_vector_idx ON TABLE entity FIELDS embedding
             HNSW DIMENSION {dim} DIST COSINE EFC 150 M 12;"
    );
    db.query(&sql)
        .await
        .and_then(surrealdb::Response::check)
        .map_err(|e| MemoryError::Storage(format!("rebuild entity vector index failed: {e}")))?;
    Ok(())
}

/// Dimension of the existing `ent_vector_idx` HNSW index, or `None` if it doesn't exist.
/// Lets a restart reuse the index built in a previous run instead of rebuilding it.
pub async fn entity_vector_index_dim(db: &Surreal<Db>) -> Result<Option<usize>, MemoryError> {
    let mut res = db
        .query("INFO FOR TABLE entity")
        .await
        .map_err(|e| MemoryError::Storage(format!("entity vector index lookup failed: {e}")))?;
    let indexes: Option<std::collections::HashMap<String, String>> = res
        .take((0, "indexes"))
        .map_err(|e| MemoryError::Storage(format!("entity vector index lookup deserialize: {e}")))?;
    Ok(indexes
        .as_ref()
        .and_then(|idx| idx.get("ent_vector_idx"))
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
        let def = "DEFINE INDEX ent_vector_idx ON entity FIELDS embedding HNSW DIMENSION 768 DIST COSINE TYPE F32 EFC 150 M 12";
        assert_eq!(parse_hnsw_dimension(def), Some(768));
        assert_eq!(parse_hnsw_dimension("DEFINE INDEX x ON t FIELDS a"), None);
    }

    #[tokio::test]
    async fn an_existing_database_opens_again() {
        let dir = tempfile::tempdir().unwrap();
        {
            let db = open_surreal_connection(dir.path()).await.expect("first open");
            crate::ProjectStore::new(db).create(crate::NewProject {
                user_id: "u".into(), name: "Acme".into(), color: None, path: None,
                description: None, stack: None, conventions: None,
            }).await.expect("write");
        }
        // SurrealKV closes in the background once the last handle is dropped.
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let db = open_surreal_connection(dir.path()).await.expect("the schema must apply again on restart");
        let mut res = db.query("SELECT VALUE name FROM project").await.unwrap();
        let names: Vec<String> = res.take(0).unwrap();
        assert_eq!(names, ["Acme"], "the data survives the restart");
    }

    #[tokio::test]
    async fn facts_dated_before_the_precision_flag_are_fixed_on_start() {
        let dir = tempfile::tempdir().unwrap();
        {
            let db = open_surreal_connection(dir.path()).await.unwrap();
            // As an older version stored them: no flag; a bare day at 00:00 UTC, and a real time.
            db.query(
                "CREATE entity:a SET user_id='u', kind='decision', title='bare day', title_key='bare day', summary='',
                    status='active', confirmation='confirmed', occurred_at=<datetime>'2026-09-02T00:00:00Z',
                    origin={}, fields={}, created_by='agent', created_at=time::now(), updated_at=time::now();
                 CREATE entity:b SET user_id='u', kind='decision', title='with time', title_key='with time', summary='',
                    status='active', confirmation='confirmed', occurred_at=<datetime>'2026-09-02T15:30:00Z',
                    origin={}, fields={}, created_by='agent', created_at=time::now(), updated_at=time::now();
                 CREATE entity:c SET user_id='u', kind='decision', title='no date', title_key='no date', summary='',
                    status='active', confirmation='confirmed',
                    origin={}, fields={}, created_by='agent', created_at=time::now(), updated_at=time::now();",
            ).await.unwrap().check().unwrap();
        }
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let db = open_surreal_connection(dir.path()).await.unwrap();
        let mut res = db.query("SELECT meta::id(id) AS id, IF occurred_at != NONE THEN <string>occurred_at ELSE NONE END AS at, occurred_day_only AS day FROM entity ORDER BY id").await.unwrap();
        let rows: Vec<serde_json::Value> = res.take(0).unwrap();
        assert_eq!(rows[0]["at"], "2026-09-02T12:00:00Z", "a bare day moves to noon");
        assert_eq!(rows[0]["day"], true);
        assert_eq!(rows[1]["at"], "2026-09-02T15:30:00Z", "a real time is untouched");
        assert_eq!(rows[1]["day"], false);
        assert!(rows[2]["at"].is_null() && rows[2]["day"].is_null(), "no date, no flag");
        // Running again changes nothing.
        super::backfill_day_only_dates(&db).await.unwrap();
        let mut res = db.query("SELECT <string>occurred_at AS at FROM entity:a").await.unwrap();
        let again: Vec<serde_json::Value> = res.take(0).unwrap();
        assert_eq!(again[0]["at"], "2026-09-02T12:00:00Z");
    }
}
