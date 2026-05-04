// SpanBuffer — SurrealDB-backed store for processed conversation spans.
//
// Each row is one "topic" extracted from a closed span by the span processor.
// A single span can produce multiple topics. Topics are immutable once written
// — the episodic buffer is an append-only log (archive sets archived=true).
//
// Retrieval: dense embedding similarity via SurrealDB HNSW vector index +
// optional full-text search on the summary field.
//
use serde::{Deserialize, Serialize};
use surrealdb::Surreal;
use surrealdb::engine::local::Db;
use surrealdb::sql::Datetime as SurrealDatetime;
use uuid::Uuid;

use crate::surreal_db::{SurrealDb, rebuild_span_vector_index};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

const MAX_SUMMARY_LEN: usize = 2_000;
const MAX_CONTENT_LEN: usize = 50_000;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// A single topic ready to be inserted into the buffer.
#[derive(Debug)]
pub struct SpanBufferEntry {
    pub session_id: String,
    pub parent_span_id: Option<String>,
    pub operator_id: String,
    pub user_id: Option<String>,
    pub scope: String,
    pub summary: String,
    pub content: String,
    pub embedding: Vec<f32>,
    pub embedding_model_version: String,
    pub close_reason: String,
}

/// A topic retrieved from the buffer.
#[derive(Debug, Clone)]
pub struct BufferEntry {
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub session_id: String,
    pub operator_id: String,
    pub user_id: Option<String>,
    pub scope: String,
    pub summary: String,
    pub content: String,
    pub close_reason: String,
    pub created_at: String,
    pub archived: bool,
}

/// Search result with an optional similarity score.
#[derive(Debug, Clone)]
pub struct SearchHit {
    pub entry: BufferEntry,
    pub score: Option<f32>,
}

// ---------------------------------------------------------------------------
// Internal SurrealDB record shape
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SpanRecord {
    span_id: String,
    parent_span_id: Option<String>,
    session_id: String,
    operator_id: String,
    user_id: Option<String>,
    scope: String,
    summary: String,
    content: String,
    #[serde(default)]
    embedding: Vec<f32>,
    embedding_model_ver: String,
    embedding_dim: usize,
    close_reason: String,
    created_at: SurrealDatetime,
    archived: bool,
}

impl From<SpanRecord> for BufferEntry {
    fn from(r: SpanRecord) -> Self {
        Self {
            span_id: r.span_id,
            parent_span_id: r.parent_span_id,
            session_id: r.session_id,
            operator_id: r.operator_id,
            user_id: r.user_id,
            scope: r.scope,
            summary: r.summary,
            content: r.content,
            close_reason: r.close_reason,
            created_at: r.created_at.0.to_rfc3339(),
            archived: r.archived,
        }
    }
}

// ---------------------------------------------------------------------------
// SpanBuffer
// ---------------------------------------------------------------------------

/// SurrealDB-backed episodic span buffer.
#[derive(Debug, Clone)]
pub struct SpanBuffer {
    db: SurrealDb,
    embedding_dim: usize,
}

impl SpanBuffer {
    /// Open the span buffer for the given embedding dimension.
    ///
    /// If the stored dimension differs (detected by querying a sample record),
    /// all existing spans are deleted and the HNSW index is rebuilt for the
    /// new dimension — vector spaces are incompatible across models.
    pub async fn open(db: SurrealDb, embedding_dim: usize) -> Result<Self, MemoryError> {
        let existing_dim = detect_embedding_dim(&db).await?;

        match existing_dim {
            Some(d) if d != embedding_dim => {
                tracing::warn!(
                    existing = d,
                    new = embedding_dim,
                    "embedding dimension changed — clearing span_buffer and rebuilding index"
                );
                db.query("DELETE span_buffer")
                    .await
                    .map_err(|e| MemoryError::Storage(format!("clear span_buffer failed: {e}")))?;
                rebuild_span_vector_index(&db, embedding_dim).await?;
            }
            None => {
                // First run or empty table — build the index.
                rebuild_span_vector_index(&db, embedding_dim).await?;
            }
            Some(_) => {} // dimension matches, index already correct
        }

        Ok(Self { db, embedding_dim })
    }

