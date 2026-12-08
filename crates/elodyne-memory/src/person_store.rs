// PersonStore — people and their identities.
//
// A person is an entity of kind `person` with no project (the same person appears across
// projects). How a person is recognised — their emails and their aliases — lives in
// `person_identity`, one row per identity:
//   - an email belongs to exactly one person: it is how a git commit is tied to its author;
//   - an alias may be shared, and then resolving it is ambiguous, never a guess.
// Identities move from one person to another instead of people being merged: moving an email
// back undoes it, and every commit follows because authorship is computed from the email at
// query time, never stored.
//
// Exactly one person per user has `fields.is_self = true`: the Elodyne user.
//
// Design: docs/requirements-draft.md §4.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::entity_store::{
    Confirmation, CreateOutcome, Entity, EntityPatch, EntityStore, NewEntity,
};
use crate::error::MemoryError;
use crate::surreal_db::SurrealDb;

pub const MAX_PERSON_NAME_LEN: usize = 120;
pub const MAX_PERSON_ALIASES: usize = 50;
pub const MAX_PERSON_EMAILS: usize = 20;
pub const MAX_EMAIL_LEN: usize = 254;

/// Author references that always mean the Elodyne user.
const SELF_REFS: &[&str] = &["self", "me", "user"];
/// Name given to the self person when the user profile has none.
pub const DEFAULT_SELF_NAME: &str = "Me";

