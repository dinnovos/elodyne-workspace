// ComponentStore — the parts of a project's product or code: modules, screens, classes...
//
// A component is an entity of kind `component` (its subtype says what it is) anchored to the
// project's files by globs relative to one of the project's folders. Anchors are how a commit
// is tied to a component: a commit touches a component when one of its files matches one of
// the component's anchors. That is computed when commits are read, never stored, so changing
// an anchor re-assigns the whole history at once.
//
// Git only knows files, not classes: a class or a helper is anchored to the file that holds
// it, and `symbol` names it for people. Components are created when something mentions them,
// never imported wholesale from the code.
//
// Design: docs/requirements-draft.md §4.

use globset::{Glob, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::entity_store::{Confirmation, CreateOutcome, Entity, EntityPatch, EntityStore, NewEntity};
use crate::error::MemoryError;
use crate::project_roots;
use crate::surreal_db::SurrealDb;

pub const MAX_ANCHORS: usize = 50;
pub const MAX_SYMBOL_LEN: usize = 200;
pub const DEFAULT_SUBTYPE: &str = "module";
const KIND: &str = "component";

/// Where a component lives: a glob relative to one of the project's folders (`root` is the
/// folder id), and optionally the name of the class or function inside the matched file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    pub root:   String,
    pub glob:   String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Component {
    /// `entity:<uuid>`.
    pub id:         String,
    pub project_id: String,
    pub subtype:    String,
    pub title:      String,
    pub summary:    String,
    pub anchors:    Vec<Anchor>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct NewComponent {
    pub user_id:         String,
    pub project_id:      String,
    /// Defaults to `module`.
    pub subtype:         Option<String>,
    pub title:           String,
    pub summary:         String,
    pub anchors:         Vec<Anchor>,
    /// `user`, `agent` or `auto`.
    pub created_by:      String,
    pub created_by_name: Option<String>,
    pub agent_context:   Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ComponentPatch {
    pub subtype: Option<String>,
    pub title:   Option<String>,
    pub summary: Option<String>,
    /// Replaces every anchor.
    pub anchors: Option<Vec<Anchor>>,
}

/// Maps file paths (relative to one folder of the project) to the components anchored there.
/// Built once per read with `ComponentStore::matcher`.
#[derive(Debug, Clone, Default)]
pub struct ComponentMatcher {
    entries: Vec<(String, GlobSet)>,
}

impl ComponentMatcher {
    /// Ids of every component with an anchor matching one of `files`.
    pub fn components_for(&self, files: &[String]) -> Vec<String> {
        self.entries.iter()
            .filter(|(_, set)| files.iter().any(|f| set.is_match(f)))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// The globs of one component, to filter commits by it.
    pub fn set_for(&self, component_id: &str) -> Option<GlobSet> {
        self.entries.iter().find(|(id, _)| id == component_id).map(|(_, set)| set.clone())
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

fn anchors_of(entity: &Entity) -> Vec<Anchor> {
    entity.fields.get("anchors")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

fn to_component(entity: Entity) -> Option<Component> {
    if entity.kind != KIND || entity.status == "archived" {
        return None;
    }
    let anchors = anchors_of(&entity);
    Some(Component {
        project_id: entity.project_id?,
        subtype: entity.subtype.unwrap_or_else(|| DEFAULT_SUBTYPE.to_string()),
        id: entity.id,
        title: entity.title,
        summary: entity.summary,
        anchors,
        created_at: entity.created_at,
        updated_at: entity.updated_at,
    })
}

fn clean_anchors(anchors: &[Anchor], root_ids: &[String]) -> Result<Vec<Anchor>, MemoryError> {
    if anchors.len() > MAX_ANCHORS {
        return Err(invalid(format!("at most {MAX_ANCHORS} anchors per component")));
    }
    let mut out: Vec<Anchor> = Vec::new();
    for a in anchors {
        if !root_ids.iter().any(|r| r == &a.root) {
            return Err(invalid(format!(
                "anchor refers to unknown folder '{}'; this project's folders: {}",
                a.root,
                if root_ids.is_empty() { "(none)".to_string() } else { root_ids.join(", ") }
            )));
        }
        let glob = a.glob.trim().replace('\\', "/");
        project_roots::validate_relative_glob(&glob)
            .map_err(|e| invalid(format!("invalid anchor '{}': {e}", a.glob)))?;
        let symbol = a.symbol.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        if symbol.as_ref().is_some_and(|s| s.chars().count() > MAX_SYMBOL_LEN) {
            return Err(invalid(format!("anchor symbol exceeds {MAX_SYMBOL_LEN} characters")));
        }
        let anchor = Anchor { root: a.root.clone(), glob, symbol };
        if !out.contains(&anchor) {
            out.push(anchor);
        }
    }
    Ok(out)
}

pub struct ComponentStore {
    db:       SurrealDb,
    entities: EntityStore,
}

impl ComponentStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { entities: EntityStore::new(db.clone()), db }
    }

    /// Folder ids of a project; fails when the project does not exist.
    async fn project_root_ids(&self, user_id: &str, project_id: &str) -> Result<Vec<String>, MemoryError> {
        #[derive(Deserialize)]
        struct RootId {
            id: String,
        }
        #[derive(Deserialize)]
        struct Row {
            #[serde(default)]
            roots: Vec<RootId>,
        }
        let mut res = self.db
            .query("SELECT roots FROM project WHERE id = type::thing('project', $pid) AND user_id = $uid")
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("component project lookup failed", e))?;
        let rows: Vec<Row> = res.take(0).map_err(|e| storage("component project lookup deserialize", e))?;
        let row = rows.into_iter().next().ok_or_else(|| invalid(format!("project '{project_id}' not found")))?;
        Ok(row.roots.into_iter().map(|r| r.id).collect())
    }

    pub async fn create(&self, new: NewComponent) -> Result<Component, MemoryError> {
        let root_ids = self.project_root_ids(&new.user_id, &new.project_id).await?;
        let anchors = clean_anchors(&new.anchors, &root_ids)?;
        let outcome = self.entities.create(NewEntity {
            user_id: new.user_id,
            project_id: Some(new.project_id),
            kind: KIND.to_string(),
            subtype: Some(new.subtype.unwrap_or_else(|| DEFAULT_SUBTYPE.to_string())),
            title: new.title,
            summary: new.summary,
            content: None,
            status: None,
            confirmation: Confirmation::Confirmed,
            occurred_at: None,
            origin: json!({}),
            fields: json!({ "anchors": anchors }),
            created_by: new.created_by,
            created_by_name: new.created_by_name,
            agent_context: new.agent_context,
        }, false).await?;
        match outcome {
            CreateOutcome::Created(e) => to_component(e)
                .ok_or_else(|| MemoryError::Storage("component create returned no component".into())),
            CreateOutcome::Similar(existing) => Err(invalid(format!(
                "a component named '{}' already exists in this project ({})",
                existing[0].title, existing[0].id
            ))),
        }
    }

    pub async fn get(&self, user_id: &str, id: &str) -> Result<Option<Component>, MemoryError> {
        if Self::bad_ref(id) {
            return Ok(None);
        }
        Ok(self.entities.get(user_id, id).await?.and_then(to_component))
    }

    /// Components of a project, alphabetically.
    pub async fn list(&self, user_id: &str, project_id: &str) -> Result<Vec<Component>, MemoryError> {
        let mut out: Vec<Component> = self.entities.list_kind(user_id, KIND).await?
            .into_iter()
            .filter(|e| e.project_id.as_deref() == Some(project_id))
            .filter_map(to_component)
            .collect();
        out.sort_by_cached_key(|c| c.title.to_lowercase());
        Ok(out)
    }

    pub async fn update(&self, user_id: &str, id: &str, patch: ComponentPatch) -> Result<Option<Component>, MemoryError> {
        let Some(current) = self.get(user_id, id).await? else { return Ok(None) };
        let anchors = match &patch.anchors {
            Some(a) => Some(clean_anchors(a, &self.project_root_ids(user_id, &current.project_id).await?)?),
            None => None,
        };
        if let Some(t) = &patch.title {
            let wanted = t.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
            let clash = self.list(user_id, &current.project_id).await?.into_iter()
                .find(|c| c.id != current.id && c.title.to_lowercase() == wanted);
            if let Some(other) = clash {
                return Err(invalid(format!("a component named '{}' already exists in this project ({})", other.title, other.id)));
            }
        }
        let updated = self.entities.update(user_id, &current.id, EntityPatch {
            subtype: patch.subtype.map(Some),
            title: patch.title,
            summary: patch.summary,
            fields: anchors.map(|a| json!({ "anchors": a })),
            ..Default::default()
        }).await?;
        Ok(updated.and_then(to_component))
    }

    /// Deletes a component and every relation that touches it.
    pub async fn delete(&self, user_id: &str, id: &str) -> Result<bool, MemoryError> {
        if self.get(user_id, id).await?.is_none() {
            return Ok(false);
        }
        self.entities.delete(user_id, id).await
    }

    /// Resolves component references (ids or names, case-insensitive) of a project, in input
    /// order and without duplicates. Fails on any unknown reference, so a typo never silently
    /// drops a connection.
    pub async fn resolve_refs(&self, user_id: &str, project_id: &str, refs: &[String]) -> Result<Vec<String>, MemoryError> {
        let components = self.list(user_id, project_id).await?;
        let mut out: Vec<String> = Vec::new();
        for r in refs {
            let wanted = r.trim();
            let bare = wanted.strip_prefix("entity:").unwrap_or(wanted);
            let lower = wanted.to_lowercase();
            let found = components.iter()
                .find(|c| c.id.strip_prefix("entity:") == Some(bare) || c.title.to_lowercase() == lower)
                .ok_or_else(|| invalid(format!(
                    "unknown component '{wanted}'; this project's components: {}",
                    if components.is_empty() { "(none)".to_string() } else {
                        components.iter().map(|c| c.title.as_str()).collect::<Vec<_>>().join(", ")
                    }
                )))?;
            if !out.contains(&found.id) {
                out.push(found.id.clone());
            }
        }
        Ok(out)
    }

    /// File matcher for the components anchored to one folder (`root_id`) of a project.
    pub async fn matcher(&self, user_id: &str, project_id: &str, root_id: &str) -> Result<ComponentMatcher, MemoryError> {
        let entries = self.list(user_id, project_id).await?.into_iter()
            .filter_map(|c| {
                let mut builder = GlobSetBuilder::new();
                let mut any = false;
                for a in c.anchors.iter().filter(|a| a.root == root_id) {
                    if let Ok(glob) = Glob::new(&a.glob) {
                        builder.add(glob);
                        any = true;
                    }
                }
                let set = builder.build().ok()?;
                any.then_some((c.id, set))
            })
            .collect();
        Ok(ComponentMatcher { entries })
    }

    fn bad_ref(id: &str) -> bool {
        let bare = id.trim().strip_prefix("entity:").unwrap_or(id.trim());
        uuid::Uuid::parse_str(bare).is_err()
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::entity_store::NewRelation;
    use crate::project_store::{NewProject, ProjectStore};
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "u";

    struct Fixture {
        _dir:       TempDir,
        components: ComponentStore,
        entities:   EntityStore,
        project:    String,
    }

    async fn fixture() -> Fixture {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        let project = ProjectStore::new(db.clone()).create(NewProject {
            user_id: UID.into(), name: "Shop".into(), color: None, path: Some("D:/work/shop".into()),
            description: None, stack: None, conventions: None,
        }).await.unwrap();
        Fixture { _dir: dir, components: ComponentStore::new(db.clone()), entities: EntityStore::new(db), project: project.id }
    }

    fn anchor(glob: &str) -> Anchor {
        Anchor { root: "main".into(), glob: glob.into(), symbol: None }
    }

    fn new_component(project: &str, title: &str, subtype: Option<&str>, anchors: Vec<Anchor>) -> NewComponent {
        NewComponent {
            user_id: UID.into(), project_id: project.into(), subtype: subtype.map(Into::into),
            title: title.into(), summary: String::new(), anchors,
            created_by: "agent".into(), created_by_name: Some("Claude".into()), agent_context: None,
        }
    }

    #[tokio::test]
    async fn a_component_is_anchored_to_the_projects_files() {
        let f = fixture().await;
        let c = f.components.create(new_component(&f.project, "Auto assignment", None, vec![
            anchor(r"src\assignment\**"),
            Anchor { root: "main".into(), glob: "src/score.rs".into(), symbol: Some(" WeightedScore ".into()) },
        ])).await.unwrap();
        assert_eq!(c.subtype, "module", "module by default");
        assert_eq!(c.anchors[0].glob, "src/assignment/**", "backslashes become slashes");
        assert_eq!(c.anchors[1].symbol.as_deref(), Some("WeightedScore"));
        assert_eq!(f.components.get(UID, &c.id).await.unwrap().unwrap().title, "Auto assignment");
        assert!(f.components.get("other", &c.id).await.unwrap().is_none());

        let screen = f.components.create(new_component(&f.project, "Proposal screen", Some("screen"), vec![])).await.unwrap();
        assert_eq!(screen.subtype, "screen");
        let titles: Vec<String> = f.components.list(UID, &f.project).await.unwrap().into_iter().map(|c| c.title).collect();
        assert_eq!(titles, vec!["Auto assignment", "Proposal screen"]);
    }

    #[tokio::test]
    async fn bad_components_are_refused() {
        let f = fixture().await;
        assert!(f.components.create(new_component(&f.project, "X", Some("gadget"), vec![])).await.is_err(), "unknown subtype");
        let unknown_root = f.components.create(new_component(&f.project, "X", None, vec![Anchor {
            root: "docs".into(), glob: "*.md".into(), symbol: None,
        }])).await.unwrap_err().to_string();
        assert!(unknown_root.contains("main"), "the error lists the folders: {unknown_root}");
        assert!(f.components.create(new_component(&f.project, "X", None, vec![anchor("../escape/**")])).await.is_err());
        assert!(f.components.create(new_component(&f.project, "X", None, vec![anchor("D:/abs/**")])).await.is_err());
        assert!(f.components.create(new_component("no-such-project", "X", None, vec![])).await.is_err());

        f.components.create(new_component(&f.project, "Payments", None, vec![])).await.unwrap();
        let dup = f.components.create(new_component(&f.project, " payments ", None, vec![])).await.unwrap_err().to_string();
        assert!(dup.contains("already exists"), "{dup}");
    }

    #[tokio::test]
    async fn the_matcher_maps_commit_files_to_components() {
        let f = fixture().await;
        let assignment = f.components.create(new_component(&f.project, "Auto assignment", None, vec![anchor("src/assignment/**")])).await.unwrap();
        let score = f.components.create(new_component(&f.project, "Weighted score", Some("class"), vec![anchor("src/assignment/score.rs")])).await.unwrap();
        f.components.create(new_component(&f.project, "No anchors", None, vec![])).await.unwrap();

        let m = f.components.matcher(UID, &f.project, "main").await.unwrap();
        let mut hit = m.components_for(&["src/assignment/score.rs".to_string()]);
        hit.sort();
        let mut both = vec![assignment.id.clone(), score.id.clone()];
        both.sort();
        assert_eq!(hit, both, "a file can belong to several components");
        assert_eq!(m.components_for(&["src/assignment/rules.rs".to_string()]), vec![assignment.id.clone()]);
        assert!(m.components_for(&["README.md".to_string()]).is_empty());
        assert!(m.set_for(&score.id).unwrap().is_match("src/assignment/score.rs"));
        assert!(f.components.matcher(UID, &f.project, "docs").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_update_validates_anchors_and_names() {
        let f = fixture().await;
        let a = f.components.create(new_component(&f.project, "Payments", None, vec![anchor("src/pay/**")])).await.unwrap();
        f.components.create(new_component(&f.project, "Checkout", None, vec![])).await.unwrap();

        let moved = f.components.update(UID, &a.id, ComponentPatch {
            anchors: Some(vec![anchor("src/payments/**")]), summary: Some("Charges and refunds".into()), ..Default::default()
        }).await.unwrap().unwrap();
        assert_eq!(moved.anchors, vec![anchor("src/payments/**")]);
        assert_eq!(moved.summary, "Charges and refunds");
        assert_eq!(moved.title, "Payments", "untouched");

        let clash = f.components.update(UID, &a.id, ComponentPatch { title: Some("checkout".into()), ..Default::default() }).await;
        assert!(clash.is_err());
        assert!(f.components.update(UID, &a.id, ComponentPatch { anchors: Some(vec![anchor("/abs")]), ..Default::default() }).await.is_err());
        assert!(f.components.update(UID, &a.id, ComponentPatch { subtype: Some("gadget".into()), ..Default::default() }).await.is_err());
        assert!(f.components.update(UID, "entity:00000000-0000-0000-0000-000000000000", ComponentPatch::default()).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn references_resolve_by_id_or_name_and_deleting_drops_relations() {
        let f = fixture().await;
        let pay = f.components.create(new_component(&f.project, "Payments", None, vec![])).await.unwrap();
        let checkout = f.components.create(new_component(&f.project, "Checkout", None, vec![])).await.unwrap();

        let ids = f.components.resolve_refs(UID, &f.project, &[
            "payments".into(), checkout.id.clone(), pay.id.trim_start_matches("entity:").into(),
        ]).await.unwrap();
        assert_eq!(ids, vec![pay.id.clone(), checkout.id.clone()], "in order, without duplicates");
        let unknown = f.components.resolve_refs(UID, &f.project, &["Billing".into()]).await.unwrap_err().to_string();
        assert!(unknown.contains("Payments") && unknown.contains("Checkout"), "{unknown}");

        f.entities.add_relation(NewRelation {
            user_id: UID.into(), from: checkout.id.clone(), to: pay.id.clone(), relation: "depends_on".into(),
            asserted_by: "agent".into(), asserted_by_name: None, confirmation: Confirmation::Confirmed, note: None,
        }).await.unwrap();
        assert!(f.components.delete(UID, &pay.id).await.unwrap());
        assert!(!f.components.delete(UID, &pay.id).await.unwrap());
        assert!(f.entities.relations_of(UID, &checkout.id).await.unwrap().is_empty());
    }
}