    /// Insert a processed topic. Returns the generated span_id.
    pub async fn insert(&self, topic: &SpanBufferEntry) -> Result<String, MemoryError> {
        if topic.embedding.len() != self.embedding_dim {
            return Err(MemoryError::Embedding(format!(
                "embedding length {} != schema dim {}",
                topic.embedding.len(),
                self.embedding_dim
            )));
        }
        if topic.summary.len() > MAX_SUMMARY_LEN {
            return Err(MemoryError::Storage(format!(
                "summary exceeds {MAX_SUMMARY_LEN} bytes"
            )));
        }
        if topic.content.len() > MAX_CONTENT_LEN {
            return Err(MemoryError::Storage(format!(
                "content exceeds {MAX_CONTENT_LEN} bytes"
            )));
        }

        let span_id = Uuid::new_v4().to_string();
        let sid = span_id.clone();

        // SurrealDB 2.x .bind() cannot serialize Option::None (Rust enum).
        // Convert Option<String> fields to serde_json::Value explicitly so null
        // is sent as JSON null rather than as a Rust enum variant.
        let parent_id: serde_json::Value = topic
            .parent_span_id
            .as_ref()
            .map(|s| serde_json::Value::String(s.clone()))
            .unwrap_or(serde_json::Value::Null);
        let uid_val: serde_json::Value = topic
            .user_id
            .as_ref()
            .map(|s| serde_json::Value::String(s.clone()))
            .unwrap_or(serde_json::Value::Null);

        // SurrealDB 2.x response for CREATE contains NONE fields (for option<T> fields set to NONE)
        // that serde_json::Value can't deserialize. We execute the insert and then verify with a
        // separate count query that can safely ignore field-level type details.
        self.db
            .query(
                "CREATE span_buffer CONTENT {
                    span_id:            $span_id,
                    parent_span_id:     $parent_span_id,
                    session_id:         $session_id,
                    operator_id:        $operator_id,
                    user_id:            $user_id,
                    scope:              $scope,
                    summary:            $summary,
                    content:            $content,
                    embedding:          $embedding,
                    embedding_model_ver: $model,
                    embedding_dim:      $dim,
                    close_reason:       $close_reason,
                    created_at:         time::now(),
                    archived:           false
                }",
            )
            .bind(("span_id", sid))
            .bind(("parent_span_id", parent_id))
            .bind(("session_id", topic.session_id.clone()))
            .bind(("operator_id", topic.operator_id.clone()))
            .bind(("user_id", uid_val))
            .bind(("scope", topic.scope.clone()))
            .bind(("summary", topic.summary.clone()))
            .bind(("content", topic.content.clone()))
            .bind(("embedding", topic.embedding.clone()))
            .bind(("model", topic.embedding_model_version.clone()))
            .bind(("dim", self.embedding_dim))
            .bind(("close_reason", topic.close_reason.clone()))
            .await
            .map_err(|e| MemoryError::Storage(format!("span insert failed: {e}")))?;

        // Verify the record was actually created (schema validation failures are silent
        // at the .await level — they only show up as zero records).
        // span_id is a UUID (hex chars + hyphens only), safe to embed in SQL.
        let count = count_where(&self.db, &format!("span_id = '{span_id}'")).await?;
        if count == 0 {
            return Err(MemoryError::Storage(
                "span insert: record not found after CREATE — schema validation may have rejected the data".into(),
            ));
        }