const PERSON_KIND: &str = "person";
pub const IDENTITY_EMAIL: &str = "email";
pub const IDENTITY_ALIAS: &str = "alias";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Person {
    /// `entity:<uuid>` — the reference other records use.
    pub id:           String,
    pub name:         String,
    pub aliases:      Vec<String>,
    pub emails:       Vec<String>,
    pub is_self:      bool,
    /// Created implicitly from an unknown author (a git email, a name nobody knew).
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

#[derive(Debug, Deserialize)]
struct IdentityRow {
    person: String,
    kind:   String,
    value:  String,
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

fn is_entity_ref(s: &str) -> bool {
    let bare = s.trim().strip_prefix("entity:").unwrap_or(s.trim());
    uuid::Uuid::parse_str(bare).is_ok()
}

pub struct PersonStore {
    db:       SurrealDb,
    entities: EntityStore,
}

impl PersonStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { entities: EntityStore::new(db.clone()), db }
    }

    // ── Assembly ──────────────────────────────────────────────────────────────

    async fn identities(&self, user_id: &str) -> Result<HashMap<String, (Vec<String>, Vec<String>)>, MemoryError> {
        let mut res = self.db
            .query("SELECT person, kind, value, created_at FROM person_identity WHERE user_id = $uid ORDER BY created_at ASC")
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("person identities failed", e))?;
        let rows: Vec<IdentityRow> = res.take(0).map_err(|e| storage("person identities deserialize", e))?;
        let mut by_person: HashMap<String, (Vec<String>, Vec<String>)> = HashMap::new();
        for r in rows {
            let entry = by_person.entry(r.person).or_default();
            if r.kind == IDENTITY_EMAIL { entry.1.push(r.value); } else { entry.0.push(r.value); }
        }
        Ok(by_person)
    }

    fn assemble(entity: Entity, identities: &HashMap<String, (Vec<String>, Vec<String>)>) -> Person {
        let (aliases, emails) = identities.get(&entity.id).cloned().unwrap_or_default();
        Person {
            is_self: entity.fields.get("is_self").and_then(serde_json::Value::as_bool).unwrap_or(false),
            auto_created: entity.fields.get("auto_created").and_then(serde_json::Value::as_bool).unwrap_or(false),
            id: entity.id,
            name: entity.title,
            aliases,
            emails,
            created_at: entity.created_at,
            updated_at: entity.updated_at,
        }
    }

    // ── Queries ───────────────────────────────────────────────────────────────

    pub async fn get(&self, user_id: &str, id: &str) -> Result<Option<Person>, MemoryError> {
        if !is_entity_ref(id) {
            return Ok(None);
        }
        let Some(entity) = self.entities.get(user_id, id).await? else { return Ok(None) };
        if entity.kind != PERSON_KIND || entity.status == "archived" {
            return Ok(None);
        }
        Ok(Some(Self::assemble(entity, &self.identities(user_id).await?)))
    }

    /// Every person of the user, alphabetically.
    pub async fn list(&self, user_id: &str) -> Result<Vec<Person>, MemoryError> {
        let identities = self.identities(user_id).await?;
        let mut people: Vec<Person> = self.entities.list_kind(user_id, PERSON_KIND).await?
            .into_iter()
            .map(|e| Self::assemble(e, &identities))
            .collect();
        people.sort_by_cached_key(|p| p.name.to_lowercase());
        Ok(people)
    }

    /// Email → person, for computing who wrote each commit.
    pub async fn by_email(&self, user_id: &str) -> Result<HashMap<String, Person>, MemoryError> {
        let mut map = HashMap::new();
        for p in self.list(user_id).await? {
            for e in &p.emails {
                map.insert(e.clone(), p.clone());
            }
        }
        Ok(map)
    }

    /// People who take part in a project: they wrote one of its commits, or something of the
    /// project is related to them. Derived on every call, so it can't go stale.
    pub async fn list_for_project(&self, user_id: &str, project_id: &str) -> Result<Vec<Person>, MemoryError> {
        #[derive(Deserialize)]
        struct Email {
            author_email: String,
        }
        let mut res = self.db
            .query(
                "SELECT author_email FROM activity_event WHERE user_id = $uid AND project_id = $pid GROUP BY author_email;
                 SELECT VALUE from_ref FROM entity_relation WHERE user_id = $uid AND project_id = $pid;
                 SELECT VALUE to_ref FROM entity_relation WHERE user_id = $uid AND project_id = $pid;",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .await
            .map_err(|e| storage("person participation failed", e))?;
        let emails: Vec<Email> = res.take(0).map_err(|e| storage("person participation emails", e))?;
        let from: Vec<String> = res.take(1).map_err(|e| storage("person participation relations", e))?;
        let to: Vec<String> = res.take(2).map_err(|e| storage("person participation relations", e))?;
        let emails: HashSet<String> = emails.into_iter().map(|e| e.author_email.to_lowercase()).collect();
        let refs: HashSet<String> = from.into_iter().chain(to).collect();
        Ok(self.list(user_id).await?.into_iter()
            .filter(|p| refs.contains(&p.id) || p.emails.iter().any(|e| emails.contains(e)))
            .collect())
    }

    /// The Elodyne user's own person, if it exists.
    pub async fn get_self(&self, user_id: &str) -> Result<Option<Person>, MemoryError> {
        Ok(self.list(user_id).await?.into_iter().find(|p| p.is_self))
    }

    /// Returns the self person, creating it (named `name`) on first use.
    pub async fn ensure_self(&self, user_id: &str, name: &str) -> Result<Person, MemoryError> {
        if let Some(me) = self.get_self(user_id).await? {
            return Ok(me);
        }
        let name = clean_name(name).unwrap_or_else(|_| DEFAULT_SELF_NAME.to_string());
        self.insert(user_id, &name, &[], &[], true, false).await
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
        let new = NewEntity {
            user_id: user_id.to_string(),
            project_id: None,
            kind: PERSON_KIND.to_string(),
            subtype: None,
            title: name.to_string(),
            summary: String::new(),
            content: None,
            status: None,
            confirmation: Confirmation::Confirmed,
            occurred_at: None,
            origin: json!({}),
            fields: json!({ "is_self": is_self, "auto_created": auto_created }),
            created_by: if auto_created { "auto".into() } else { "user".into() },
            created_by_name: None,
            agent_context: None,
        };
        // Two people may share a name; their identities tell them apart.
        let CreateOutcome::Created(entity) = self.entities.create(new, true).await? else {
            return Err(MemoryError::Storage("person create returned no entity".into()));
        };
        self.write_identities(user_id, &entity.id, aliases, emails).await?;
        self.get(user_id, &entity.id).await?
            .ok_or_else(|| MemoryError::Storage("person create could not be read back".into()))
    }

    /// Replaces all the identities of a person.
    async fn write_identities(&self, user_id: &str, person: &str, aliases: &[String], emails: &[String]) -> Result<(), MemoryError> {
        let rows: Vec<serde_json::Value> = aliases.iter()
            .map(|a| json!({ "kind": IDENTITY_ALIAS, "value": a, "key": a.to_lowercase() }))
            .chain(emails.iter().map(|e| json!({ "kind": IDENTITY_EMAIL, "value": e, "key": e.to_lowercase() })))
            .collect();
        self.db
            .query(
                "DELETE person_identity WHERE user_id = $uid AND person = $person;
                 FOR $r IN $rows {
                    CREATE person_identity SET user_id = $uid, person = $person, kind = $r.kind,
                        value = $r.value, value_key = $r.key, created_at = time::now();
                 };",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("person", person.to_string()))
            .bind(("rows", rows))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("person identities write failed", e))?;
        Ok(())
    }

    /// Fails when one of `emails` already belongs to another person: an email identifies
    /// exactly one person (it is how git authors are matched).
    async fn ensure_emails_free(&self, user_id: &str, emails: &[String], except: Option<&str>) -> Result<(), MemoryError> {
        for p in self.list(user_id).await? {
            if Some(p.id.as_str()) == except {
                continue;
            }
            if let Some(taken) = emails.iter().find(|e| p.emails.contains(e)) {
                return Err(invalid(format!(
                    "email '{taken}' already belongs to '{}' ({}) — move it with the identity tools instead",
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
        self.entities.update(user_id, &current.id, EntityPatch {
            title: Some(name),
            fields: Some(json!({ "auto_created": false })),
            ..Default::default()
        }).await?;
        self.write_identities(user_id, &current.id, &aliases, &emails).await?;
        self.get(user_id, &current.id).await?
            .ok_or_else(|| MemoryError::NotFound(format!("person '{id}'")))
    }

    /// Moves an identity (an email or an alias) to another person. This is how two records
    /// of the same human are reconciled: nothing is deleted, and moving it back undoes it.
    /// The person left without identities is kept unless it was auto-created and nothing
    /// refers to it, in which case it was only a placeholder and goes away.
    pub async fn move_identity(&self, user_id: &str, kind: &str, value: &str, to_person: &str) -> Result<Person, MemoryError> {
        if kind != IDENTITY_EMAIL && kind != IDENTITY_ALIAS {
            return Err(invalid(format!("identity kind must be '{IDENTITY_EMAIL}' or '{IDENTITY_ALIAS}'")));
        }
        let target = self.get(user_id, to_person).await?
            .ok_or_else(|| MemoryError::NotFound(format!("person '{to_person}'")))?;
        let key = value.trim().to_lowercase();
        let people = self.list(user_id).await?;
        let owner = people.iter().find(|p| {
            if kind == IDENTITY_EMAIL { p.emails.contains(&key) } else { p.aliases.iter().any(|a| a.to_lowercase() == key) }
        });
        let Some(owner) = owner else {
            return Err(MemoryError::NotFound(format!("no person has the {kind} '{value}'")));
        };
        if owner.id == target.id {
            return Ok(target);
        }

        let (mut t_aliases, mut t_emails) = (target.aliases.clone(), target.emails.clone());
        let (mut o_aliases, mut o_emails) = (owner.aliases.clone(), owner.emails.clone());
        if kind == IDENTITY_EMAIL {
            o_emails.retain(|e| *e != key);
            t_emails.push(key.clone());
        } else {
            let moved = o_aliases.iter().find(|a| a.to_lowercase() == key).cloned().unwrap_or_else(|| value.trim().to_string());
            o_aliases.retain(|a| a.to_lowercase() != key);
            t_aliases.push(moved);
        }
        self.write_identities(user_id, &owner.id, &clean_aliases(&o_aliases)?, &o_emails).await?;
        self.write_identities(user_id, &target.id, &clean_aliases(&t_aliases)?, &clean_emails(&t_emails)?).await?;

        let owner_is_empty = o_aliases.is_empty() && o_emails.is_empty();
        if owner.auto_created && owner_is_empty && self.entities.relations_of(user_id, &owner.id).await?.is_empty() {
            self.entities.delete(user_id, &owner.id).await?;
        }
        self.get(user_id, &target.id).await?
            .ok_or_else(|| MemoryError::NotFound(format!("person '{to_person}'")))
    }

    // ── Git identities ────────────────────────────────────────────────────────

    /// Maps a git author to a person: by email first; else a person whose name or alias is
    /// exactly the author name (and who has no email yet) gets this email; else a new
    /// `auto_created` person. Unknown commit authors are real collaborators, so they are
    /// created rather than dropped; a wrong match is fixed by moving the email.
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
                self.write_identities(user_id, &one.id, &one.aliases, &emails).await?;
            }
            return Ok(one.id.clone());
        }

        let display = clean_name(name).or_else(|_| clean_name(&email))?;
        Ok(self.insert(user_id, &display, &[], &emails, false, true).await?.id)
    }

    /// The repository's configured `user.email` is the Elodyne user: attach it to the self
    /// person. If an auto-created person holds it (from an earlier import), the email moves
    /// to the self person. A reviewed person holding it is left alone — that is the user's
    /// call.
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
                self.move_identity(user_id, IDENTITY_EMAIL, &email, &me.id).await?;
            }
            Some(_) => {}
            None => {
                let mut all = me.emails.clone();
                all.push(email);
                self.write_identities(user_id, &me.id, &me.aliases, &all).await?;
            }
        }
        Ok(())
    }

    // ── Author resolution ─────────────────────────────────────────────────────

    /// Resolves an author reference to a person id, in order: `self`/`me`/`user` → the
    /// Elodyne user; a person id; an email; a name or alias (case-insensitive). Unknown
    /// references create an `auto_created` person so an attribution is never lost. Two
    /// people sharing a name or alias is an error listing both, never a guess.
    pub async fn resolve_author(&self, user_id: &str, reference: &str, self_name: &str) -> Result<String, MemoryError> {
        if let Some(person) = self.find(user_id, reference, self_name).await? {
            return Ok(person.id);
        }
        let wanted = reference.trim();
        if is_entity_ref(wanted) {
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
        if is_entity_ref(wanted) {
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
    use crate::entity_store::NewRelation;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "u";

    async fn store() -> (TempDir, PersonStore) {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        (dir, PersonStore::new(db))
    }

    fn upsert(name: &str, aliases: &[&str], emails: &[&str]) -> PersonUpsert {
        PersonUpsert {
            id: None,
            name: Some(name.into()),
            aliases: Some(aliases.iter().map(|s| (*s).to_string()).collect()),
            emails: Some(emails.iter().map(|s| (*s).to_string()).collect()),
        }
    }

    #[tokio::test]
    async fn deleting_a_person_takes_its_identities_with_it() {
        let (_d, s) = store().await;
        let ana = s.upsert(UID, upsert("Ana", &["ana"], &["ana@x.com"])).await.unwrap();
        let identities_of = |id: String| {
            let db = s.db.clone();
            async move {
                let rows: Vec<serde_json::Value> = db
                    .query("SELECT kind FROM person_identity WHERE person = $person")
                    .bind(("person", id))
                    .await.unwrap().take(0).unwrap();
                rows.len()
            }
        };
        assert_eq!(identities_of(ana.id.clone()).await, 2, "an alias and an email");
        assert!(s.entities.delete(UID, &ana.id).await.unwrap());
        assert_eq!(identities_of(ana.id.clone()).await, 0, "nothing of her is left behind");
    }

    #[tokio::test]
    async fn self_person_is_created_once() {
        let (_d, s) = store().await;
        let a = s.ensure_self(UID, "Jorge").await.unwrap();
        let b = s.ensure_self(UID, "Someone else").await.unwrap();
        assert_eq!(a.id, b.id);
        assert!(a.is_self && a.id.starts_with("entity:"));
        assert_eq!(s.list(UID).await.unwrap().len(), 1);
        assert_eq!(s.resolve_author(UID, "me", "Jorge").await.unwrap(), a.id);
    }

    #[tokio::test]
    async fn resolution_order_id_email_name_then_auto_create() {
        let (_d, s) = store().await;
        let ana = s.upsert(UID, upsert("Ana Pérez", &["Anita"], &["Ana@X.io"])).await.unwrap();
        assert_eq!(ana.emails, vec!["ana@x.io".to_string()], "emails are lower-cased");

        assert_eq!(s.resolve_author(UID, &ana.id, "Me").await.unwrap(), ana.id);
        assert_eq!(s.resolve_author(UID, "ANA@x.io", "Me").await.unwrap(), ana.id);
        assert_eq!(s.resolve_author(UID, "anita", "Me").await.unwrap(), ana.id);
        assert!(s.find(UID, "Bruno", "Me").await.unwrap().is_none(), "find never creates");

        let bruno = s.resolve_author(UID, "Bruno", "Me").await.unwrap();
        let b = s.get(UID, &bruno).await.unwrap().unwrap();
        assert!(b.auto_created);
        assert!(s.resolve_author(UID, "entity:00000000-0000-0000-0000-000000000000", "Me").await.is_err());
    }

    #[tokio::test]
    async fn shared_alias_is_ambiguous_and_emails_are_unique() {
        let (_d, s) = store().await;
        s.upsert(UID, upsert("Ana Pérez", &["Ana"], &["ana@x.io"])).await.unwrap();
        s.upsert(UID, upsert("Ana Gómez", &["Ana"], &[])).await.unwrap();
        let err = s.find(UID, "ana", "Me").await.unwrap_err().to_string();
        assert!(err.contains("ambiguous"), "{err}");
        let taken = s.upsert(UID, upsert("Impostor", &[], &["ANA@x.io"])).await.unwrap_err().to_string();
        assert!(taken.contains("already belongs"), "{taken}");
        assert!(s.upsert(UID, upsert("Bad", &[], &["not-an-email"])).await.is_err());
    }

    #[tokio::test]
    async fn editing_a_person_replaces_identities_and_marks_it_reviewed() {
        let (_d, s) = store().await;
        let auto = s.resolve_author(UID, "nahi@corp.io", "Me").await.unwrap();
        let edited = s.upsert(UID, PersonUpsert {
            id: Some(auto.clone()), name: Some("Nahiara".into()),
            aliases: Some(vec!["Nahi".into()]), emails: None,
        }).await.unwrap();
        assert_eq!(edited.name, "Nahiara");
        assert_eq!(edited.aliases, vec!["Nahi".to_string()]);
        assert_eq!(edited.emails, vec!["nahi@corp.io".to_string()], "emails kept when not given");
        assert!(!edited.auto_created);
    }

    #[tokio::test]
    async fn git_authors_map_by_email_then_name_then_create() {
        let (_d, s) = store().await;
        let ana = s.upsert(UID, upsert("Ana", &[], &[])).await.unwrap();
        // A person known by name and without an email gets the commit's email.
        assert_eq!(s.resolve_git_author(UID, "Ana", "ana@corp.io").await.unwrap(), ana.id);
        assert_eq!(s.get(UID, &ana.id).await.unwrap().unwrap().emails, vec!["ana@corp.io".to_string()]);
        // Same email again: same person, whatever the name.
        assert_eq!(s.resolve_git_author(UID, "A. P.", "ANA@corp.io").await.unwrap(), ana.id);
        // Unknown author: a new auto-created person.
        let luis = s.resolve_git_author(UID, "Luis", "luis@corp.io").await.unwrap();
        assert!(s.get(UID, &luis).await.unwrap().unwrap().auto_created);
        let map = s.by_email(UID).await.unwrap();
        assert_eq!(map["luis@corp.io"].id, luis);
    }

    #[tokio::test]
    async fn moving_an_email_reconciles_two_records_and_can_be_undone() {
        let (_d, s) = store().await;
        let ana = s.upsert(UID, upsert("Ana", &[], &["ana@x.io"])).await.unwrap();
        let other = s.upsert(UID, upsert("Ana P.", &["Anita"], &["ana.p@corp.io"])).await.unwrap();

        let moved = s.move_identity(UID, IDENTITY_EMAIL, "ana.p@corp.io", &ana.id).await.unwrap();
        assert_eq!(moved.emails, vec!["ana@x.io".to_string(), "ana.p@corp.io".to_string()]);
        let rest = s.get(UID, &other.id).await.unwrap().unwrap();
        assert!(rest.emails.is_empty() && rest.aliases == vec!["Anita".to_string()], "a reviewed person is kept");

        s.move_identity(UID, IDENTITY_EMAIL, "ana.p@corp.io", &other.id).await.unwrap();
        assert_eq!(s.get(UID, &other.id).await.unwrap().unwrap().emails, vec!["ana.p@corp.io".to_string()], "undone");
        assert!(s.move_identity(UID, IDENTITY_EMAIL, "nobody@x.io", &ana.id).await.is_err());
        assert!(s.move_identity(UID, "phone", "1", &ana.id).await.is_err());
    }

    #[tokio::test]
    async fn the_repos_email_becomes_the_users_and_an_empty_placeholder_goes_away() {
        let (_d, s) = store().await;
        let placeholder = s.resolve_git_author(UID, "jorge-laptop", "jorge@corp.io").await.unwrap();
        s.link_self_email(UID, "jorge@corp.io", "Jorge").await.unwrap();
        let me = s.get_self(UID).await.unwrap().unwrap();
        assert_eq!(me.emails, vec!["jorge@corp.io".to_string()]);
        assert!(s.get(UID, &placeholder).await.unwrap().is_none(), "the empty auto-created person is gone");

        // A reviewed person holding the email is the user's decision: left alone.
        let ana = s.upsert(UID, upsert("Ana", &[], &["ana@corp.io"])).await.unwrap();
        s.link_self_email(UID, "ana@corp.io", "Jorge").await.unwrap();
        assert_eq!(s.get(UID, &ana.id).await.unwrap().unwrap().emails, vec!["ana@corp.io".to_string()]);
    }

    #[tokio::test]
    async fn an_auto_created_person_someone_points_at_is_kept_when_it_loses_its_email() {
        let (_d, s) = store().await;
        let me = s.ensure_self(UID, "Jorge").await.unwrap();
        let placeholder = s.resolve_git_author(UID, "jorge-laptop", "jorge@corp.io").await.unwrap();
        let decision = match s.entities.create(NewEntity {
            user_id: UID.into(), project_id: Some("p1".into()), kind: "decision".into(), subtype: None,
            title: "Use weighted score".into(), summary: String::new(), content: None, status: None,
            confirmation: Confirmation::Confirmed, occurred_at: None, origin: json!({}), fields: json!({}),
            created_by: "agent".into(), created_by_name: None, agent_context: None,
        }, false).await.unwrap() {
            CreateOutcome::Created(e) => e,
            CreateOutcome::Similar(_) => unreachable!(),
        };
        s.entities.add_relation(NewRelation {
            user_id: UID.into(), from: decision.id.clone(), to: placeholder.clone(), relation: "decided_by".into(),
            asserted_by: "agent".into(), asserted_by_name: None, confirmation: Confirmation::Confirmed, note: None,
        }).await.unwrap();

        s.move_identity(UID, IDENTITY_EMAIL, "jorge@corp.io", &me.id).await.unwrap();
        assert!(s.get(UID, &placeholder).await.unwrap().is_some(), "a decision points at it: kept for the user to review");
        let people = s.list_for_project(UID, "p1").await.unwrap();
        assert_eq!(people.len(), 1, "taking part through a relation counts");
    }
}
