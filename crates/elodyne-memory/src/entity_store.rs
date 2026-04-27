// Entity store — named entities and directed relations (knowledge graph).
//
// Stores extracted entity triples (subject, relation, object) derived from
// user facts. Enables graph traversal during memory recall, connecting
// related entities across conversation sessions.
//
// Three SQLite tables:
//   entities         — named entities with kind and aliases
//   entity_relations — directed edges between entities with temporal validity
//   relation_types   — exclusive vs cumulative classification per relation name
//   relation_sources — multi-source tracking: which spans/facts support a relation

use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use rusqlite::OptionalExtension;

use crate::db::{SqliteDb, map_sql};
use crate::traits::MemoryError;

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const SCHEMA_SQL: &str = "
    CREATE TABLE IF NOT EXISTS entities (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL,
        name        TEXT NOT NULL,
        kind        TEXT NOT NULL,
        aliases     TEXT NOT NULL DEFAULT '[]',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_entities_name
        ON entities(user_id, name);
    CREATE INDEX IF NOT EXISTS idx_entities_user
        ON entities(user_id);

    CREATE TABLE IF NOT EXISTS entity_relations (
        id              TEXT PRIMARY KEY,
        user_id         TEXT NOT NULL,
        from_entity_id  TEXT NOT NULL,
        relation        TEXT NOT NULL,
        to_entity_id    TEXT NOT NULL,
        confidence      REAL NOT NULL DEFAULT 0.8,
        source_fact_id  TEXT,
        source_span_id  TEXT,
        valid_from      TEXT NOT NULL,
        valid_to        TEXT,
        FOREIGN KEY (from_entity_id) REFERENCES entities(id),
        FOREIGN KEY (to_entity_id)   REFERENCES entities(id)
    );
    CREATE INDEX IF NOT EXISTS idx_relations_from
        ON entity_relations(from_entity_id);
    CREATE INDEX IF NOT EXISTS idx_relations_to
        ON entity_relations(to_entity_id);
    CREATE INDEX IF NOT EXISTS idx_relations_user
        ON entity_relations(user_id);
    CREATE INDEX IF NOT EXISTS idx_relations_valid
        ON entity_relations(user_id, valid_to);

    CREATE TABLE IF NOT EXISTS relation_types (
        relation    TEXT PRIMARY KEY,
        kind        TEXT NOT NULL CHECK(kind IN ('exclusive', 'cumulative')),
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );

    CREATE TABLE IF NOT EXISTS relation_sources (
        id          TEXT PRIMARY KEY,
        relation_id TEXT NOT NULL,
        span_id     TEXT,
        fact_id     TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
        FOREIGN KEY (relation_id) REFERENCES entity_relations(id)
    );
    CREATE INDEX IF NOT EXISTS idx_rel_sources_relation
        ON relation_sources(relation_id);
";

// Default classification for common relation types.
const DEFAULT_RELATION_TYPES: &[(&str, &str)] = &[
    // Exclusive — only one active at a time per (user, from_entity, relation)
    ("trabaja_en", "exclusive"),
    ("vive_en", "exclusive"),
    ("casado_con", "exclusive"),
    ("estudia_en", "exclusive"),
    ("dirige", "exclusive"),
    ("lidera", "exclusive"),
    ("trabaja_como", "exclusive"),
    ("es_de", "exclusive"),
    ("tiene_sede_en", "exclusive"),
    ("nacio_en", "exclusive"),
    // Cumulative — many can be active simultaneously
    ("tiene_hijo", "cumulative"),
    ("tiene_hija", "cumulative"),
    ("tiene_amigo", "cumulative"),
    ("trabaja_con", "cumulative"),
    ("habla", "cumulative"),
    ("usa", "cumulative"),
    ("conoce", "cumulative"),
    ("tiene_mascota", "cumulative"),
    ("pertenece_a", "cumulative"),
    ("tiene_skill", "cumulative"),
    ("tiene_proyecto", "cumulative"),
    ("tiene_cliente", "cumulative"),
    ("colabora_con", "cumulative"),
];

// Max triples accepted per call to bound LLM-sourced input.
const MAX_TRIPLES_PER_SPAN: usize = 50;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// Kind of named entity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    Person,
    Organization,
    Project,
    Technology,
    Place,
    Concept,
}

