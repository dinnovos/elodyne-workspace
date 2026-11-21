// ModuleStore — modules: named, free-form slices of a project.
//
// A module is a knowledge_node with node_type='module' (a layer, a folder, an algorithm, a
// shared helper, a cross-cutting feature, a phase, ...). Membership is many-to-many: any
// node lists the modules it belongs to in `module_ids`. Modules relate to each other with
// ordinary graph links (`part_of`, `uses`, `related`), never a fixed tree. Modules live only
// in Elodyne: they never create folders or touch the project's files.
//
// Design: docs/design/phase-1-project-foundations.md §4.1.

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::knowledge_store::{KnowledgeStore, NewKnowledgeNode, NodePatch, NodeType};
use crate::project_roots::{self, PRIMARY_ROOT_ID};
use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

pub const MAX_MODULE_TITLE_LEN: usize = 120;
pub const MAX_MODULE_DESCRIPTION_LEN: usize = 10_000;
pub const MAX_MODULE_PATHS: usize = 50;
pub const MAX_MODULES_PER_PROJECT: usize = 500;
pub const MAX_MODULES_PER_NODE: usize = 50;

/// Relations listed by `ModuleStore::overview` (module ↔ module only).
const MODULE_RELATIONS: &[&str] = &["part_of", "uses", "related"];

const NODE_TABLE: &str = "knowledge_node";

/// A path glob relative to one of the project's roots, used to auto-assign documents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModulePath {
    pub root: String,
    pub glob: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Module {
    /// `knowledge_node:<uuid>` — the value stored in other nodes' `module_ids`.
    pub id:          String,
    pub project_id:  String,
    pub title:       String,
    pub description: String,
    pub paths:       Vec<ModulePath>,
    pub created_at:  String,
    pub updated_at:  String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleRelation {
    pub id:            String,
    pub from_id:       String,
    pub to_id:         String,
    pub relation_type: String,
}

/// Every module of a project plus the relations between them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleOverview {
    pub modules:     Vec<Module>,
    pub relations:   Vec<ModuleRelation>,
    /// `maintains` links from a person (`from_id`) to one of these modules (`to_id`).
    pub maintainers: Vec<ModuleRelation>,
}