        Ok(span_id)
    }

    /// Search by dense embedding similarity. Returns non-archived entries only.
    pub async fn search(
        &self,
        query_embedding: &[f32],
        user_id: Option<&str>,
        scope_filter: &[&str],
        limit: usize,
    ) -> Result<Vec<SearchHit>, MemoryError> {
        let limit = limit.min(200);
        if query_embedding.len() != self.embedding_dim {
            return Err(MemoryError::Embedding(format!(
                "query embedding length {} != schema dim {}",
                query_embedding.len(),
                self.embedding_dim
            )));
        }

        // Build optional filter clauses.
        let mut extra = String::from("archived = false");
        if let Some(uid) = user_id {
            extra.push_str(&format!(" AND user_id = '{}'", uid.replace('\'', "''")));
        }
        if !scope_filter.is_empty() {
            let scopes = scope_filter
                .iter()
                .map(|s| format!("'{}'", s.replace('\'', "''")))
                .collect::<Vec<_>>()
                .join(", ");
            extra.push_str(&format!(" AND scope IN [{scopes}]"));
        }

        let sql = format!(
            "SELECT *, vector::similarity::cosine(embedding, $query) AS _score
             FROM span_buffer
             WHERE {extra}
             ORDER BY _score DESC
             LIMIT {limit}"
        );

        let mut res = self
            .db
            .query(sql)
            .bind(("query", query_embedding.to_vec()))
            .await
            .map_err(|e| MemoryError::Storage(format!("span search failed: {e}")))?;

        let records: Vec<SpanRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("span search deserialize failed: {e}")))?;

        Ok(records
            .into_iter()
            .map(|r| SearchHit {
                entry: r.into(),
                score: None,
            })
            .collect())
    }

    /// List recent entries for a specific subject, newest first.
    pub async fn list_for_subject(
        &self,
        user_id: &str,
        limit: usize,
    ) -> Result<Vec<BufferEntry>, MemoryError> {
        let limit = limit.min(500);
        let user_id = user_id.to_owned();
        let mut res = self
            .db
            .query(
                "SELECT * FROM span_buffer
                 WHERE user_id = $uid AND archived = false
                 ORDER BY created_at DESC
                 LIMIT $limit",
            )
            .bind(("uid", user_id))
            .bind(("limit", limit))
            .await
            .map_err(|e| MemoryError::Storage(format!("list_for_subject failed: {e}")))?;

        let records: Vec<SpanRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("list_for_subject deserialize: {e}")))?;

        Ok(records.into_iter().map(Into::into).collect())
    }

    /// List recent entries across all subjects, newest first.
    pub async fn list_recent(&self, limit: usize) -> Result<Vec<BufferEntry>, MemoryError> {
        let limit = limit.min(500);
        let mut res = self
            .db
            .query(
                "SELECT * FROM span_buffer
                 WHERE archived = false
                 ORDER BY created_at DESC
                 LIMIT $limit",
            )
            .bind(("limit", limit))
            .await
            .map_err(|e| MemoryError::Storage(format!("list_recent failed: {e}")))?;

        let records: Vec<SpanRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("list_recent deserialize: {e}")))?;

        Ok(records.into_iter().map(Into::into).collect())
    }

    /// Count non-archived entries.
    pub async fn count_active(&self) -> Result<usize, MemoryError> {
        count_where(&self.db, "archived = false").await
    }

    /// Count all entries including archived.
    pub async fn count_all(&self) -> Result<usize, MemoryError> {
        count_where(&self.db, "true").await
    }

    /// Archive a span by id (set archived = true). Returns false if not found.
    pub async fn archive(&self, span_id: &str) -> Result<bool, MemoryError> {
        let span_id = span_id.to_owned();
        let mut res = self
            .db
            .query(
                "UPDATE span_buffer SET archived = true
                 WHERE span_id = $sid AND archived = false
                 RETURN BEFORE",
            )
            .bind(("sid", span_id))
            .await
            .map_err(|e| MemoryError::Storage(format!("archive failed: {e}")))?;

        let updated: Vec<SpanRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("archive deserialize: {e}")))?;

        Ok(!updated.is_empty())
    }

    /// Archive all non-archived spans older than `cutoff`. Returns count archived.
    pub async fn archive_older_than(
        &self,
        cutoff: &chrono::DateTime<chrono::Utc>,
    ) -> Result<usize, MemoryError> {
        let cutoff_str = cutoff.to_rfc3339();

        // $cutoff is an RFC3339 string; type::datetime() parses it inside SurrealQL so it
        // can be compared to the TYPE datetime field created_at.
        let mut res = self
            .db
            .query(
                "UPDATE span_buffer SET archived = true
                 WHERE archived = false AND created_at < type::datetime($cutoff)
                 RETURN BEFORE",
            )
            .bind(("cutoff", cutoff_str))
            .await
            .map_err(|e| MemoryError::Storage(format!("archive_older_than failed: {e}")))?;

        let updated: Vec<SpanRecord> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("archive_older_than deserialize: {e}")))?;

        Ok(updated.len())
    }

    /// Return unique user_ids with at least one active span.
    pub async fn distinct_active_users(&self) -> Result<Vec<String>, MemoryError> {
        #[derive(Deserialize)]
        struct Row {
            user_id: Option<String>,
        }

        let mut res = self
            .db
            .query(
                "SELECT user_id FROM span_buffer
                 WHERE archived = false AND user_id != NONE
                 GROUP BY user_id",
            )
            .await
            .map_err(|e| MemoryError::Storage(format!("distinct_active_users failed: {e}")))?;

        let rows: Vec<Row> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("distinct_active_users deserialize: {e}")))?;

        Ok(rows.into_iter().filter_map(|r| r.user_id).collect())
    }

    /// Archive oldest spans for a user beyond `max_count`, keeping newest.
    pub async fn archive_overflow_for_user(
        &self,
        user_id: &str,
        max_count: usize,
    ) -> Result<usize, MemoryError> {
        let user_id = user_id.to_owned();
        let mut res = self
            .db
            .query(
                "SELECT span_id, created_at FROM span_buffer
                 WHERE user_id = $uid AND archived = false
                 ORDER BY created_at DESC",
            )
            .bind(("uid", user_id))
            .await
            .map_err(|e| MemoryError::Storage(format!("archive_overflow query failed: {e}")))?;

        #[derive(Deserialize)]
        struct Row {
            span_id: String,
        }

        let rows: Vec<Row> = res
            .take(0)
            .map_err(|e| MemoryError::Storage(format!("archive_overflow deserialize: {e}")))?;

        if rows.len() <= max_count {
            return Ok(0);
        }

        let to_archive = &rows[max_count..];
        let mut archived = 0;
        for row in to_archive {
            match self.archive(&row.span_id).await {
                Ok(true) => archived += 1,
                Ok(false) => {}
                Err(e) => {
                    tracing::warn!(span_id = %row.span_id, error = %e, "archive_overflow: failed");
                }
            }
        }
        Ok(archived)
    }

    /// Delete all entries. Admin operation.
    pub async fn delete_all(&self) -> Result<usize, MemoryError> {
        let count = self.count_all().await?;
        if count > 0 {
            self.db
                .query("DELETE span_buffer")
                .await
                .map_err(|e| MemoryError::Storage(format!("delete_all failed: {e}")))?;
        }
        Ok(count)
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async fn count_where(db: &Surreal<Db>, filter: &str) -> Result<usize, MemoryError> {
    #[derive(Deserialize)]
    struct CountRow {
        count: usize,
    }

    let sql = format!("SELECT count() AS count FROM span_buffer WHERE {filter} GROUP ALL");
    let mut res = db
        .query(sql)
        .await
        .map_err(|e| MemoryError::Storage(format!("count query failed: {e}")))?;

    let rows: Vec<CountRow> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("count deserialize: {e}")))?;

    Ok(rows.first().map(|r| r.count).unwrap_or(0))
}