impl EntityKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EntityKind::Person => "person",
            EntityKind::Organization => "organization",
            EntityKind::Project => "project",
            EntityKind::Technology => "technology",
            EntityKind::Place => "place",
            EntityKind::Concept => "concept",
        }
    }

    fn from_str(s: &str) -> Self {
        match s {
            "person" => EntityKind::Person,
            "organization" => EntityKind::Organization,
            "project" => EntityKind::Project,
            "technology" => EntityKind::Technology,
            "place" => EntityKind::Place,
            _ => EntityKind::Concept,
        }
    }
}

/// A named entity known about a user.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entity {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub kind: EntityKind,
    pub aliases: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A directed relation between two entities.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityRelation {
    pub id: String,
    pub user_id: String,
    pub from_entity_id: String,
    pub relation: String,
    pub to_entity_id: String,
    pub confidence: f64,
    pub source_fact_id: Option<String>,
    pub source_span_id: Option<String>,
    pub valid_from: String,
    pub valid_to: Option<String>,
}

/// Raw triple as extracted by the LLM.
#[derive(Debug, Clone, Deserialize)]
pub struct EntityTriple {
    pub subject: String,
    pub subject_kind: EntityKind,
    pub relation: String,
    pub object: String,
    pub object_kind: EntityKind,
    pub confidence: f64,
}

/// A single relation edge for display in recall results.
#[derive(Debug, Clone, Serialize)]
pub struct RelationEdge {
    pub from_name: String,
    pub relation: String,
    pub to_name: String,
    pub confidence: f64,
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/// SQLite-backed entity and relation store.
#[derive(Debug, Clone)]
pub struct EntityStore {
    db: SqliteDb,
}

impl EntityStore {
    /// Open (or create) the entity database.
    pub fn new(db_path: &Path) -> Result<Self, MemoryError> {
        let db = SqliteDb::open(db_path, SCHEMA_SQL)?;
        {
            let conn = db.conn()?;
            run_migrations(&conn)?;
            populate_default_relation_types(&conn)?;
        }
        Ok(Self { db })
    }

    // -----------------------------------------------------------------------
    // Write
    // -----------------------------------------------------------------------

