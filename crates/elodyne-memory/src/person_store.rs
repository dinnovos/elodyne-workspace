// PersonStore — people and attribution.
//
// A person is a knowledge_node with node_type='person' and no project (the same person
// appears across projects). Any node or task records who DECIDED or DID it in `author_id`;
// `created_by` / `created_by_name` keep meaning who RECORDED it (the user or an agent).
// Ongoing responsibility is a `maintains` link from a person to a module or node.
//
// Exactly one person per user has `properties.is_self = true`: the Elodyne user.
//
// Design: docs/design/phase-1-project-foundations.md §4.2.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use surrealdb::sql::{Datetime as SurrealDatetime, Thing};
use uuid::Uuid;

use crate::surreal_db::SurrealDb;
use crate::traits::MemoryError;

pub const MAX_PERSON_NAME_LEN: usize = 120;
pub const MAX_PERSON_ALIASES: usize = 50;
pub const MAX_PERSON_EMAILS: usize = 20;
pub const MAX_EMAIL_LEN: usize = 254;

/// Author references that always mean the Elodyne user.
const SELF_REFS: &[&str] = &["self", "me", "user"];
/// Name given to the self person when the user profile has none.
pub const DEFAULT_SELF_NAME: &str = "Me";

const NODE_TABLE: &str = "knowledge_node";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Person {
    /// `knowledge_node:<uuid>` — the value stored in `author_id`.
    pub id:           String,
    pub name:         String,
    pub aliases:      Vec<String>,
    pub emails:       Vec<String>,
    pub is_self:      bool,
    /// Created implicitly from an unknown author name; candidates for `merge`.
    pub auto_created: bool,
    pub created_at:   String,
    pub updated_at:   String,
}

/// Create (`id = None`) or update a person. Fields left `None` are kept.
#[derive(Debug, Clone, Default)]
pub struct PersonUpsert {
    pub id:      Option<String>,
    pub name:    Option<String>,
    pub aliases: Option<Vec<String>>,
    pub emails:  Option<Vec<String>>,
}

#[derive(Debug, Default, Deserialize)]
struct PersonProps {
    #[serde(default)]
    emails:       Vec<String>,
    #[serde(default)]
    is_self:      bool,
    #[serde(default)]
    auto_created: bool,
}

#[derive(Debug, Deserialize)]
struct PersonRow {
    id:         Thing,
    title:      String,
    #[serde(default)]
    aliases:    Vec<String>,
    #[serde(default)]
    properties: serde_json::Value,
    created_at: SurrealDatetime,
    updated_at: SurrealDatetime,
}