#[derive(Debug, Clone)]
pub struct NewModule {
    pub user_id:         String,
    pub project_id:      String,
    pub title:           String,
    pub description:     Option<String>,
    pub paths:           Vec<ModulePath>,
    pub created_by:      Option<String>,
    pub created_by_name: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ModulePatch {
    pub title:       Option<String>,
    pub description: Option<String>,
    pub paths:       Option<Vec<ModulePath>>,
}

#[derive(Debug, Deserialize)]
struct ModuleRow {
    id:         Thing,
    project_id: Option<String>,
    title:      String,
    content:    String,
    #[serde(default)]
    properties: serde_json::Value,
    created_at: SurrealDatetime,
    updated_at: SurrealDatetime,
}

impl ModuleRow {
    fn into_module(self) -> Module {
        let paths = self.properties.get("paths")
            .and_then(|v| serde_json::from_value::<Vec<ModulePath>>(v.clone()).ok())
            .unwrap_or_default();
        Module {
            id:          node_id_string(&self.id),
            project_id:  self.project_id.unwrap_or_default(),
            title:       self.title,
            description: self.content,
            paths,
            created_at:  self.created_at.0.to_rfc3339(),
            updated_at:  self.updated_at.0.to_rfc3339(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct RelationRow {
    id:            Thing,
    #[serde(rename = "in")]
    from:          Thing,
    #[serde(rename = "out")]
    to:            Thing,
    relation_type: String,
}

fn node_id_string(thing: &Thing) -> String {
    format!("{}:{}", thing.tb, thing.id.to_string().trim_matches('`'))
}

/// Parses `knowledge_node:<uuid>` or a bare `<uuid>` into the bare UUID string.
fn parse_node_uuid(raw: &str) -> Option<String> {
    let bare = raw.trim().strip_prefix("knowledge_node:").unwrap_or(raw.trim());
    let bare = bare.trim_matches('`');
    Uuid::parse_str(bare).ok().map(|u| u.to_string())
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn validate_title(title: &str) -> Result<String, MemoryError> {
    let t = title.trim();
    if t.is_empty() || t.len() > MAX_MODULE_TITLE_LEN {
        return Err(invalid(format!("module name must be 1-{MAX_MODULE_TITLE_LEN} characters")));
    }
    Ok(t.to_string())
}

fn validate_description(description: &str) -> Result<(), MemoryError> {
    if description.len() > MAX_MODULE_DESCRIPTION_LEN {
        return Err(invalid(format!("module description exceeds {MAX_MODULE_DESCRIPTION_LEN} characters")));
    }
    Ok(())
}

fn validate_paths(paths: &[ModulePath], root_ids: &[String]) -> Result<(), MemoryError> {
    if paths.len() > MAX_MODULE_PATHS {
        return Err(invalid(format!("at most {MAX_MODULE_PATHS} paths per module")));
    }
    for p in paths {
        if !root_ids.iter().any(|r| r == &p.root) {
            return Err(invalid(format!(
                "module path refers to unknown folder '{}'; this project's folders: {}",
                p.root,
                if root_ids.is_empty() { "(none)".to_string() } else { root_ids.join(", ") }
            )));
        }
        project_roots::validate_relative_glob(&p.glob)
            .map_err(|e| invalid(format!("invalid module path '{}': {e}", p.glob)))?;
    }
    Ok(())
}

/// Maps file paths (relative to one root of the project) to the modules whose path globs
/// match them. Built once per import with `ModuleStore::matcher`.
pub struct ModuleMatcher {
    entries: Vec<(String, globset::GlobSet)>,
}

impl ModuleMatcher {
    /// Ids of every module with at least one glob matching one of `files`.
    pub fn modules_for(&self, files: &[String]) -> Vec<String> {
        self.entries
            .iter()
            .filter(|(_, set)| files.iter().any(|f| set.is_match(f)))
            .map(|(id, _)| id.clone())
            .collect()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

pub struct ModuleStore {
    db:        SurrealDb,
    knowledge: KnowledgeStore,
}

impl ModuleStore {
    pub fn new(db: SurrealDb, knowledge: KnowledgeStore) -> Self {
        Self { db, knowledge }
    }

    // ── Queries ───────────────────────────────────────────────────────────────

    pub async fn get(&self, user_id: &str, module_id: &str) -> Result<Option<Module>, MemoryError> {
        let Some(uuid) = parse_node_uuid(module_id) else { return Ok(None) };
        let mut res = self.db
            .query(
                "SELECT * OMIT embedding FROM type::thing($tb, $id)
                 WHERE user_id = $uid AND node_type = 'module'",
            )
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("module get failed: {e}")))?;
        let rows: Vec<ModuleRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("module get deserialize: {e}")))?;
        Ok(rows.into_iter().next().map(ModuleRow::into_module))
    }

    pub async fn list(&self, user_id: &str, project_id: &str) -> Result<Vec<Module>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * OMIT embedding FROM knowledge_node
                 WHERE user_id = $uid AND project_id = $pid AND node_type = 'module'
                 ORDER BY title ASC",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("module list failed: {e}")))?;
        let rows: Vec<ModuleRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("module list deserialize: {e}")))?;
        Ok(rows.into_iter().map(ModuleRow::into_module).collect())
    }

