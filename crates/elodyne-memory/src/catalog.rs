// Catalog — the entity types and relation types of the project memory.
//
// Types are data, not code: adding "risk" or "client" is an insert, not a recompile. The
// built-in catalog is seeded at startup. To keep the catalog from filling with near-duplicates
// ("decision", "technical decision", "agreement"), every type needs a name and a description of
// what it is for, and agents may create only a limited number of their own.
//
// Design: docs/requirements-draft.md §4.

use serde::{Deserialize, Serialize};

use crate::surreal_db::SurrealDb;
use crate::error::MemoryError;

pub const MAX_NAME_LEN: usize = 40;
pub const MIN_DESCRIPTION_LEN: usize = 10;
pub const MAX_DESCRIPTION_LEN: usize = 300;
/// Types and relations an agent may create on top of the built-in ones.
pub const MAX_AGENT_TYPES: usize = 30;

/// Reference kind of a git commit. It is not an entity type, but a relation can point at one.
pub const KIND_COMMIT: &str = "commit";
/// Wildcard in a relation's allowed pairs ("any kind").
pub const ANY_KIND: &str = "*";

/// (name, parent, description) — parent is `None` for a top-level type.
const BUILTIN_ENTITY_TYPES: &[(&str, Option<&str>, &str)] = &[
    ("person", None, "Someone who takes part in the project: a teammate, a client, a stakeholder."),
    ("source", None, "Where information comes from: a meeting, an email, a conversation, a document."),
    ("component", None, "A part of the product or its code that can be anchored to files: a module, a screen, a class."),
    ("requirement", None, "Something the product must do, as someone asked for it."),
    ("decision", None, "Something that was agreed, with the reason it was agreed. Replaced by a newer decision, never edited away."),
    ("task", None, "Work to be done."),
    ("error", None, "Something that failed or behaves wrongly."),
    ("idea", None, "Something worth analysing that nobody decided yet."),
    ("question", None, "Something unresolved that someone has to answer."),
    ("lesson", None, "A short technical note an agent keeps to avoid repeating a mistake."),
    ("meeting", Some("source"), "A meeting of the team or with a client."),
    ("email", Some("source"), "An email or a message thread."),
    ("conversation", Some("source"), "A conversation with an agent or between people, including a work session summary."),
    ("document", Some("source"), "A written document: a plan, a spec, an acta."),
    ("module", Some("component"), "A functional part of the product, usually a folder or a group of files."),
    ("screen", Some("component"), "A screen or view the user sees."),
    ("class", Some("component"), "A class, anchored to the file that holds it."),
    ("helper", Some("component"), "A helper or function, anchored to the file that holds it."),
    ("submodule", Some("component"), "A part of the project that lives in another repository."),
    ("service", Some("component"), "A service, job or background process."),
    ("endpoint", Some("component"), "An API endpoint."),
    ("table", Some("component"), "A database table or collection."),
    ("convention", Some("lesson"), "How things are done in this project."),
    ("error_fix", Some("lesson"), "A mistake and the way it was solved."),
    ("pattern", Some("lesson"), "A pattern that works well here."),
    ("gotcha", Some("lesson"), "A trap that is easy to fall into."),
];