    /// Insert a batch of entity triples extracted from facts or a span.
    ///
    /// Behaviour per relation type (from `relation_types` table):
    /// - exclusive: closes all active relations with the same (from, relation)
    ///   but different target before inserting. Prevents contradictions like
    ///   two simultaneous `trabaja_en` edges.
    /// - cumulative: allows multiple active relations. Doesn't close anything.
    ///
    /// Multi-source (Phase 2): before creating a new relation, checks if a
    /// matching (from, relation, to) edge already exists (even if closed).
    /// If found, re-activates it and adds a source record instead of duplicating.
    ///
    /// Skips triples below `min_confidence`. All writes run in one transaction.
    /// Caps input at MAX_TRIPLES_PER_SPAN.
    pub fn insert_triples(
        &self,
        user_id: &str,
        triples: &[EntityTriple],
        source_fact_id: Option<&str>,
        source_span_id: Option<&str>,
        min_confidence: f64,
    ) -> Result<usize, MemoryError> {
        let triples = if triples.len() > MAX_TRIPLES_PER_SPAN {
            &triples[..MAX_TRIPLES_PER_SPAN]
        } else {
            triples
        };

        let mut conn = self.db.conn()?;
        let tx = conn.transaction().map_err(map_sql)?;
        let mut inserted = 0usize;

        for triple in triples {
            if triple.confidence < min_confidence {
                continue;
            }
            let confidence = triple.confidence.clamp(0.0, 1.0);

            let from_id = match upsert_entity_with_conn(
                &tx,
                user_id,
                &triple.subject,
                &triple.subject_kind,
            ) {
                Ok(id) => id,
                Err(e) => {
                    tracing::warn!(error = %e, subject = %triple.subject, "failed to upsert entity");
                    continue;
                }
            };

            let to_id = match upsert_entity_with_conn(
                &tx,
                user_id,
                &triple.object,
                &triple.object_kind,
            ) {
                Ok(id) => id,
                Err(e) => {
                    tracing::warn!(error = %e, object = %triple.object, "failed to upsert entity");
                    continue;
                }
            };

            if from_id == to_id {
                continue;
            }

            let now = Utc::now().to_rfc3339();
            let exclusive = is_relation_exclusive(&tx, &triple.relation)?;

            if exclusive {
                // Close all active relations from the same entity with this
                // relation type pointing to a different target.
                tx.execute(
                    "UPDATE entity_relations SET valid_to = ?1
                     WHERE user_id = ?2 AND from_entity_id = ?3 AND relation = ?4
                       AND to_entity_id != ?5 AND valid_to IS NULL",
                    rusqlite::params![now, user_id, from_id, triple.relation, to_id],
                )
                .map_err(map_sql)?;
            }

            // Phase 2: find existing relation (any state — active or closed).
            let existing: Option<(String, Option<String>)> = tx
                .query_row(
                    "SELECT id, valid_to FROM entity_relations
                     WHERE user_id = ?1 AND from_entity_id = ?2
                       AND relation = ?3 AND to_entity_id = ?4",
                    rusqlite::params![user_id, from_id, triple.relation, to_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(map_sql)?;

            let rel_id = if let Some((existing_id, valid_to)) = existing {
                if valid_to.is_some() {
                    // Re-activate a previously closed relation.
                    tx.execute(
                        "UPDATE entity_relations
                         SET valid_to = NULL, valid_from = ?1, confidence = ?2
                         WHERE id = ?3",
                        rusqlite::params![now, confidence, existing_id],
                    )
                    .map_err(map_sql)?;
                }
                existing_id
            } else {
                let rel_id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO entity_relations
                        (id, user_id, from_entity_id, relation, to_entity_id,
                         confidence, source_fact_id, source_span_id, valid_from, valid_to)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)",
                    rusqlite::params![
                        rel_id,
                        user_id,
                        from_id,
                        triple.relation,
                        to_id,
                        confidence,
                        source_fact_id,
                        source_span_id,
                        now
                    ],
                )
                .map_err(map_sql)?;
                inserted += 1;
                rel_id
            };

            // Record which span/fact provided this evidence.
            if source_span_id.is_some() || source_fact_id.is_some() {
                let src_id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO relation_sources (id, relation_id, span_id, fact_id)
                     VALUES (?1, ?2, ?3, ?4)",
                    rusqlite::params![src_id, rel_id, source_span_id, source_fact_id],
                )
                .map_err(map_sql)?;
            }
        }

        tx.commit().map_err(map_sql)?;
        Ok(inserted)
    }