impl PersonRow {
    fn into_person(self) -> Person {
        let props: PersonProps = serde_json::from_value(self.properties).unwrap_or_default();
        Person {
            id:           node_id_string(&self.id),
            name:         self.title,
            aliases:      self.aliases,
            emails:       props.emails,
            is_self:      props.is_self,
            auto_created: props.auto_created,
            created_at:   self.created_at.0.to_rfc3339(),
            updated_at:   self.updated_at.0.to_rfc3339(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct LinkRow {
    id:            Thing,
    #[serde(rename = "in")]
    from:          Thing,
    #[serde(rename = "out")]
    to:            Thing,
    relation_type: String,
    #[serde(default)]
    metadata:      serde_json::Value,
}

fn node_id_string(thing: &Thing) -> String {
    format!("{}:{}", thing.tb, thing.id.to_string().trim_matches('`'))
}

/// Parses `knowledge_node:<uuid>` or a bare `<uuid>` into the bare UUID string.
fn parse_node_uuid(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let bare = trimmed.strip_prefix("knowledge_node:").unwrap_or(trimmed).trim_matches('`');
    Uuid::parse_str(bare).ok().map(|u| u.to_string())
}

fn node_thing(uuid: &str) -> Thing {
    Thing::from((NODE_TABLE, uuid))
}

fn invalid(msg: impl Into<String>) -> MemoryError {
    MemoryError::Invalid(msg.into())
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

fn clean_name(name: &str) -> Result<String, MemoryError> {
    let t = name.trim();
    if t.is_empty() || t.chars().count() > MAX_PERSON_NAME_LEN {
        return Err(invalid(format!("person name must be 1-{MAX_PERSON_NAME_LEN} characters")));
    }
    Ok(t.to_string())
}

/// Trims, drops empties and case-insensitive duplicates, keeps input order.
fn clean_aliases(aliases: &[String]) -> Result<Vec<String>, MemoryError> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for a in aliases {
        let t = a.trim();
        if t.is_empty() {
            continue;
        }
        if t.chars().count() > MAX_PERSON_NAME_LEN {
            return Err(invalid(format!("alias exceeds {MAX_PERSON_NAME_LEN} characters")));
        }
        if seen.insert(t.to_lowercase()) {
            out.push(t.to_string());
        }
    }
    if out.len() > MAX_PERSON_ALIASES {
        return Err(invalid(format!("at most {MAX_PERSON_ALIASES} aliases per person")));
    }
    Ok(out)
}

/// Lower-cases, validates `local@domain` shape and de-duplicates.
fn clean_emails(emails: &[String]) -> Result<Vec<String>, MemoryError> {
    let mut out: Vec<String> = Vec::new();
    for e in emails {
        let lower = e.trim().to_lowercase();
        if lower.is_empty() {
            continue;
        }
        let valid = lower.len() <= MAX_EMAIL_LEN
            && !lower.chars().any(char::is_whitespace)
            && lower.split_once('@').is_some_and(|(local, domain)| !local.is_empty() && domain.contains('.'));
        if !valid {
            return Err(invalid(format!("invalid email '{e}'")));
        }
        if !out.contains(&lower) {
            out.push(lower);
        }
    }
    if out.len() > MAX_PERSON_EMAILS {
        return Err(invalid(format!("at most {MAX_PERSON_EMAILS} emails per person")));
    }
    Ok(out)
}

fn looks_like_email(s: &str) -> bool {
    s.contains('@') && !s.chars().any(char::is_whitespace)
}

pub struct PersonStore {
    db: SurrealDb,
}

impl PersonStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    // ── Queries ───────────────────────────────────────────────────────────────

    pub async fn get(&self, user_id: &str, id: &str) -> Result<Option<Person>, MemoryError> {
        let Some(uuid) = parse_node_uuid(id) else { return Ok(None) };
        let mut res = self.db
            .query(
                "SELECT * OMIT embedding FROM type::thing($tb, $id)
                 WHERE user_id = $uid AND node_type = 'person' AND status != 'archived'",
            )
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("person get failed", e))?;
        let rows: Vec<PersonRow> = res.take(0).map_err(|e| storage("person get deserialize", e))?;
        Ok(rows.into_iter().next().map(PersonRow::into_person))
    }

    /// Every person of the user, alphabetically.
    pub async fn list(&self, user_id: &str) -> Result<Vec<Person>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT * OMIT embedding FROM knowledge_node
                 WHERE user_id = $uid AND node_type = 'person' AND status != 'archived'
                 ORDER BY title ASC",
            )
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("person list failed", e))?;
        let rows: Vec<PersonRow> = res.take(0).map_err(|e| storage("person list deserialize", e))?;
        Ok(rows.into_iter().map(PersonRow::into_person).collect())
    }

    /// People who participate in a project: they authored something in it or maintain
    /// one of its nodes. Derived on every call, so it can't go stale.
    pub async fn list_for_project(&self, user_id: &str, project_id: &str) -> Result<Vec<Person>, MemoryError> {
        let mut res = self.db
            .query(
                "SELECT VALUE author_id FROM knowledge_node
                 WHERE user_id = $uid AND project_id = $pid AND author_id != NONE;
                 SELECT VALUE in FROM links
                 WHERE relation_type = 'maintains'
                   AND out IN (SELECT VALUE id FROM knowledge_node WHERE user_id = $uid AND project_id = $pid);",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("person participation failed", e))?;
        let authors: Vec<String> = res.take(0).map_err(|e| storage("person authors deserialize", e))?;
        let maintainers: Vec<Thing> = res.take(1).map_err(|e| storage("person maintainers deserialize", e))?;

        let ids: HashSet<String> = authors.into_iter()
            .chain(maintainers.iter().map(node_id_string))
            .collect();
        Ok(self.list(user_id).await?.into_iter().filter(|p| ids.contains(&p.id)).collect())
    }

    /// The Elodyne user's own person, if it exists.
    pub async fn get_self(&self, user_id: &str) -> Result<Option<Person>, MemoryError> {
        Ok(self.list(user_id).await?.into_iter().find(|p| p.is_self))
    }

    /// Returns the self person, creating it (named `name`) on first use. An existing person
    /// with the user's name — typically the root node onboarding creates — is adopted
    /// instead, so the user never appears twice. The oldest one wins if there are several.
    pub async fn ensure_self(&self, user_id: &str, name: &str) -> Result<Person, MemoryError> {
        if let Some(me) = self.get_self(user_id).await? {
            return Ok(me);
        }
        let name = clean_name(name).unwrap_or_else(|_| DEFAULT_SELF_NAME.to_string());
        let lower = name.to_lowercase();
        let existing = self.list(user_id).await?.into_iter()
            .filter(|p| p.name.to_lowercase() == lower)
            .min_by(|a, b| a.created_at.cmp(&b.created_at));
        match existing {
            Some(p) => self.write(&p.id, &p.name, &p.aliases, &p.emails, true, false).await,
            None => self.insert(user_id, &name, &[], &[], true, false).await,
        }
    }

    // ── Mutations ─────────────────────────────────────────────────────────────

    async fn insert(
        &self,
        user_id:      &str,
        name:         &str,
        aliases:      &[String],
        emails:       &[String],
        is_self:      bool,
        auto_created: bool,
    ) -> Result<Person, MemoryError> {
        let uuid = Uuid::new_v4().to_string();
        let mut res = self.db
            .query(
                "CREATE type::thing($tb, $id) CONTENT {
                    title: $name, content: '', node_type: 'person', status: 'active',
                    tags: [], aliases: $aliases,
                    properties: { emails: $emails, is_self: $is_self, auto_created: $auto },
                    user_id: $uid, project_id: NONE, parent_id: NONE, module_ids: [],
                    created_by: 'user', created_at: time::now(), updated_at: time::now()
                 } RETURN AFTER",
            )
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid))
            .bind(("name", name.to_string()))
            .bind(("aliases", aliases.to_vec()))
            .bind(("emails", emails.to_vec()))
            .bind(("is_self", is_self))
            .bind(("auto", auto_created))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("person create failed", e))?;
        let rows: Vec<PersonRow> = res.take(0).map_err(|e| storage("person create deserialize", e))?;
        rows.into_iter().next().map(PersonRow::into_person)
            .ok_or_else(|| MemoryError::Storage("person create returned no row".into()))
    }

    /// Fails when one of `emails` already belongs to another person: an email identifies
    /// exactly one person (it is how git authors are matched in phase 2).
    async fn ensure_emails_free(&self, user_id: &str, emails: &[String], except: Option<&str>) -> Result<(), MemoryError> {
        for p in self.list(user_id).await? {
            if Some(p.id.as_str()) == except {
                continue;
            }
            if let Some(taken) = emails.iter().find(|e| p.emails.contains(e)) {
                return Err(invalid(format!(
                    "email '{taken}' already belongs to '{}' ({}) — merge the two people instead",
                    p.name, p.id
                )));
            }
        }
        Ok(())
    }

    /// Creates a person, or updates one when `input.id` is set. Updating clears
    /// `auto_created`: the person has now been reviewed.
    pub async fn upsert(&self, user_id: &str, input: PersonUpsert) -> Result<Person, MemoryError> {
        let aliases = input.aliases.as_deref().map(clean_aliases).transpose()?;
        let emails = input.emails.as_deref().map(clean_emails).transpose()?;

        let Some(id) = input.id else {
            let name = clean_name(input.name.as_deref().unwrap_or_default())?;
            let emails = emails.unwrap_or_default();
            self.ensure_emails_free(user_id, &emails, None).await?;
            return self.insert(user_id, &name, &aliases.unwrap_or_default(), &emails, false, false).await;
        };

        let current = self.get(user_id, &id).await?
            .ok_or_else(|| MemoryError::NotFound(format!("person '{id}'")))?;
        let name = match input.name {
            Some(n) => clean_name(&n)?,
            None => current.name.clone(),
        };
        let emails = emails.unwrap_or(current.emails);
        self.ensure_emails_free(user_id, &emails, Some(&current.id)).await?;
        let aliases = aliases.unwrap_or(current.aliases);
        self.write(&current.id, &name, &aliases, &emails, current.is_self, false).await
    }

    /// Updates a person's identity fields only. Other `properties` of the node (a person may
    /// be an older knowledge note, e.g. the graph's root node) are left untouched.
    async fn write(
        &self,
        id:           &str,
        name:         &str,
        aliases:      &[String],
        emails:       &[String],
        is_self:      bool,
        auto_created: bool,
    ) -> Result<Person, MemoryError> {
        let uuid = parse_node_uuid(id).ok_or_else(|| invalid(format!("invalid person id '{id}'")))?;
        let mut res = self.db
            .query(
                "UPDATE type::thing($tb, $id) SET
                    title = $name, aliases = $aliases,
                    properties.emails = $emails,
                    properties.is_self = $is_self,
                    properties.auto_created = $auto,
                    updated_at = time::now()
                 RETURN AFTER",
            )
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid))
            .bind(("name", name.to_string()))
            .bind(("aliases", aliases.to_vec()))
            .bind(("emails", emails.to_vec()))
            .bind(("is_self", is_self))
            .bind(("auto", auto_created))
            .await
            .map_err(|e| storage("person update failed", e))?;
        let rows: Vec<PersonRow> = res.take(0).map_err(|e| storage("person update deserialize", e))?;
        rows.into_iter().next().map(PersonRow::into_person)
            .ok_or_else(|| MemoryError::NotFound(format!("person '{id}'")))
    }

    /// Merges `from` into `into`: every `author_id`, link and child node (`parent_id`) is
    /// re-pointed, the source's content is appended to the target's under a heading, names,
    /// aliases and emails are unioned, then `from` is deleted — nothing it held is lost.
    /// The self person can absorb others but can't be merged away.
    pub async fn merge(&self, user_id: &str, from: &str, into: &str) -> Result<Person, MemoryError> {
        let source = self.get(user_id, from).await?
            .ok_or_else(|| MemoryError::NotFound(format!("person '{from}'")))?;
        let target = self.get(user_id, into).await?
            .ok_or_else(|| MemoryError::NotFound(format!("person '{into}'")))?;
        if source.id == target.id {
            return Err(invalid("cannot merge a person into itself"));
        }
        if source.is_self {
            return Err(invalid("your own person can't be merged away — merge the other person into it instead"));
        }

        let source_uuid = parse_node_uuid(&source.id).ok_or_else(|| invalid("invalid person id"))?;
        let target_uuid = parse_node_uuid(&target.id).ok_or_else(|| invalid("invalid person id"))?;
        self.repoint_links(&source_uuid, &target_uuid).await?;

        // The source may be an older person note with content of its own: keep it.
        let source_content = self.content_of(&source_uuid).await?;
        let content_suffix = if source_content.trim().is_empty() {
            String::new()
        } else {
            format!("\n\n## {}\n\n{}", source.name, source_content.trim())
        };

        self.db
            .query(
                "UPDATE knowledge_node SET author_id = $into WHERE user_id = $uid AND author_id = $from RETURN NONE;
                 UPDATE knowledge_node SET parent_id = $into
                   WHERE user_id = $uid AND (parent_id = $from OR parent_id = $from_uuid) RETURN NONE;
                 UPDATE users SET root_node_id = $into WHERE root_node_id = $from RETURN NONE;
                 UPDATE activity_event SET person_id = $into WHERE user_id = $uid AND person_id = $from RETURN NONE;
                 UPDATE activity_goal SET person_id = $into WHERE user_id = $uid AND person_id = $from RETURN NONE;
                 UPDATE git_branch SET person_id = $into WHERE user_id = $uid AND person_id = $from RETURN NONE;
                 UPDATE type::thing($tb, $into_uuid) SET content = string::concat(content ?? '', $suffix) RETURN NONE;
                 DELETE type::thing($tb, $from_uuid);",
            )
            .bind(("into", target.id.clone()))
            .bind(("from", source.id.clone()))
            .bind(("uid", user_id.to_string()))
            .bind(("tb", NODE_TABLE))
            .bind(("into_uuid", target_uuid))
            .bind(("suffix", content_suffix))
            .bind(("from_uuid", source_uuid))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("person merge failed", e))?;

        let mut aliases = target.aliases.clone();
        aliases.push(source.name.clone());
        aliases.extend(source.aliases.iter().cloned());
        aliases.retain(|a| !a.eq_ignore_ascii_case(&target.name));
        let aliases = clean_aliases(&aliases)?;
        let mut emails = target.emails.clone();
        emails.extend(source.emails.iter().cloned());
        let emails = clean_emails(&emails)?;
        self.write(&target.id, &target.name, &aliases, &emails, target.is_self, target.auto_created).await
    }

    async fn content_of(&self, uuid: &str) -> Result<String, MemoryError> {
        let mut res = self.db
            .query("SELECT VALUE content FROM type::thing($tb, $id)")
            .bind(("tb", NODE_TABLE))
            .bind(("id", uuid.to_string()))
            .await
            .map_err(|e| storage("person content lookup failed", e))?;
        let content: Vec<Option<String>> = res.take(0).map_err(|e| storage("person content deserialize", e))?;
        Ok(content.into_iter().flatten().next().unwrap_or_default())
    }

    /// Re-creates every link touching `from` with `into` in its place (`SurrealDB` relation
    /// endpoints are immutable), skipping links that would become self-loops or duplicate
    /// an existing link, then deletes the originals.
    async fn repoint_links(&self, from_uuid: &str, into_uuid: &str) -> Result<(), MemoryError> {
        let from = node_thing(from_uuid);
        let into = node_thing(into_uuid);
        let mut res = self.db
            .query("SELECT * FROM links WHERE in = $node OR out = $node")
            .bind(("node", from.clone()))
            .await
            .map_err(|e| storage("person merge links failed", e))?;
        let links: Vec<LinkRow> = res.take(0).map_err(|e| storage("person merge links deserialize", e))?;

        for link in links {
            let new_in = if link.from == from { into.clone() } else { link.from.clone() };
            let new_out = if link.to == from { into.clone() } else { link.to.clone() };
            let keep = new_in != new_out && !self.link_exists(&new_in, &new_out, &link.relation_type).await?;
            let mut q = self.db.query("DELETE $link;").bind(("link", link.id.clone()));
            if keep {
                q = self.db
                    .query(
                        "DELETE $link;
                         RELATE $in->links->$out CONTENT {
                             relation_type: $rel, created_at: time::now(), metadata: $meta
                         };",
                    )
                    .bind(("link", link.id.clone()))
                    .bind(("in", new_in))
                    .bind(("out", new_out))
                    .bind(("rel", link.relation_type.clone()))
                    .bind(("meta", link.metadata.clone()));
            }
            q.await
                .and_then(surrealdb::Response::check)
                .map_err(|e| storage("person merge relink failed", e))?;
        }
        Ok(())
    }

    async fn link_exists(&self, from: &Thing, to: &Thing, relation: &str) -> Result<bool, MemoryError> {
        let mut res = self.db
            .query("SELECT VALUE id FROM links WHERE in = $in AND out = $out AND relation_type = $rel LIMIT 1")
            .bind(("in", from.clone()))
            .bind(("out", to.clone()))
            .bind(("rel", relation.to_string()))
            .await
            .map_err(|e| storage("person merge link check failed", e))?;
        let found: Vec<Thing> = res.take(0).map_err(|e| storage("person merge link check deserialize", e))?;
        Ok(!found.is_empty())
    }

    // ── Git identities ────────────────────────────────────────────────────────

    /// Maps a git author to a person: by email first; else a person whose name or alias is
    /// exactly the author name (and who has no email yet) gets this email; else a new
    /// `auto_created` person. Unknown commit authors are real collaborators, so they are
    /// created rather than dropped — duplicates are fixed with `merge`.
    pub async fn resolve_git_author(&self, user_id: &str, name: &str, email: &str) -> Result<String, MemoryError> {
        let email = email.trim().to_lowercase();
        let people = self.list(user_id).await?;
        if !email.is_empty() {
            if let Some(p) = people.iter().find(|p| p.emails.contains(&email)) {
                return Ok(p.id.clone());
            }
        }
        let emails = if looks_like_email(&email) { clean_emails(&[email.clone()]).unwrap_or_default() } else { Vec::new() };

        let lower = name.trim().to_lowercase();
        let by_name: Vec<&Person> = people.iter()
            .filter(|p| p.emails.is_empty()
                && (p.name.to_lowercase() == lower || p.aliases.iter().any(|a| a.to_lowercase() == lower)))
            .collect();
        if let [one] = by_name.as_slice() {
            if !emails.is_empty() {
                self.write(&one.id, &one.name, &one.aliases, &emails, one.is_self, one.auto_created).await?;
            }
            return Ok(one.id.clone());
        }

        let display = clean_name(name).or_else(|_| clean_name(&email))?;
        Ok(self.insert(user_id, &display, &[], &emails, false, true).await?.id)
    }

    /// The repository's configured `user.email` is the Elodyne user: attach it to the self
    /// person. If an auto-created person already holds it (created from an earlier import),
    /// that person is merged into the self person. A reviewed person holding it is left
    /// alone — that is a decision for the user.
    pub async fn link_self_email(&self, user_id: &str, email: &str, self_name: &str) -> Result<(), MemoryError> {
        let Ok(emails) = clean_emails(&[email.to_string()]) else { return Ok(()) };
        let Some(email) = emails.into_iter().next() else { return Ok(()) };
        let me = self.ensure_self(user_id, self_name).await?;
        if me.emails.contains(&email) {
            return Ok(());
        }
        let owner = self.list(user_id).await?.into_iter().find(|p| p.emails.contains(&email));
        match owner {
            Some(p) if p.auto_created => {
                self.merge(user_id, &p.id, &me.id).await?;
            }
            Some(_) => {}
            None => {
                let mut all = me.emails.clone();
                all.push(email);
                self.write(&me.id, &me.name, &me.aliases, &all, true, false).await?;
            }
        }
        Ok(())
    }

    // ── Author resolution ─────────────────────────────────────────────────────

    /// Resolves an author reference to a person id, in order: `self`/`me`/`user` → the
    /// Elodyne user; a person id; an email; a name or alias (case-insensitive). Unknown
    /// references create an `auto_created` person so an attribution is never lost —
    /// duplicates are fixed later with `merge`. Two people sharing a name or alias is an
    /// error listing both, never a guess.
    pub async fn resolve_author(&self, user_id: &str, reference: &str, self_name: &str) -> Result<String, MemoryError> {
        if let Some(person) = self.find(user_id, reference, self_name).await? {
            return Ok(person.id);
        }
        let wanted = reference.trim();
        if parse_node_uuid(wanted).is_some() {
            return Err(invalid(format!("no person with id '{wanted}'")));
        }
        let created = if looks_like_email(wanted) {
            let emails = clean_emails(&[wanted.to_string()])?;
            self.insert(user_id, &emails[0], &[], &emails, false, true).await?
        } else {
            self.insert(user_id, &clean_name(wanted)?, &[], &[], false, true).await?
        };
        Ok(created.id)
    }

    /// Looks up an existing person by reference (same rules as `resolve_author`) without
    /// creating anyone — for filters, where an unknown name must not invent a person.
    pub async fn find(&self, user_id: &str, reference: &str, self_name: &str) -> Result<Option<Person>, MemoryError> {
        let wanted = reference.trim();
        if wanted.is_empty() {
            return Err(invalid("author cannot be empty"));
        }
        if SELF_REFS.iter().any(|r| r.eq_ignore_ascii_case(wanted)) {
            return self.ensure_self(user_id, self_name).await.map(Some);
        }
        if parse_node_uuid(wanted).is_some() {
            return self.get(user_id, wanted).await;
        }

        let people = self.list(user_id).await?;
        if looks_like_email(wanted) {
            let email = wanted.to_lowercase();
            return Ok(people.into_iter().find(|p| p.emails.contains(&email)));
        }
        let lower = wanted.to_lowercase();
        let mut matches: Vec<Person> = people.into_iter()
            .filter(|p| p.name.to_lowercase() == lower || p.aliases.iter().any(|a| a.to_lowercase() == lower))
            .collect();
        match matches.len() {
            0 => Ok(None),
            1 => Ok(matches.pop()),
            _ => Err(invalid(format!(
                "author '{wanted}' is ambiguous: {} — use a person id or email",
                matches.iter().map(|p| format!("{} ({})", p.name, p.id)).collect::<Vec<_>>().join(", ")
            ))),
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge_store::{KnowledgeStore, NewKnowledgeNode, NodeType, RelationType};
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "test-user";

    async fn stores() -> (TempDir, PersonStore, KnowledgeStore) {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        (dir, PersonStore::new(db.clone()), KnowledgeStore::new(db))
    }

    fn decision(title: &str, author_id: Option<String>) -> NewKnowledgeNode {
        NewKnowledgeNode {
            title: title.into(), content: String::new(), node_type: NodeType::Decision,
            tags: vec![], aliases: vec![], properties: serde_json::json!({}), embedding: None,
            user_id: UID.into(), project_id: Some("p1".into()), parent_id: None, module_ids: vec![],
            author_id, created_by: Some("agent".into()), created_by_name: Some("Claude".into()),
            agent_context: None,
        }
    }

    #[tokio::test]
    async fn self_person_is_created_once() {
        let (_d, people, _) = stores().await;
        let a = people.ensure_self(UID, "Jorge").await.unwrap();
        let b = people.ensure_self(UID, "Other name").await.unwrap();
        assert_eq!(a.id, b.id);
        assert!(a.is_self);
        assert_eq!(people.resolve_author(UID, "ME", "x").await.unwrap(), a.id);
    }

    #[tokio::test]
    async fn resolution_order_id_email_name_then_auto_create() {
        let (_d, people, _) = stores().await;
        let ana = people.upsert(UID, PersonUpsert {
            name: Some("Ana Pérez".into()), aliases: Some(vec!["anap".into()]),
            emails: Some(vec!["Ana@Example.com".into()]), ..Default::default()
        }).await.unwrap();
        assert_eq!(ana.emails, vec!["ana@example.com".to_string()], "emails are lower-cased");

        assert_eq!(people.resolve_author(UID, &ana.id, "x").await.unwrap(), ana.id);
        assert_eq!(people.resolve_author(UID, "ANA@example.com", "x").await.unwrap(), ana.id);
        assert_eq!(people.resolve_author(UID, " ana pérez ", "x").await.unwrap(), ana.id);
        assert_eq!(people.resolve_author(UID, "AnaP", "x").await.unwrap(), ana.id);

        let pedro = people.resolve_author(UID, "Pedro", "x").await.unwrap();
        let pedro = people.get(UID, &pedro).await.unwrap().unwrap();
        assert!(pedro.auto_created, "unknown names never lose the attribution");
        assert_eq!(people.resolve_author(UID, "pedro", "x").await.unwrap(), pedro.id, "no duplicate on reuse");

        let unknown_id = people.resolve_author(UID, "knowledge_node:00000000-0000-0000-0000-000000000000", "x").await;
        assert!(matches!(unknown_id, Err(MemoryError::Invalid(_))));
    }

    #[tokio::test]
    async fn shared_alias_is_ambiguous_and_emails_are_unique() {
        let (_d, people, _) = stores().await;
        for name in ["Ana López", "Ana Ruiz"] {
            people.upsert(UID, PersonUpsert {
                name: Some(name.into()), aliases: Some(vec!["Ana".into()]), ..Default::default()
            }).await.unwrap();
        }
        let err = people.resolve_author(UID, "ana", "x").await.unwrap_err().to_string();
        assert!(err.contains("ambiguous") && err.contains("Ana López") && err.contains("Ana Ruiz"));

        people.upsert(UID, PersonUpsert {
            name: Some("Bob".into()), emails: Some(vec!["bob@x.io".into()]), ..Default::default()
        }).await.unwrap();
        let dup = people.upsert(UID, PersonUpsert {
            name: Some("Robert".into()), emails: Some(vec!["BOB@x.io".into()]), ..Default::default()
        }).await;
        assert!(matches!(dup, Err(MemoryError::Invalid(_))));
        let bad = people.upsert(UID, PersonUpsert {
            name: Some("Bad".into()), emails: Some(vec!["not-an-email".into()]), ..Default::default()
        }).await;
        assert!(matches!(bad, Err(MemoryError::Invalid(_))));
    }

    #[tokio::test]
    async fn merge_repoints_authorship_and_links_and_unions_identity() {
        let (_d, people, knowledge) = stores().await;
        let ana = people.upsert(UID, PersonUpsert {
            name: Some("Ana".into()), emails: Some(vec!["ana@x.io".into()]), ..Default::default()
        }).await.unwrap();
        let dup = people.resolve_author(UID, "ana.perez@corp.io", "x").await.unwrap();

        let d1 = knowledge.create_node(decision("Use Postgres", Some(dup.clone()))).await.unwrap();
        let helper = knowledge.create_node(decision("Currency helper", None)).await.unwrap();
        knowledge.create_link(&dup, &helper.id, RelationType::Maintains, None).await.unwrap();
        knowledge.create_link(&ana.id, &helper.id, RelationType::Maintains, None).await.unwrap();

        let merged = people.merge(UID, &dup, &ana.id).await.unwrap();
        assert_eq!(merged.emails, vec!["ana@x.io".to_string(), "ana.perez@corp.io".to_string()]);
        assert!(merged.aliases.contains(&"ana.perez@corp.io".to_string()));
        assert!(people.get(UID, &dup).await.unwrap().is_none(), "source deleted");

        let node = knowledge.get_node(&d1.id).await.unwrap().unwrap();
        assert_eq!(node.author_id.as_deref(), Some(ana.id.as_str()));
        let backlinks = knowledge.get_backlinks(&helper.id).await.unwrap();
        assert_eq!(backlinks.len(), 1, "duplicate maintains link collapsed");
        assert_eq!(backlinks[0].from_id, ana.id);
    }

    #[tokio::test]
    async fn self_cannot_be_merged_away_and_participation_is_derived() {
        let (_d, people, knowledge) = stores().await;
        let me = people.ensure_self(UID, "Jorge").await.unwrap();
        let ana = people.resolve_author(UID, "Ana", "x").await.unwrap();
        assert!(people.merge(UID, &me.id, &ana).await.is_err());
        assert!(people.merge(UID, &ana, &ana).await.is_err());

        knowledge.create_node(decision("D1", Some(ana.clone()))).await.unwrap();
        let in_p1: Vec<String> = people.list_for_project(UID, "p1").await.unwrap().into_iter().map(|p| p.id).collect();
        assert_eq!(in_p1, vec![ana.clone()]);
        assert!(people.list_for_project(UID, "p2").await.unwrap().is_empty());
    }

    /// A person node written before people existed (e.g. the root node onboarding creates).
    async fn legacy_person(knowledge: &KnowledgeStore, title: &str, content: &str) -> String {
        let mut node = decision(title, None);
        node.node_type = NodeType::Person;
        node.project_id = None;
        node.content = content.into();
        node.created_by = Some("user".into());
        node.properties = serde_json::json!({ "role": "founder" });
        knowledge.create_node(node).await.unwrap().id
    }

    #[tokio::test]
    async fn self_adopts_an_existing_person_with_the_users_name() {
        let (_d, people, knowledge) = stores().await;
        let root = legacy_person(&knowledge, "Jorge", "Mi grafo personal").await;

        let me = people.ensure_self(UID, "jorge").await.unwrap();
        assert_eq!(me.id, root, "no duplicate 'Jorge'");
        assert!(me.is_self);
        assert_eq!(people.list(UID).await.unwrap().len(), 1);

        let node = knowledge.get_node(&root).await.unwrap().unwrap();
        assert_eq!(node.content, "Mi grafo personal", "content kept");
        assert_eq!(node.properties["role"], "founder", "other properties kept");
    }

    #[tokio::test]
    async fn editing_a_person_keeps_unrelated_properties() {
        let (_d, people, knowledge) = stores().await;
        let id = legacy_person(&knowledge, "Ana", "").await;
        people.upsert(UID, PersonUpsert {
            id: Some(id.clone()), emails: Some(vec!["ana@x.io".into()]), ..Default::default()
        }).await.unwrap();
        let node = knowledge.get_node(&id).await.unwrap().unwrap();
        assert_eq!(node.properties["role"], "founder");
        assert_eq!(node.properties["emails"], serde_json::json!(["ana@x.io"]));
    }

    #[tokio::test]
    async fn merge_keeps_the_sources_content_and_children() {
        let (_d, people, knowledge) = stores().await;
        let ana = people.upsert(UID, PersonUpsert { name: Some("Ana".into()), ..Default::default() }).await.unwrap();
        let old = legacy_person(&knowledge, "Ana P.", "Prefiere reuniones cortas").await;
        let mut child = decision("Nota sobre Ana", None);
        child.parent_id = Some(old.clone());
        let child = knowledge.create_node(child).await.unwrap();

        people.merge(UID, &old, &ana.id).await.unwrap();

        let target = knowledge.get_node(&ana.id).await.unwrap().unwrap();
        assert!(target.content.contains("## Ana P.") && target.content.contains("Prefiere reuniones cortas"));
        let child = knowledge.get_node(&child.id).await.unwrap().unwrap();
        assert_eq!(child.parent_id.as_deref(), Some(ana.id.as_str()), "child re-parented, not orphaned");
    }

    #[tokio::test]
    async fn git_authors_map_by_email_then_name_then_create() {
        let (_d, people, _) = stores().await;
        let ana = people.upsert(UID, PersonUpsert { name: Some("Ana Pérez".into()), ..Default::default() }).await.unwrap();

        // Exact name, no email yet → the email is attached to her.
        let id = people.resolve_git_author(UID, "Ana Pérez", "Ana@Corp.io").await.unwrap();
        assert_eq!(id, ana.id);
        assert_eq!(people.get(UID, &ana.id).await.unwrap().unwrap().emails, vec!["ana@corp.io".to_string()]);
        // Same email again → same person, whatever the name.
        assert_eq!(people.resolve_git_author(UID, "ana", "ana@corp.io").await.unwrap(), ana.id);

        let bob = people.resolve_git_author(UID, "Bob", "bob@corp.io").await.unwrap();
        let bob = people.get(UID, &bob).await.unwrap().unwrap();
        assert!(bob.auto_created);
        assert_eq!(bob.emails, vec!["bob@corp.io".to_string()]);
    }

    #[tokio::test]
    async fn the_repos_email_becomes_the_users_and_absorbs_an_imported_duplicate() {
        let (_d, people, _) = stores().await;
        // An earlier import created "Jorge Gaitan" from a commit before we knew it was the user.
        let dup = people.resolve_git_author(UID, "Jorge Gaitan", "jorge@corp.io").await.unwrap();
        people.link_self_email(UID, "jorge@corp.io", "Jorge").await.unwrap();

        let me = people.get_self(UID).await.unwrap().unwrap();
        assert!(me.emails.contains(&"jorge@corp.io".to_string()));
        assert!(people.get(UID, &dup).await.unwrap().is_none(), "duplicate merged into the user");
        assert_eq!(people.resolve_git_author(UID, "whatever", "jorge@corp.io").await.unwrap(), me.id);
    }

    #[tokio::test]
    async fn maintains_must_start_at_a_person() {
        let (_d, people, knowledge) = stores().await;
        let ana = people.resolve_author(UID, "Ana", "x").await.unwrap();
        let a = knowledge.create_node(decision("A", None)).await.unwrap();
        let b = knowledge.create_node(decision("B", None)).await.unwrap();
        assert!(knowledge.create_link(&a.id, &b.id, RelationType::Maintains, None).await.is_err());
        knowledge.create_link(&ana, &b.id, RelationType::Maintains, None).await.unwrap();
    }
}