async fn detect_embedding_dim(db: &Surreal<Db>) -> Result<Option<usize>, MemoryError> {
    #[derive(Deserialize)]
    struct Row {
        embedding_dim: usize,
    }

    let mut res = db
        .query("SELECT embedding_dim FROM span_buffer WHERE archived = false LIMIT 1")
        .await
        .map_err(|e| MemoryError::Storage(format!("detect_embedding_dim failed: {e}")))?;

    let rows: Vec<Row> = res
        .take(0)
        .map_err(|e| MemoryError::Storage(format!("detect_embedding_dim deserialize: {e}")))?;

    Ok(rows.first().map(|r| r.embedding_dim))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const TEST_DIM: usize = 4;

    fn test_topic(summary: &str, subject: Option<&str>) -> SpanBufferEntry {
        SpanBufferEntry {
            session_id: "sess-001".into(),
            parent_span_id: None,
            operator_id: "maria".into(),
            user_id: subject.map(String::from),
            scope: "organization".into(),
            summary: summary.into(),
            content: "full turns here".into(),
            embedding: vec![0.1, 0.2, 0.3, 0.4],
            embedding_model_version: "test-v1".into(),
            close_reason: "cooldown".into(),
        }
    }

    async fn make_buffer(dir: &TempDir) -> SpanBuffer {
        let db = open_surreal_connection(dir.path()).await.unwrap();
        SpanBuffer::open(db, TEST_DIM).await.unwrap()
    }

    #[tokio::test]
    async fn insert_and_count() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        let id = buffer
            .insert(&test_topic("Roberto busca piso", Some("roberto")))
            .await
            .unwrap();
        assert!(!id.is_empty());
        assert_eq!(buffer.count_active().await.unwrap(), 1);
        assert_eq!(buffer.count_all().await.unwrap(), 1);
    }

    #[tokio::test]
    async fn list_for_subject_filters_correctly() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        buffer
            .insert(&test_topic("Roberto quiere Malasaña", Some("roberto")))
            .await
            .unwrap();
        buffer
            .insert(&test_topic("Carmen inversora", Some("carmen")))
            .await
            .unwrap();
        buffer
            .insert(&test_topic("Roberto cambió a Velarde", Some("roberto")))
            .await
            .unwrap();

        let roberto = buffer.list_for_subject("roberto", 10).await.unwrap();
        assert_eq!(roberto.len(), 2);

        let carmen = buffer.list_for_subject("carmen", 10).await.unwrap();
        assert_eq!(carmen.len(), 1);
    }

    #[tokio::test]
    async fn search_by_embedding() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        buffer
            .insert(&test_topic("Roberto busca piso 2 hab", Some("roberto")))
            .await
            .unwrap();

        let hits = buffer
            .search(&[0.1, 0.2, 0.3, 0.4], Some("roberto"), &["organization"], 5)
            .await
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].entry.summary.contains("Roberto"));
    }

    #[tokio::test]
    async fn archive_removes_from_active() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        let id = buffer
            .insert(&test_topic("old span", Some("test")))
            .await
            .unwrap();
        assert_eq!(buffer.count_active().await.unwrap(), 1);

        let archived = buffer.archive(&id).await.unwrap();
        assert!(archived);
        assert_eq!(buffer.count_active().await.unwrap(), 0);
        assert_eq!(buffer.count_all().await.unwrap(), 1);
    }

    #[tokio::test]
    async fn delete_all_wipes_everything() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        buffer
            .insert(&test_topic("span 1", Some("a")))
            .await
            .unwrap();
        buffer
            .insert(&test_topic("span 2", Some("b")))
            .await
            .unwrap();

        let deleted = buffer.delete_all().await.unwrap();
        assert_eq!(deleted, 2);
        assert_eq!(buffer.count_all().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn archive_overflow_keeps_newest() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        for i in 0..5u32 {
            buffer
                .insert(&test_topic(&format!("span {i}"), Some("alice")))
                .await
                .unwrap();
        }
        assert_eq!(buffer.count_active().await.unwrap(), 5);

        let archived = buffer.archive_overflow_for_user("alice", 3).await.unwrap();
        assert_eq!(archived, 2);
        assert_eq!(buffer.count_active().await.unwrap(), 3);
    }

    #[tokio::test]
    async fn distinct_active_users_returns_unique() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        buffer
            .insert(&test_topic("s1", Some("alice")))
            .await
            .unwrap();
        buffer
            .insert(&test_topic("s2", Some("alice")))
            .await
            .unwrap();
        buffer.insert(&test_topic("s3", Some("bob"))).await.unwrap();

        let mut users = buffer.distinct_active_users().await.unwrap();
        users.sort();
        assert_eq!(users, vec!["alice", "bob"]);
    }

    #[tokio::test]
    async fn archive_older_than_future_archives_all() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        for i in 0..3 {
            buffer
                .insert(&test_topic(&format!("span {i}"), Some("alice")))
                .await
                .unwrap();
        }
        assert_eq!(buffer.count_active().await.unwrap(), 3);

        let past = chrono::Utc::now() - chrono::Duration::days(1);
        let archived = buffer.archive_older_than(&past).await.unwrap();
        assert_eq!(archived, 0);

        let future = chrono::Utc::now() + chrono::Duration::days(1);
        let archived = buffer.archive_older_than(&future).await.unwrap();
        assert_eq!(archived, 3);
        assert_eq!(buffer.count_active().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn embedding_dim_mismatch_errors() {
        let dir = TempDir::new().unwrap();
        let buffer = make_buffer(&dir).await;

        let mut topic = test_topic("test", None);
        topic.embedding = vec![0.1, 0.2]; // wrong dim
        let result = buffer.insert(&topic).await;
        assert!(result.is_err());
    }
}