    /// Register a custom relation type. Use to extend the defaults from YAML.
    /// `kind` must be `"exclusive"` or `"cumulative"`.
    pub fn set_relation_type(&self, relation: &str, kind: &str) -> Result<(), MemoryError> {
        let conn = self.db.conn()?;
        conn.execute(
            "INSERT OR REPLACE INTO relation_types (relation, kind) VALUES (?1, ?2)",
            rusqlite::params![relation, kind],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    /// Invalidate an active relation (mark valid_to = now).
    pub fn invalidate_relation(&self, relation_id: &str) -> Result<(), MemoryError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.db.conn()?;
        conn.execute(
            "UPDATE entity_relations SET valid_to = ?1 WHERE id = ?2",
            rusqlite::params![now, relation_id],
        )
        .map_err(map_sql)?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Read / Traversal
    // -----------------------------------------------------------------------

    /// Find all entities and relations reachable from `entity_name` within
    /// `max_depth` hops. Uses a recursive CTE for graph traversal.
    /// Returns only active relations (valid_to IS NULL), capped at 100 edges.
    pub fn find_related(
        &self,
        user_id: &str,
        entity_name: &str,
        max_depth: u8,
    ) -> Result<Vec<RelationEdge>, MemoryError> {
        let normalized = normalize_name(entity_name);
        let conn = self.db.conn()?;

        let like_pattern = format!("%\"{}\"", escape_like(&normalized));
        let start_id: Option<String> = conn
            .query_row(
                "SELECT id FROM entities
                 WHERE user_id = ?1 AND (name = ?2
                   OR aliases LIKE ?3 ESCAPE '\\')",
                rusqlite::params![user_id, normalized, like_pattern],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_sql)?;

        let start_id = match start_id {
            Some(id) => id,
            None => return Ok(Vec::new()),
        };

        let depth = max_depth.min(10) as i64;

        let mut stmt = conn
            .prepare(
                "WITH RECURSIVE reachable(entity_id, depth) AS (
                     SELECT ?1, 0
                     UNION
                     SELECT er.to_entity_id, r.depth + 1
                     FROM entity_relations er
                     JOIN reachable r ON er.from_entity_id = r.entity_id
                     WHERE r.depth < ?2
                       AND er.valid_to IS NULL
                       AND er.user_id = ?3
                 )
                 SELECT ef.name, er.relation, et.name, er.confidence
                 FROM entity_relations er
                 JOIN entities ef ON ef.id = er.from_entity_id
                 JOIN entities et ON et.id = er.to_entity_id
                 JOIN reachable r  ON r.entity_id = er.from_entity_id
                 WHERE er.valid_to IS NULL
                   AND er.user_id = ?3
                 ORDER BY er.confidence DESC
                 LIMIT 100",
            )
            .map_err(map_sql)?;

        let rows = stmt
            .query_map(rusqlite::params![start_id, depth, user_id], |row| {
                Ok(RelationEdge {
                    from_name: row.get(0)?,
                    relation: row.get(1)?,
                    to_name: row.get(2)?,
                    confidence: row.get(3)?,
                })
            })
            .map_err(map_sql)?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Look up a single entity by name or alias.
    pub fn find_entity(&self, user_id: &str, name: &str) -> Result<Option<Entity>, MemoryError> {
        let normalized = normalize_name(name);
        let like_pattern = format!("%\"{}\"", escape_like(&normalized));
        let conn = self.db.conn()?;
        let result = conn
            .query_row(
                "SELECT id, user_id, name, kind, aliases, created_at, updated_at
                 FROM entities
                 WHERE user_id = ?1 AND (name = ?2
                   OR aliases LIKE ?3 ESCAPE '\\')",
                rusqlite::params![user_id, normalized, like_pattern],
                row_to_entity,
            )
            .optional()
            .map_err(map_sql)?;
        Ok(result)
    }

    /// List all active relations for a user (used by admin/stats).
    pub fn list_relations(&self, user_id: &str) -> Result<Vec<EntityRelation>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, from_entity_id, relation, to_entity_id,
                        confidence, source_fact_id, source_span_id, valid_from, valid_to
                 FROM entity_relations
                 WHERE user_id = ?1 AND valid_to IS NULL
                 ORDER BY valid_from DESC",
            )
            .map_err(map_sql)?;
        let rows = stmt
            .query_map([user_id], row_to_relation)
            .map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// List all entities for a user.
    pub fn list_entities(&self, user_id: &str) -> Result<Vec<Entity>, MemoryError> {
        let conn = self.db.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, name, kind, aliases, created_at, updated_at
                 FROM entities WHERE user_id = ?1 ORDER BY name",
            )
            .map_err(map_sql)?;
        let rows = stmt.query_map([user_id], row_to_entity).map_err(map_sql)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_sql)?);
        }
        Ok(out)
    }

    /// Delete all entities and relations for a user (right to be forgotten).
    pub fn delete_subject(&self, user_id: &str) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        conn.execute("DELETE FROM relation_sources WHERE relation_id IN (SELECT id FROM entity_relations WHERE user_id = ?1)", [user_id])
            .map_err(map_sql)?;
        let n_rel = conn
            .execute("DELETE FROM entity_relations WHERE user_id = ?1", [user_id])
            .map_err(map_sql)?;
        let n_ent = conn
            .execute("DELETE FROM entities WHERE user_id = ?1", [user_id])
            .map_err(map_sql)?;
        Ok(n_rel + n_ent)
    }

    /// Count entities and active relations.
    pub fn count(&self, user_id: &str) -> Result<(usize, usize), MemoryError> {
        let conn = self.db.conn()?;
        let entities: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entities WHERE user_id = ?1",
                [user_id],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        let relations: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entity_relations WHERE user_id = ?1 AND valid_to IS NULL",
                [user_id],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok((entities as usize, relations as usize))
    }

    /// Expire relations older than `ttl_days` that have not been confirmed.
    pub fn expire_old_relations(&self, user_id: &str, ttl_days: u64) -> Result<usize, MemoryError> {
        let cutoff = Utc::now() - chrono::Duration::days(ttl_days as i64);
        let cutoff_str = cutoff.to_rfc3339();
        let conn = self.db.conn()?;
        let n = conn
            .execute(
                "UPDATE entity_relations SET valid_to = ?1
                 WHERE user_id = ?2 AND valid_to IS NULL AND valid_from < ?3",
                rusqlite::params![Utc::now().to_rfc3339(), user_id, cutoff_str],
            )
            .map_err(map_sql)?;
        Ok(n)
    }

    /// Count how many distinct sources support a relation (multi-source query).
    pub fn count_sources(&self, relation_id: &str) -> Result<usize, MemoryError> {
        let conn = self.db.conn()?;
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM relation_sources WHERE relation_id = ?1",
                [relation_id],
                |r| r.get(0),
            )
            .map_err(map_sql)?;
        Ok(n as usize)
    }
}