    /// Modules of a project and the `part_of` / `uses` / `related` links between them.
    pub async fn overview(&self, user_id: &str, project_id: &str) -> Result<ModuleOverview, MemoryError> {
        let modules = self.list(user_id, project_id).await?;
        let things: Vec<Thing> = modules.iter()
            .filter_map(|m| parse_node_uuid(&m.id))
            .map(|uuid| Thing::from((NODE_TABLE, uuid.as_str())))
            .collect();
        if things.is_empty() {
            return Ok(ModuleOverview { modules, relations: Vec::new(), maintainers: Vec::new() });
        }
        let mut res = self.db
            .query(
                "SELECT * FROM links
                 WHERE relation_type IN $rels AND in IN $ids AND out IN $ids;
                 SELECT * FROM links WHERE relation_type = 'maintains' AND out IN $ids;",
            )
            .bind(("rels", MODULE_RELATIONS.iter().map(|r| (*r).to_string()).collect::<Vec<_>>()))
            .bind(("ids", things))
            .await
            .map_err(|e| MemoryError::Storage(format!("module relations failed: {e}")))?;
        let to_relation = |r: RelationRow| ModuleRelation {
            id:            node_id_string(&r.id),
            from_id:       node_id_string(&r.from),
            to_id:         node_id_string(&r.to),
            relation_type: r.relation_type,
        };
        let rows: Vec<RelationRow> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("module relations deserialize: {e}")))?;
        let maintainer_rows: Vec<RelationRow> = res.take(1)
            .map_err(|e| MemoryError::Storage(format!("module maintainers deserialize: {e}")))?;
        Ok(ModuleOverview {
            modules,
            relations:   rows.into_iter().map(to_relation).collect(),
            maintainers: maintainer_rows.into_iter().map(to_relation).collect(),
        })
    }

    /// Root ids of a project, used to validate module paths. Projects written before
    /// migration 006 only have `properties.path`, which maps to the primary root id.
    async fn project_root_ids(&self, user_id: &str, project_id: &str) -> Result<Vec<String>, MemoryError> {
        #[derive(Deserialize)]
        struct Row {
            #[serde(default)]
            properties: serde_json::Value,
        }
        let mut res = self.db
            .query(
                "SELECT properties FROM knowledge_node
                 WHERE user_id = $uid AND project_id = $pid AND node_type = 'project' LIMIT 1",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| MemoryError::Storage(format!("module project lookup failed: {e}")))?;
        let rows: Vec<Row> = res.take(0)
            .map_err(|e| MemoryError::Storage(format!("module project lookup deserialize: {e}")))?;
        let Some(row) = rows.into_iter().next() else {
            return Err(invalid(format!("project '{project_id}' not found")));
        };
        let props = row.properties;
        if let Some(roots) = props.get("roots").and_then(|v| v.as_array()) {
            return Ok(roots.iter()
                .filter_map(|r| r.get("id").and_then(|id| id.as_str()).map(str::to_string))
                .collect());
        }
        Ok(if props.get("path").and_then(|v| v.as_str()).is_some() {
            vec![PRIMARY_ROOT_ID.to_string()]
        } else {
            Vec::new()
        })
    }

    /// Fails when another module of the project already has this name (case-insensitive),
    /// so modules can be referenced unambiguously by name.
    async fn ensure_unique_title(
        &self,
        user_id:    &str,
        project_id: &str,
        title:      &str,
        except_id:  Option<&str>,
    ) -> Result<(), MemoryError> {
        let lower = title.to_lowercase();
        let clash = self.list(user_id, project_id).await?.into_iter()
            .any(|m| m.title.to_lowercase() == lower && Some(m.id.as_str()) != except_id);
        if clash {
            return Err(invalid(format!("a module named '{title}' already exists in this project")));
        }
        Ok(())
    }

    // ── Mutations ─────────────────────────────────────────────────────────────

    pub async fn create(&self, input: NewModule) -> Result<Module, MemoryError> {
        let title = validate_title(&input.title)?;
        let description = input.description.unwrap_or_default();
        validate_description(&description)?;
        let root_ids = self.project_root_ids(&input.user_id, &input.project_id).await?;
        validate_paths(&input.paths, &root_ids)?;

        let existing = self.list(&input.user_id, &input.project_id).await?;
        if existing.len() >= MAX_MODULES_PER_PROJECT {
            return Err(invalid(format!("module quota reached ({MAX_MODULES_PER_PROJECT}/project)")));
        }
        self.ensure_unique_title(&input.user_id, &input.project_id, &title, None).await?;

        let node = self.knowledge.create_node(NewKnowledgeNode {
            title,
            content:         description,
            node_type:       NodeType::Module,
            tags:            Vec::new(),
            aliases:         Vec::new(),
            properties:      serde_json::json!({ "paths": input.paths }),
            embedding:       None,
            user_id:         input.user_id.clone(),
            project_id:      Some(input.project_id),
            parent_id:       None,
            module_ids:      Vec::new(),
            author_id:       None,
            created_by:      input.created_by,
            created_by_name: input.created_by_name,
            agent_context:   None,
        }).await?;

        self.get(&input.user_id, &node.id).await?
            .ok_or_else(|| invalid("module create returned no row"))
    }

    pub async fn update(
        &self,
        user_id:   &str,
        module_id: &str,
        patch:     ModulePatch,
    ) -> Result<Option<Module>, MemoryError> {
        let Some(current) = self.get(user_id, module_id).await? else { return Ok(None) };

        let title = match &patch.title {
            Some(t) => {
                let t = validate_title(t)?;
                self.ensure_unique_title(user_id, &current.project_id, &t, Some(&current.id)).await?;
                Some(t)
            }
            None => None,
        };
        if let Some(d) = &patch.description {
            validate_description(d)?;
        }
        let properties = match patch.paths {
            Some(paths) => {
                let root_ids = self.project_root_ids(user_id, &current.project_id).await?;
                validate_paths(&paths, &root_ids)?;
                Some(serde_json::json!({ "paths": paths }))
            }
            None => None,
        };

        self.knowledge.update_node(&current.id, NodePatch {
            title,
            content: patch.description,
            properties,
            ..Default::default()
        }).await?;
        self.get(user_id, &current.id).await
    }

    /// Deletes a module: removes it from every node's `module_ids` and removes its links.
    /// The member nodes themselves are untouched.
    pub async fn delete(&self, user_id: &str, module_id: &str) -> Result<bool, MemoryError> {
        let Some(module) = self.get(user_id, module_id).await? else { return Ok(false) };
        let Some(uuid) = parse_node_uuid(&module.id) else { return Ok(false) };

        self.db
            .query(
                "UPDATE knowledge_node SET module_ids = array::complement(module_ids, [$mid])
                 WHERE user_id = $uid AND module_ids CONTAINS $mid RETURN NONE;
                 DELETE FROM links WHERE in = type::thing($tb, $id) OR out = type::thing($tb, $id);
                 DELETE type::thing($tb, $id);",
            )
            .bind(("mid", module.id.clone()))
            .bind(("uid", user_id.to_string()))
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| MemoryError::Storage(format!("module delete failed: {e}")))?;
        Ok(true)
    }

    /// Matcher for files under the root `root_id` of a project. Globs that fail to compile
    /// are skipped (they were validated on save, so this only guards against old data).
    pub async fn matcher(&self, user_id: &str, project_id: &str, root_id: &str) -> Result<ModuleMatcher, MemoryError> {
        let modules = self.list(user_id, project_id).await?;
        let entries = modules
            .into_iter()
            .filter_map(|m| {
                let mut builder = globset::GlobSetBuilder::new();
                let mut any = false;
                for p in m.paths.iter().filter(|p| p.root == root_id) {
                    if let Ok(glob) = globset::Glob::new(&p.glob) {
                        builder.add(glob);
                        any = true;
                    }
                }
                let set = builder.build().ok()?;
                any.then_some((m.id, set))
            })
            .collect();
        Ok(ModuleMatcher { entries })
    }

    // ── Membership ────────────────────────────────────────────────────────────

    /// Resolves module references (ids or names, case-insensitive) to module ids of the
    /// given project, de-duplicated in input order. Fails on any unknown reference, so a
    /// typo never silently drops a membership.
    pub async fn resolve_module_refs(
        &self,
        user_id:    &str,
        project_id: Option<&str>,
        refs:       &[String],
    ) -> Result<Vec<String>, MemoryError> {
        if refs.is_empty() {
            return Ok(Vec::new());
        }
        let Some(project_id) = project_id else {
            return Err(invalid("modules can only be assigned to nodes that belong to a project"));
        };
        if refs.len() > MAX_MODULES_PER_NODE {
            return Err(invalid(format!("at most {MAX_MODULES_PER_NODE} modules per node")));
        }

        let modules = self.list(user_id, project_id).await?;
        let mut out: Vec<String> = Vec::new();
        for raw in refs {
            let wanted = raw.trim();
            let by_id = parse_node_uuid(wanted)
                .and_then(|uuid| modules.iter().find(|m| parse_node_uuid(&m.id).as_deref() == Some(uuid.as_str())));
            let found = by_id.or_else(|| {
                let lower = wanted.to_lowercase();
                modules.iter().find(|m| m.title.to_lowercase() == lower)
            });
            let Some(module) = found else {
                let names: Vec<&str> = modules.iter().map(|m| m.title.as_str()).collect();
                return Err(invalid(format!(
                    "unknown module '{wanted}' in this project; existing modules: {}",
                    if names.is_empty() { "(none)".to_string() } else { names.join(", ") }
                )));
            };
            if !out.contains(&module.id) {
                out.push(module.id.clone());
            }
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge_store::{NodeFilter, RelationType};
    use crate::project_store::{NewProject, ProjectStore};
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "test-user";

    struct Fixture {
        _dir:      TempDir,
        db:        SurrealDb,
        knowledge: KnowledgeStore,
        modules:   ModuleStore,
        project:   String,
    }

    async fn fixture() -> Fixture {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        let knowledge = KnowledgeStore::new(db.clone());
        let modules = ModuleStore::new(db.clone(), knowledge.clone());
        let db_handle = db.clone();
        let project = ProjectStore::new(db).create(NewProject {
            user_id: UID.into(), name: "Shop".into(), color: None,
            path: Some("D:/work/shop".into()), description: None, stack: None, conventions: None,
        }).await.unwrap();
        Fixture { _dir: dir, db: db_handle, knowledge, modules, project: project.id }
    }

    fn new_module(project: &str, title: &str, paths: Vec<ModulePath>) -> NewModule {
        NewModule {
            user_id: UID.into(), project_id: project.into(), title: title.into(),
            description: None, paths, created_by: None, created_by_name: None,
        }
    }

    fn note(project: &str, title: &str, module_ids: Vec<String>) -> NewKnowledgeNode {
        NewKnowledgeNode {
            title: title.into(), content: String::new(), node_type: NodeType::Decision,
            tags: vec![], aliases: vec![], properties: serde_json::json!({}), embedding: None,
            user_id: UID.into(), project_id: Some(project.into()), parent_id: None, module_ids,
            author_id: None, created_by: None, created_by_name: None, agent_context: None,
        }
    }

    #[tokio::test]
    async fn modules_validate_names_and_paths() {
        let f = fixture().await;
        let ok_path = ModulePath { root: "main".into(), glob: "src/payments/**".into() };
        let m = f.modules.create(new_module(&f.project, "Payments", vec![ok_path.clone()])).await.unwrap();
        assert_eq!(m.paths, vec![ok_path]);

        let dup = f.modules.create(new_module(&f.project, "payments", vec![])).await;
        assert!(dup.unwrap_err().to_string().contains("already exists"));

        let bad_root = ModulePath { root: "nope".into(), glob: "**".into() };
        assert!(f.modules.create(new_module(&f.project, "X", vec![bad_root])).await.is_err());

        let escaping = ModulePath { root: "main".into(), glob: "../other/**".into() };
        assert!(f.modules.create(new_module(&f.project, "Y", vec![escaping])).await.is_err());
    }

    #[tokio::test]
    async fn a_node_can_belong_to_several_modules_and_be_filtered_by_any() {
        let f = fixture().await;
        let frontend = f.modules.create(new_module(&f.project, "Frontend", vec![])).await.unwrap();
        let auth = f.modules.create(new_module(&f.project, "Authentication", vec![])).await.unwrap();

        let ids = f.modules
            .resolve_module_refs(UID, Some(&f.project), &["frontend".into(), auth.id.clone(), "FRONTEND".into()])
            .await.unwrap();
        assert_eq!(ids, vec![frontend.id.clone(), auth.id.clone()], "names + ids, de-duplicated");

        f.knowledge.create_node(note(&f.project, "Session storage", ids)).await.unwrap();
        f.knowledge.create_node(note(&f.project, "Unrelated", vec![])).await.unwrap();

        for module in [&frontend, &auth] {
            let hits = f.knowledge.list_nodes(NodeFilter {
                user_id: Some(UID.into()), module_id: Some(module.id.clone()), ..Default::default()
            }).await.unwrap();
            let titles: Vec<&str> = hits.iter().map(|n| n.title.as_str()).collect();
            assert_eq!(titles, vec!["Session storage"], "module {}", module.title);
        }
    }

    #[tokio::test]
    async fn unknown_module_refs_and_projectless_nodes_are_rejected() {
        let f = fixture().await;
        let err = f.modules.resolve_module_refs(UID, Some(&f.project), &["ghost".into()]).await;
        assert!(err.unwrap_err().to_string().contains("unknown module"));
        assert!(f.modules.resolve_module_refs(UID, None, &["x".into()]).await.is_err());
        assert!(f.modules.resolve_module_refs(UID, None, &[]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn part_of_allows_several_parents_but_no_cycles() {
        let f = fixture().await;
        let payments = f.modules.create(new_module(&f.project, "Payments", vec![])).await.unwrap();
        let promos = f.modules.create(new_module(&f.project, "Promotions", vec![])).await.unwrap();
        let discounts = f.modules.create(new_module(&f.project, "Discounts", vec![])).await.unwrap();

        f.knowledge.create_link(&discounts.id, &payments.id, RelationType::PartOf, None).await.unwrap();
        f.knowledge.create_link(&discounts.id, &promos.id, RelationType::PartOf, None).await.unwrap();

        let cycle = f.knowledge.create_link(&payments.id, &discounts.id, RelationType::PartOf, None).await;
        assert!(cycle.unwrap_err().to_string().contains("cycle"));
        let self_loop = f.knowledge.create_link(&payments.id, &payments.id, RelationType::PartOf, None).await;
        assert!(self_loop.is_err());
        // `uses` has no hierarchy semantics, so mutual use is fine.
        f.knowledge.create_link(&payments.id, &discounts.id, RelationType::Uses, None).await.unwrap();

        let ana = crate::person_store::PersonStore::new(f.db.clone())
            .resolve_author(UID, "Ana", "Me").await.unwrap();
        f.knowledge.create_link(&ana, &payments.id, RelationType::Maintains, None).await.unwrap();

        let overview = f.modules.overview(UID, &f.project).await.unwrap();
        assert_eq!(overview.modules.len(), 3);
        assert_eq!(overview.relations.len(), 3, "maintains is not a module-to-module relation");
        assert_eq!(overview.maintainers.len(), 1);
        assert_eq!(overview.maintainers[0].from_id, ana);
    }

    #[tokio::test]
    async fn deleting_a_module_keeps_members_and_drops_memberships_and_links() {
        let f = fixture().await;
        let helper = f.modules.create(new_module(&f.project, "Currency helper", vec![])).await.unwrap();
        let checkout = f.modules.create(new_module(&f.project, "Checkout", vec![])).await.unwrap();
        f.knowledge.create_link(&checkout.id, &helper.id, RelationType::Uses, None).await.unwrap();
        let decision = f.knowledge
            .create_node(note(&f.project, "Format with Intl", vec![helper.id.clone(), checkout.id.clone()]))
            .await.unwrap();

        assert!(f.modules.delete(UID, &helper.id).await.unwrap());

        let after = f.knowledge.get_node(&decision.id).await.unwrap().unwrap();
        assert_eq!(after.module_ids, vec![checkout.id.clone()]);
        let overview = f.modules.overview(UID, &f.project).await.unwrap();
        assert_eq!(overview.modules.len(), 1);
        assert!(overview.relations.is_empty());
        assert!(!f.modules.delete(UID, &helper.id).await.unwrap(), "already gone");
    }

    #[tokio::test]
    async fn matcher_maps_files_to_every_matching_module() {
        let f = fixture().await;
        let pay = f.modules.create(new_module(&f.project, "Payments",
            vec![ModulePath { root: "main".into(), glob: "src/payments/**".into() }])).await.unwrap();
        let auth = f.modules.create(new_module(&f.project, "Auth",
            vec![ModulePath { root: "main".into(), glob: "**/login*".into() }])).await.unwrap();
        f.modules.create(new_module(&f.project, "No paths", vec![])).await.unwrap();

        let m = f.modules.matcher(UID, &f.project, "main").await.unwrap();
        let mut hit = m.modules_for(&["src/payments/login.rs".into()]);
        hit.sort();
        let mut expected = vec![pay.id.clone(), auth.id.clone()];
        expected.sort();
        assert_eq!(hit, expected, "a file can belong to several modules");
        assert_eq!(m.modules_for(&["README.md".into()]), Vec::<String>::new());
        assert!(f.modules.matcher(UID, &f.project, "other-root").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn update_renames_and_changes_paths() {
        let f = fixture().await;
        let m = f.modules.create(new_module(&f.project, "Front", vec![])).await.unwrap();
        let updated = f.modules.update(UID, &m.id, ModulePatch {
            title: Some("Frontend".into()),
            paths: Some(vec![ModulePath { root: "main".into(), glob: "web/**".into() }]),
            ..Default::default()
        }).await.unwrap().unwrap();
        assert_eq!(updated.title, "Frontend");
        assert_eq!(updated.paths.len(), 1);
        assert!(f.modules.update(UID, "knowledge_node:00000000-0000-0000-0000-000000000000", ModulePatch::default())
            .await.unwrap().is_none());
    }
}