/// (name, inverse, description, allowed "from>to" pairs).
const BUILTIN_RELATION_TYPES: &[(&str, &str, &str, &[&str])] = &[
    ("came_from", "origin_of", "The thing came out of this source (a meeting, a document).",
        &["decision>source", "requirement>source", "task>source", "error>source", "idea>source", "question>source", "lesson>source"]),
    ("used_in", "used", "The document was used in this conversation with an agent.", &["source>source"]),
    ("took_part_in", "had_participant", "The person took part in this source.", &["person>source"]),
    ("requested_by", "requested", "The requirement was asked for by this person.", &["requirement>person"]),
    ("decided_by", "decided", "The decision was taken by this person.", &["decision>person"]),
    ("assigned_to", "assigned", "The task is assigned to this person.", &["task>person"]),
    ("reported_by", "reported", "The error was reported by this person.", &["error>person"]),
    ("affects", "affected_by", "The thing changes or concerns this component.",
        &["decision>component", "requirement>component", "error>component", "task>component", "idea>component", "lesson>component"]),
    ("part_of", "has_part", "Belongs to a larger component or requirement.", &["component>component", "task>requirement"]),
    ("depends_on", "depended_on_by", "Cannot be done or understood without the other.",
        &["task>task", "requirement>requirement", "component>component"]),
    ("replaces", "replaced_by", "Supersedes an older decision or requirement.", &["decision>decision", "requirement>requirement"]),
    ("answers", "answered_by", "The decision settles this open question.", &["decision>question"]),
    ("born_from", "gave_birth_to", "The requirement grew out of this idea.", &["requirement>idea"]),
    ("related_to", "related_to", "A loose connection; the one used to attach a commit to anything.", &["*>*"]),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntityType {
    pub name: String,
    #[serde(default)]
    pub parent: Option<String>,
    pub description: String,
    pub builtin: bool,
    pub created_by: String,
}

impl EntityType {
    fn key(&self) -> String {
        type_key(&self.name, self.parent.as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelationType {
    pub name: String,
    pub inverse: String,
    pub description: String,
    /// Allowed "from>to" kind pairs; `*` matches any kind.
    pub pairs: Vec<String>,
    pub builtin: bool,
    pub created_by: String,
}

impl RelationType {
    /// Whether this relation may connect a `from` kind to a `to` kind.
    pub fn allows(&self, from: &str, to: &str) -> bool {
        self.pairs.iter().any(|p| {
            let Some((a, b)) = p.split_once('>') else { return false };
            (a == ANY_KIND || a == from) && (b == ANY_KIND || b == to)
        })
    }
}

fn type_key(name: &str, parent: Option<&str>) -> String {
    parent.map_or_else(|| name.to_string(), |p| format!("{p}/{name}"))
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

/// `[a-z][a-z0-9_]{1,39}`.
fn validate_name(what: &str, name: &str) -> Result<(), MemoryError> {
    let ok = (2..=MAX_NAME_LEN).contains(&name.len())
        && name.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
    if ok {
        Ok(())
    } else {
        Err(invalid(format!(
            "{what} name '{name}' is not valid: use 2-{MAX_NAME_LEN} lowercase letters, digits or underscores, starting with a letter"
        )))
    }
}

fn validate_description(what: &str, description: &str) -> Result<String, MemoryError> {
    let d = description.trim();
    let len = d.chars().count();
    if (MIN_DESCRIPTION_LEN..=MAX_DESCRIPTION_LEN).contains(&len) {
        Ok(d.to_string())
    } else {
        Err(invalid(format!(
            "a {what} needs a description of {MIN_DESCRIPTION_LEN}-{MAX_DESCRIPTION_LEN} characters saying what it is for"
        )))
    }
}

#[derive(Deserialize)]
struct Count {
    n: usize,
}

pub struct CatalogStore {
    db: SurrealDb,
}

impl CatalogStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    /// Writes the built-in catalog. Idempotent: running it again changes nothing.
    pub async fn seed(&self) -> Result<(), MemoryError> {
        let entity_rows: Vec<serde_json::Value> = BUILTIN_ENTITY_TYPES.iter()
            .map(|(name, parent, description)| serde_json::json!({
                "key": type_key(name, *parent), "name": name, "parent": parent, "description": description,
            }))
            .collect();
        let relation_rows: Vec<serde_json::Value> = BUILTIN_RELATION_TYPES.iter()
            .map(|(name, inverse, description, pairs)| serde_json::json!({
                "name": name, "inverse": inverse, "description": description, "pairs": pairs,
            }))
            .collect();
        self.db
            .query(
                "FOR $r IN $entity_rows {
                    UPSERT type::thing('entity_type', $r.key) SET
                        key = $r.key, name = $r.name, parent = $r.parent, description = $r.description,
                        builtin = true, created_by = 'system', created_at = created_at ?? time::now();
                 };
                 FOR $r IN $relation_rows {
                    UPSERT type::thing('relation_type', $r.name) SET
                        name = $r.name, inverse = $r.inverse, description = $r.description,
                        pairs = $r.pairs, builtin = true, created_by = 'system',
                        created_at = created_at ?? time::now();
                 };",
            )
            .bind(("entity_rows", entity_rows))
            .bind(("relation_rows", relation_rows))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("seed catalog failed", e))?;
        Ok(())
    }

    /// Every entity type and subtype, parents first.
    pub async fn entity_types(&self) -> Result<Vec<EntityType>, MemoryError> {
        let mut res = self.db
            .query("SELECT name, parent, description, builtin, created_by FROM entity_type")
            .await
            .map_err(|e| storage("list entity types failed", e))?;
        let mut types: Vec<EntityType> = res.take(0).map_err(|e| storage("list entity types deserialize", e))?;
        types.sort_by_cached_key(|t| (t.parent.is_some(), t.key()));
        Ok(types)
    }

    pub async fn relation_types(&self) -> Result<Vec<RelationType>, MemoryError> {
        let mut res = self.db
            .query("SELECT name, inverse, description, pairs, builtin, created_by FROM relation_type ORDER BY name")
            .await
            .map_err(|e| storage("list relation types failed", e))?;
        res.take(0).map_err(|e| storage("list relation types deserialize", e))
    }

    pub async fn relation_type(&self, name: &str) -> Result<Option<RelationType>, MemoryError> {
        let mut res = self.db
            .query("SELECT name, inverse, description, pairs, builtin, created_by FROM relation_type WHERE name = $name")
            .bind(("name", name.to_string()))
            .await
            .map_err(|e| storage("relation type lookup failed", e))?;
        let rows: Vec<RelationType> = res.take(0).map_err(|e| storage("relation type deserialize", e))?;
        Ok(rows.into_iter().next())
    }

    /// Fails unless `kind` is a known type and `subtype`, when given, is one of its subtypes.
    pub async fn check_entity_kind(&self, kind: &str, subtype: Option<&str>) -> Result<(), MemoryError> {
        let types = self.entity_types().await?;
        if !types.iter().any(|t| t.parent.is_none() && t.name == kind) {
            let valid: Vec<&str> = types.iter().filter(|t| t.parent.is_none()).map(|t| t.name.as_str()).collect();
            return Err(invalid(format!("unknown entity type '{kind}'; valid: {}", valid.join(", "))));
        }
        if let Some(sub) = subtype {
            if !types.iter().any(|t| t.parent.as_deref() == Some(kind) && t.name == sub) {
                let valid: Vec<&str> = types.iter().filter(|t| t.parent.as_deref() == Some(kind)).map(|t| t.name.as_str()).collect();
                let hint = if valid.is_empty() {
                    format!("'{kind}' has no subtypes")
                } else {
                    format!("valid: {}", valid.join(", "))
                };
                return Err(invalid(format!("unknown subtype '{sub}' of '{kind}'; {hint}")));
            }
        }
        Ok(())
    }

    /// Adds a type (or a subtype when `parent` is given). Needs a name and a description.
    pub async fn add_entity_type(
        &self,
        name: &str,
        parent: Option<&str>,
        description: &str,
        created_by: &str,
    ) -> Result<EntityType, MemoryError> {
        validate_name("type", name)?;
        let description = validate_description("type", description)?;
        if name == KIND_COMMIT || name == ANY_KIND {
            return Err(invalid(format!("'{name}' is reserved")));
        }
        let types = self.entity_types().await?;
        if let Some(p) = parent {
            if !types.iter().any(|t| t.parent.is_none() && t.name == p) {
                return Err(invalid(format!("the parent '{p}' is not a top-level entity type")));
            }
        }
        let key = type_key(name, parent);
        if types.iter().any(|t| t.key() == key) || (parent.is_none() && types.iter().any(|t| t.name == name)) {
            return Err(invalid(format!("the type '{key}' already exists")));
        }
        self.ensure_room_for(created_by).await?;
        let created = EntityType {
            name: name.to_string(),
            parent: parent.map(str::to_string),
            description,
            builtin: false,
            created_by: created_by.to_string(),
        };
        self.db
            .query(
                "CREATE type::thing('entity_type', $key) SET key = $key, name = $name, parent = $parent,
                    description = $description, builtin = false, created_by = $by, created_at = time::now()",
            )
            .bind(("key", key))
            .bind(("name", created.name.clone()))
            .bind(("parent", serde_json::json!(created.parent)))
            .bind(("description", created.description.clone()))
            .bind(("by", created.created_by.clone()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("add entity type failed", e))?;
        Ok(created)
    }

    /// Adds a relation type. `pairs` are "from>to" kinds; `*` matches any kind and `commit`
    /// is a valid kind for a git commit.
    pub async fn add_relation_type(
        &self,
        name: &str,
        inverse: &str,
        description: &str,
        pairs: &[String],
        created_by: &str,
    ) -> Result<RelationType, MemoryError> {
        validate_name("relation", name)?;
        validate_name("inverse relation", inverse)?;
        let description = validate_description("relation", description)?;
        if pairs.is_empty() {
            return Err(invalid("a relation needs at least one allowed pair, e.g. \"decision>component\""));
        }
        let types = self.entity_types().await?;
        let known = |kind: &str| kind == ANY_KIND || kind == KIND_COMMIT || types.iter().any(|t| t.parent.is_none() && t.name == kind);
        for p in pairs {
            let ok = p.split_once('>').is_some_and(|(a, b)| known(a) && known(b));
            if !ok {
                return Err(invalid(format!("invalid pair '{p}'; use \"from>to\" with known entity types, 'commit' or '*'")));
            }
        }
        if self.relation_type(name).await?.is_some() {
            return Err(invalid(format!("the relation '{name}' already exists")));
        }
        self.ensure_room_for(created_by).await?;
        let created = RelationType {
            name: name.to_string(),
            inverse: inverse.to_string(),
            description,
            pairs: pairs.to_vec(),
            builtin: false,
            created_by: created_by.to_string(),
        };
        self.db
            .query(
                "CREATE type::thing('relation_type', $name) SET name = $name, inverse = $inverse,
                    description = $description, pairs = $pairs, builtin = false, created_by = $by,
                    created_at = time::now()",
            )
            .bind(("name", created.name.clone()))
            .bind(("inverse", created.inverse.clone()))
            .bind(("description", created.description.clone()))
            .bind(("pairs", created.pairs.clone()))
            .bind(("by", created.created_by.clone()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("add relation type failed", e))?;
        Ok(created)
    }

    /// Agents may create a limited number of types; a person is not limited.
    async fn ensure_room_for(&self, created_by: &str) -> Result<(), MemoryError> {
        if created_by != "agent" {
            return Ok(());
        }
        let mut res = self.db
            .query(
                "SELECT count() AS n FROM entity_type WHERE created_by = 'agent' GROUP ALL;
                 SELECT count() AS n FROM relation_type WHERE created_by = 'agent' GROUP ALL;",
            )
            .await
            .map_err(|e| storage("count agent types failed", e))?;
        let types: Vec<Count> = res.take(0).map_err(|e| storage("count agent types deserialize", e))?;
        let relations: Vec<Count> = res.take(1).map_err(|e| storage("count agent relations deserialize", e))?;
        let used = types.first().map_or(0, |c| c.n) + relations.first().map_or(0, |c| c.n);
        if used >= MAX_AGENT_TYPES {
            return Err(invalid(format!(
                "agents have already created {MAX_AGENT_TYPES} types; reuse an existing one (catalog_list) or ask the user to add it"
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    async fn store() -> (TempDir, CatalogStore) {
        let dir = TempDir::new().unwrap();
        let s = CatalogStore::new(open_surreal_connection(dir.path()).await.unwrap());
        s.seed().await.unwrap();
        (dir, s)
    }

    #[tokio::test]
    async fn seeding_is_idempotent_and_knows_the_documented_types() {
        let (_d, s) = store().await;
        s.seed().await.unwrap();
        let types = s.entity_types().await.unwrap();
        let top: Vec<&str> = types.iter().filter(|t| t.parent.is_none()).map(|t| t.name.as_str()).collect();
        for expected in ["person", "source", "component", "requirement", "decision", "task", "error", "idea", "question", "lesson"] {
            assert!(top.contains(&expected), "missing {expected}");
        }
        assert_eq!(types.len(), BUILTIN_ENTITY_TYPES.len(), "seeding twice must not duplicate");
        assert_eq!(s.relation_types().await.unwrap().len(), BUILTIN_RELATION_TYPES.len());
        assert!(types.iter().all(|t| t.builtin));
    }

    #[tokio::test]
    async fn a_kind_and_its_subtype_are_checked() {
        let (_d, s) = store().await;
        s.check_entity_kind("source", Some("meeting")).await.unwrap();
        s.check_entity_kind("decision", None).await.unwrap();
        let unknown = s.check_entity_kind("note", None).await.unwrap_err().to_string();
        assert!(unknown.contains("valid:") && unknown.contains("decision"), "{unknown}");
        let wrong_sub = s.check_entity_kind("source", Some("module")).await.unwrap_err().to_string();
        assert!(wrong_sub.contains("meeting"), "{wrong_sub}");
        let no_subs = s.check_entity_kind("decision", Some("big")).await.unwrap_err().to_string();
        assert!(no_subs.contains("no subtypes"), "{no_subs}");
    }

    #[tokio::test]
    async fn a_new_type_needs_a_good_name_and_a_description() {
        let (_d, s) = store().await;
        let added = s.add_entity_type("risk", None, "Something that could go wrong later and needs watching.", "user").await.unwrap();
        assert!(!added.builtin);
        s.check_entity_kind("risk", None).await.unwrap();
        s.add_entity_type("legal", Some("source"), "A contract or any legal paperwork.", "user").await.unwrap();
        s.check_entity_kind("source", Some("legal")).await.unwrap();

        assert!(s.add_entity_type("Risk2", None, "Something that could go wrong later.", "user").await.is_err(), "uppercase");
        assert!(s.add_entity_type("x", None, "Something that could go wrong later.", "user").await.is_err(), "too short");
        assert!(s.add_entity_type("fear", None, "short", "user").await.is_err(), "description too short");
        assert!(s.add_entity_type("risk", None, "Something that could go wrong later.", "user").await.is_err(), "duplicate");
        assert!(s.add_entity_type("commit", None, "A git commit is not an entity type.", "user").await.is_err(), "reserved");
        assert!(s.add_entity_type("orphan", Some("nothing"), "Subtype of a type that is not there.", "user").await.is_err());
        assert!(s.add_entity_type("deep", Some("meeting"), "A subtype of a subtype is not allowed.", "user").await.is_err());
    }

    #[tokio::test]
    async fn an_agent_can_only_create_a_limited_number_of_types() {
        let (_d, s) = store().await;
        for i in 0..MAX_AGENT_TYPES {
            s.add_entity_type(&format!("kind_{i}"), None, "A type invented by an agent for a test.", "agent").await.unwrap();
        }
        let refused = s.add_entity_type("one_more", None, "A type invented by an agent for a test.", "agent").await.unwrap_err();
        assert!(refused.to_string().contains("catalog_list"), "{refused}");
        s.add_entity_type("by_a_person", None, "A type created by the user is not limited.", "user").await.unwrap();
    }

    #[tokio::test]
    async fn relations_declare_which_kinds_they_connect() {
        let (_d, s) = store().await;
        let affects = s.relation_type("affects").await.unwrap().unwrap();
        assert!(affects.allows("decision", "component"));
        assert!(!affects.allows("component", "decision"));
        assert!(!affects.allows("decision", "person"));
        let related = s.relation_type("related_to").await.unwrap().unwrap();
        assert!(related.allows(KIND_COMMIT, "task") && related.allows("task", KIND_COMMIT));

        let pairs = vec!["decision>component".to_string(), "decision>commit".to_string()];
        let added = s.add_relation_type("motivates", "motivated_by", "The decision was taken because of this.", &pairs, "agent").await.unwrap();
        assert!(added.allows("decision", KIND_COMMIT));
        assert!(s.add_relation_type("motivates", "x_y", "A relation that already exists here.", &pairs, "user").await.is_err());
        assert!(s.add_relation_type("bad_pair", "bp", "A relation with an unknown kind.", &["decision>nothing".to_string()], "user").await.is_err());
        assert!(s.add_relation_type("no_pairs", "np", "A relation without any allowed pair.", &[], "user").await.is_err());
        assert!(s.add_relation_type("no_desc", "nd", "", &pairs, "user").await.is_err());
    }
}