// ---------------------------------------------------------------------------
// Migration helpers
// ---------------------------------------------------------------------------

/// Add columns introduced after the initial schema without breaking existing DBs.
fn run_migrations(conn: &rusqlite::Connection) -> Result<(), MemoryError> {
    let has_span_id: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('entity_relations') WHERE name = 'source_span_id'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n > 0)
        .unwrap_or(false);

    if !has_span_id {
        conn.execute_batch("ALTER TABLE entity_relations ADD COLUMN source_span_id TEXT;")
            .map_err(map_sql)?;
    }

    Ok(())
}

/// Seed the relation_types table with built-in defaults (INSERT OR IGNORE).
fn populate_default_relation_types(conn: &rusqlite::Connection) -> Result<(), MemoryError> {
    for (relation, kind) in DEFAULT_RELATION_TYPES {
        conn.execute(
            "INSERT OR IGNORE INTO relation_types (relation, kind) VALUES (?1, ?2)",
            rusqlite::params![relation, kind],
        )
        .map_err(map_sql)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Private helpers (connection-level, used within transactions)
// ---------------------------------------------------------------------------

/// Returns true if this relation type is exclusive (default when unknown).
fn is_relation_exclusive(conn: &rusqlite::Connection, relation: &str) -> Result<bool, MemoryError> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM relation_types WHERE relation = ?1",
            [relation],
            |r| r.get(0),
        )
        .optional()
        .map_err(map_sql)?;

    // Default to exclusive for unknown types — safer, prevents contradictions.
    Ok(kind.as_deref() != Some("cumulative"))
}

/// Upsert an entity by normalized name within the given connection/transaction.
/// Returns the entity id. Adds an alias if the name variant differs from the stored one.
fn upsert_entity_with_conn(
    conn: &rusqlite::Connection,
    user_id: &str,
    name: &str,
    kind: &EntityKind,
) -> Result<String, MemoryError> {
    let normalized = normalize_name(name);
    let like_pattern = format!("%\"{}\"", escape_like(&normalized));

    let existing_id: Option<String> = conn
        .query_row(
            "SELECT id FROM entities
             WHERE user_id = ?1 AND (name = ?2
               OR aliases LIKE ?3 ESCAPE '\\')",
            rusqlite::params![user_id, normalized, like_pattern],
            |row| row.get(0),
        )
        .optional()
        .map_err(map_sql)?;

    if let Some(id) = existing_id {
        let stored_name: String = conn
            .query_row("SELECT name FROM entities WHERE id = ?1", [&id], |r| {
                r.get(0)
            })
            .map_err(map_sql)?;

        if normalize_name(&stored_name) != normalized {
            add_alias_with_conn(conn, &id, &normalized)?;
        }
        return Ok(id);
    }

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO entities (id, user_id, name, kind, aliases, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, '[]', ?5, ?5)",
        rusqlite::params![id, user_id, normalized, kind.as_str(), now],
    )
    .map_err(map_sql)?;
    Ok(id)
}

fn add_alias_with_conn(
    conn: &rusqlite::Connection,
    entity_id: &str,
    alias: &str,
) -> Result<(), MemoryError> {
    let aliases_json: String = conn
        .query_row(
            "SELECT aliases FROM entities WHERE id = ?1",
            [entity_id],
            |r| r.get(0),
        )
        .map_err(map_sql)?;

    let mut aliases: Vec<String> = serde_json::from_str(&aliases_json).unwrap_or_default();

    if !aliases.contains(&alias.to_string()) {
        aliases.push(alias.to_string());
        let new_json = serde_json::to_string(&aliases).unwrap_or_else(|_| "[]".into());
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE entities SET aliases = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![new_json, now, entity_id],
        )
        .map_err(map_sql)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Row mappers
// ---------------------------------------------------------------------------

fn row_to_entity(row: &rusqlite::Row<'_>) -> rusqlite::Result<Entity> {
    let aliases_json: String = row.get(4)?;
    let aliases: Vec<String> = serde_json::from_str(&aliases_json).unwrap_or_default();
    let kind_str: String = row.get(3)?;
    Ok(Entity {
        id: row.get(0)?,
        user_id: row.get(1)?,
        name: row.get(2)?,
        kind: EntityKind::from_str(&kind_str),
        aliases,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn row_to_relation(row: &rusqlite::Row<'_>) -> rusqlite::Result<EntityRelation> {
    Ok(EntityRelation {
        id: row.get(0)?,
        user_id: row.get(1)?,
        from_entity_id: row.get(2)?,
        relation: row.get(3)?,
        to_entity_id: row.get(4)?,
        confidence: row.get(5)?,
        source_fact_id: row.get(6)?,
        source_span_id: row.get(7)?,
        valid_from: row.get(8)?,
        valid_to: row.get(9)?,
    })
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Normalize an entity name: lowercase + collapse whitespace.
fn normalize_name(s: &str) -> String {
    s.trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Escape LIKE wildcard characters (`%`, `_`, `\`) with a backslash.
/// Use with `ESCAPE '\'` in SQL queries.
fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

// ---------------------------------------------------------------------------
// Display helper for recall
// ---------------------------------------------------------------------------

/// Format a list of relation edges as a human-readable string for LLM context.
pub fn format_graph_for_recall(edges: &[RelationEdge]) -> String {
    if edges.is_empty() {
        return String::new();
    }
    edges
        .iter()
        .map(|e| {
            format!(
                "{} --{}--> {} (confidence: {:.2})",
                e.from_name, e.relation, e.to_name, e.confidence
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup() -> (TempDir, EntityStore) {
        let dir = TempDir::new().unwrap();
        let store = EntityStore::new(&dir.path().join("entities.db")).unwrap();
        (dir, store)
    }

    fn triple(
        subject: &str,
        sk: EntityKind,
        relation: &str,
        object: &str,
        ok: EntityKind,
        confidence: f64,
    ) -> EntityTriple {
        EntityTriple {
            subject: subject.into(),
            subject_kind: sk,
            relation: relation.into(),
            object: object.into(),
            object_kind: ok,
            confidence,
        }
    }

    #[test]
    fn insert_triple_creates_entities_and_relation() {
        let (_dir, store) = setup();
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.95,
        )];
        let inserted = store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();
        assert_eq!(inserted, 1);

        let (entities, relations) = store.count("user-1").unwrap();
        assert_eq!(entities, 2);
        assert_eq!(relations, 1);
    }

    #[test]
    fn duplicate_triple_not_inserted_twice() {
        let (_dir, store) = setup();
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.95,
        )];
        store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();
        // Second insert should not create a new row (multi-source re-use).
        let inserted = store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();
        assert_eq!(inserted, 0);

        let (_, relations) = store.count("user-1").unwrap();
        assert_eq!(relations, 1);
    }

    #[test]
    fn entity_deduplication_by_name() {
        let (_dir, store) = setup();
        let t1 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.9,
        )];
        let t2 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "usa",
            "Rust",
            EntityKind::Technology,
            0.9,
        )];
        store
            .insert_triples("user-1", &t1, None, None, 0.7)
            .unwrap();
        store
            .insert_triples("user-1", &t2, None, None, 0.7)
            .unwrap();

        let (entities, relations) = store.count("user-1").unwrap();
        assert_eq!(entities, 3); // Jorge, Dinnovos, Rust
        assert_eq!(relations, 2);
    }

    #[test]
    fn low_confidence_triple_skipped() {
        let (_dir, store) = setup();
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "conoce",
            "Maria",
            EntityKind::Person,
            0.5,
        )];
        let inserted = store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();
        assert_eq!(inserted, 0);
        let (entities, _) = store.count("user-1").unwrap();
        assert_eq!(entities, 0);
    }

    #[test]
    fn confidence_clamped_to_valid_range() {
        let (_dir, store) = setup();
        // Confidence > 1.0 should be accepted (clamped) not rejected.
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            1.5,
        )];
        let inserted = store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();
        assert_eq!(inserted, 1);
    }

    #[test]
    fn max_triples_cap_enforced() {
        let (_dir, store) = setup();
        let triples: Vec<EntityTriple> = (0..=MAX_TRIPLES_PER_SPAN)
            .map(|i| {
                triple(
                    "Jorge",
                    EntityKind::Person,
                    "conoce",
                    &format!("Person{}", i),
                    EntityKind::Person,
                    0.9,
                )
            })
            .collect();
        let inserted = store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();
        assert!(inserted <= MAX_TRIPLES_PER_SPAN);
    }

    #[test]
    fn exclusive_relation_closes_previous() {
        let (_dir, store) = setup();

        // Jorge trabaja en Dinnovos (primera empresa)
        let t1 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &t1, None, None, 0.7)
            .unwrap();

        // Jorge ahora trabaja en Acme (exclusivo — cierra la anterior)
        let t2 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Acme",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &t2, None, None, 0.7)
            .unwrap();

        // Solo una relación trabaja_en activa
        let (_, active_relations) = store.count("user-1").unwrap();
        assert_eq!(active_relations, 1);

        let relations = store.list_relations("user-1").unwrap();
        assert_eq!(relations.len(), 1);
        // La activa apunta a Acme
        let acme = store.find_entity("user-1", "acme").unwrap().unwrap();
        assert_eq!(relations[0].to_entity_id, acme.id);
    }

    #[test]
    fn cumulative_relation_allows_multiple() {
        let (_dir, store) = setup();

        let t1 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "tiene_hijo",
            "Pedro",
            EntityKind::Person,
            0.9,
        )];
        let t2 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "tiene_hijo",
            "Ana",
            EntityKind::Person,
            0.9,
        )];
        store
            .insert_triples("user-1", &t1, None, None, 0.7)
            .unwrap();
        store
            .insert_triples("user-1", &t2, None, None, 0.7)
            .unwrap();

        // Ambas relaciones coexisten activas
        let (_, active_relations) = store.count("user-1").unwrap();
        assert_eq!(active_relations, 2);
    }

    #[test]
    fn multi_source_reactivates_closed_relation() {
        let (_dir, store) = setup();

        // Jorge trabaja en Dinnovos
        let t_dinnovos = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &t_dinnovos, None, Some("span-1"), 0.7)
            .unwrap();

        // Jorge cambia a Acme — cierra Dinnovos
        let t_acme = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Acme",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &t_acme, None, Some("span-2"), 0.7)
            .unwrap();

        // Solo Acme activa
        let (_, active) = store.count("user-1").unwrap();
        assert_eq!(active, 1);

        // Nueva evidencia: Jorge vuelve a Dinnovos — re-activa la relación cerrada
        store
            .insert_triples("user-1", &t_dinnovos, None, Some("span-3"), 0.7)
            .unwrap();

        // Ahora solo Dinnovos está activa (exclusivo cierra Acme)
        let (_, active) = store.count("user-1").unwrap();
        assert_eq!(active, 1);
        let relations = store.list_relations("user-1").unwrap();
        let dinnovos = store.find_entity("user-1", "dinnovos").unwrap().unwrap();
        assert_eq!(relations[0].to_entity_id, dinnovos.id);
    }

    #[test]
    fn source_records_created_when_span_provided() {
        let (_dir, store) = setup();
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &triples, None, Some("span-abc"), 0.7)
            .unwrap();

        let relations = store.list_relations("user-1").unwrap();
        assert_eq!(relations.len(), 1);
        let sources = store.count_sources(&relations[0].id).unwrap();
        assert_eq!(sources, 1);
    }

    #[test]
    fn unknown_relation_type_defaults_to_exclusive() {
        let (_dir, store) = setup();

        let t1 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "tiene_perro",
            "Rex",
            EntityKind::Concept,
            0.9,
        )];
        let t2 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "tiene_perro",
            "Luna",
            EntityKind::Concept,
            0.9,
        )];
        store
            .insert_triples("user-1", &t1, None, None, 0.7)
            .unwrap();
        store
            .insert_triples("user-1", &t2, None, None, 0.7)
            .unwrap();

        // Unknown type defaults to exclusive → only one active
        let (_, active) = store.count("user-1").unwrap();
        assert_eq!(active, 1);
    }

    #[test]
    fn set_relation_type_overrides_default() {
        let (_dir, store) = setup();
        // Register tiene_perro as cumulative
        store
            .set_relation_type("tiene_perro", "cumulative")
            .unwrap();

        let t1 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "tiene_perro",
            "Rex",
            EntityKind::Concept,
            0.9,
        )];
        let t2 = vec![triple(
            "Jorge",
            EntityKind::Person,
            "tiene_perro",
            "Luna",
            EntityKind::Concept,
            0.9,
        )];
        store
            .insert_triples("user-1", &t1, None, None, 0.7)
            .unwrap();
        store
            .insert_triples("user-1", &t2, None, None, 0.7)
            .unwrap();

        // Now cumulative — both active
        let (_, active) = store.count("user-1").unwrap();
        assert_eq!(active, 2);
    }

    #[test]
    fn find_related_traverses_graph() {
        let (_dir, store) = setup();
        let triples = vec![
            triple(
                "Jorge",
                EntityKind::Person,
                "trabaja_en",
                "Dinnovos",
                EntityKind::Organization,
                0.95,
            ),
            triple(
                "Dinnovos",
                EntityKind::Organization,
                "tiene_proyecto",
                "Elodyne",
                EntityKind::Project,
                0.90,
            ),
        ];
        store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();

        let edges = store.find_related("user-1", "Jorge", 3).unwrap();
        assert!(!edges.is_empty());

        let relations: Vec<&str> = edges.iter().map(|e| e.relation.as_str()).collect();
        assert!(relations.contains(&"trabaja_en"));
        assert!(relations.contains(&"tiene_proyecto"));
    }

    #[test]
    fn find_related_unknown_entity_returns_empty() {
        let (_dir, store) = setup();
        let edges = store.find_related("user-1", "nadie", 3).unwrap();
        assert!(edges.is_empty());
    }

    #[test]
    fn delete_subject_removes_all() {
        let (_dir, store) = setup();
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &triples, None, Some("span-1"), 0.7)
            .unwrap();
        store
            .insert_triples("user-2", &triples, None, Some("span-2"), 0.7)
            .unwrap();

        store.delete_subject("user-1").unwrap();

        let (e1, r1) = store.count("user-1").unwrap();
        assert_eq!(e1 + r1, 0);
        let (e2, r2) = store.count("user-2").unwrap();
        assert!(e2 + r2 > 0);
    }

    #[test]
    fn normalize_name_lowercases_and_trims() {
        assert_eq!(normalize_name("  Dinnovos SAS  "), "dinnovos sas");
        assert_eq!(normalize_name("JORGE"), "jorge");
    }

    #[test]
    fn escape_like_escapes_wildcards() {
        assert_eq!(escape_like("50%"), "50\\%");
        assert_eq!(escape_like("a_b"), "a\\_b");
        assert_eq!(escape_like("a\\b"), "a\\\\b");
    }

    #[test]
    fn format_graph_for_recall_non_empty() {
        let edges = vec![RelationEdge {
            from_name: "jorge".into(),
            relation: "trabaja_en".into(),
            to_name: "dinnovos".into(),
            confidence: 0.95,
        }];
        let s = format_graph_for_recall(&edges);
        assert!(s.contains("trabaja_en"));
        assert!(s.contains("jorge"));
        assert!(s.contains("dinnovos"));
        assert!(s.contains("confidence"));
    }

    #[test]
    fn expire_old_relations_marks_valid_to() {
        let (_dir, store) = setup();
        let triples = vec![triple(
            "Jorge",
            EntityKind::Person,
            "trabaja_en",
            "Dinnovos",
            EntityKind::Organization,
            0.9,
        )];
        store
            .insert_triples("user-1", &triples, None, None, 0.7)
            .unwrap();

        let expired = store.expire_old_relations("user-1", 0).unwrap();
        assert_eq!(expired, 1);

        let (_, active) = store.count("user-1").unwrap();
        assert_eq!(active, 0);
    }
}
