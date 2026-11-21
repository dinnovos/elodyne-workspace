// Suggests people who may be the same person under two names — typically the same human
// seen by git with different names or emails ("Jorge" / "jorgegaitanboe").
//
// Pure and conservative: it only SUGGESTS. A wrong merge is hard to undo, so nothing is
// merged without the user's click (the suggestions go to the review inbox).

use serde::Serialize;

use crate::person_store::Person;

/// Shortest normalized text accepted by the prefix and email rules; shorter ones ("ana",
/// "jo") would match unrelated people.
const MIN_MATCH_LEN: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DuplicateCandidate {
    /// Person to keep (`knowledge_node:<uuid>`).
    pub keep_id:  String,
    /// Person that would be merged into `keep_id`.
    pub merge_id: String,
    /// Why they look alike, in words for the user.
    pub reason:   String,
    /// Stable per pair, whatever the order: used to not suggest the same pair twice.
    pub key:      String,
}

/// Lowercase, accents folded, only letters and digits ("Nahiara Orgoñ" → "nahiaraorgon").
fn normalize(text: &str) -> String {
    text.chars()
        .filter_map(|c| {
            let c = match c {
                'á' | 'à' | 'ä' | 'â' | 'Á' | 'À' | 'Ä' | 'Â' => 'a',
                'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
                'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
                'ó' | 'ò' | 'ö' | 'ô' | 'Ó' | 'Ò' | 'Ö' | 'Ô' => 'o',
                'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
                'ñ' | 'Ñ' => 'n',
                other => other,
            };
            c.is_alphanumeric().then(|| c.to_ascii_lowercase())
        })
        .collect()
}

/// Words of a name, normalized ("Ignacio Alvarez Nadeau" → [ignacio, alvarez, nadeau]).
fn tokens(name: &str) -> Vec<String> {
    name.split(|c: char| !c.is_alphanumeric())
        .map(normalize)
        .filter(|t| !t.is_empty())
        .collect()
}

fn email_users(p: &Person) -> Vec<String> {
    p.emails.iter()
        .filter_map(|e| e.split('@').next())
        .map(normalize)
        .filter(|u| u.chars().count() >= MIN_MATCH_LEN)
        .collect()
}

/// Every normalized way a person is known by: name, aliases and email users.
fn handles(p: &Person) -> Vec<String> {
    let mut out: Vec<String> = std::iter::once(p.name.as_str())
        .chain(p.aliases.iter().map(String::as_str))
        .map(normalize)
        .filter(|h| !h.is_empty())
        .collect();
    out.extend(email_users(p));
    out
}

/// Why `a` and `b` look like the same person, if they do.
fn similarity(a: &Person, b: &Person) -> Option<String> {
    // 1. Same name (or alias) once case, accents and punctuation are ignored.
    let names = |p: &Person| -> Vec<String> {
        std::iter::once(p.name.as_str()).chain(p.aliases.iter().map(String::as_str))
            .map(normalize).filter(|n| !n.is_empty()).collect()
    };
    let (na, nb) = (names(a), names(b));
    if na.iter().any(|x| nb.contains(x)) {
        return Some("mismo nombre".into());
    }

    // 2. Same user in the email address, on different domains (jorge.gaitan@a.com / @b.com).
    let (ea, eb) = (email_users(a), email_users(b));
    if let Some(user) = ea.iter().find(|u| eb.contains(u)) {
        return Some(format!("mismo usuario de correo («{user}»)"));
    }

    // 3. One name starts the other ("Jorge" / "jorgegaitanboe", "Joaquin" / "Joaquin Toro").
    for (short, long) in [(&na, &nb), (&nb, &na)] {
        for s in short.iter().filter(|s| s.chars().count() >= MIN_MATCH_LEN) {
            if let Some(l) = long.iter().find(|l| l.len() > s.len() && l.starts_with(s.as_str())) {
                return Some(format!("el nombre «{s}» es el comienzo de «{l}»"));
            }
        }
    }

    // 4. Initial + surname handle: "Ignacio Alvarez" ↔ "ialvarez".
    for (named, other) in [(a, b), (b, a)] {
        let words = tokens(&named.name);
        let Some(first) = words.first().and_then(|w| w.chars().next()) else { continue };
        for surname in words.iter().skip(1).filter(|w| w.chars().count() >= MIN_MATCH_LEN) {
            let pattern = format!("{first}{surname}");
            if handles(other).iter().any(|h| h.contains(&pattern)) {
                return Some(format!("«{}» parece la inicial y el apellido de «{}»", pattern, named.name));
            }
        }
    }
    None
}

/// Which of two people to keep: the user's own person first, then the one set up by hand,
/// then the one with the fuller name, then the one with more emails, then the older.
fn pick_keep<'a>(a: &'a Person, b: &'a Person) -> (&'a Person, &'a Person) {
    // A full name beats a login handle: more words in the name, then more emails.
    let rank = |p: &Person| (p.is_self, !p.auto_created, tokens(&p.name).len(), p.emails.len());
    let a_first = match rank(a).cmp(&rank(b)) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => a.created_at <= b.created_at,
    };
    if a_first { (a, b) } else { (b, a) }
}

pub fn pair_key(a: &str, b: &str) -> String {
    if a <= b { format!("{a}|{b}") } else { format!("{b}|{a}") }
}

/// Pairs of people that may be the same person, most obvious first (same name).
pub fn find_duplicates(people: &[Person]) -> Vec<DuplicateCandidate> {
    let mut out = Vec::new();
    for (i, a) in people.iter().enumerate() {
        for b in &people[i + 1..] {
            let Some(reason) = similarity(a, b) else { continue };
            let (keep, merge) = pick_keep(a, b);
            // Two different "own" people can't both be kept; the merge would be refused.
            if merge.is_self {
                continue;
            }
            out.push(DuplicateCandidate {
                keep_id: keep.id.clone(),
                merge_id: merge.id.clone(),
                reason,
                key: pair_key(&a.id, &b.id),
            });
        }
    }
    out.sort_by_key(|c| usize::from(c.reason != "mismo nombre"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(id: &str, name: &str, emails: &[&str], is_self: bool, auto: bool) -> Person {
        Person {
            id: id.into(), name: name.into(), aliases: vec![],
            emails: emails.iter().map(|e| (*e).to_string()).collect(),
            is_self, auto_created: auto,
            created_at: "2026-01-01T00:00:00Z".into(), updated_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    fn pairs(people: &[Person]) -> Vec<(String, String)> {
        find_duplicates(people).into_iter().map(|c| (c.keep_id, c.merge_id)).collect()
    }

    #[test]
    fn finds_the_duplicates_seen_in_a_real_repo_and_keeps_the_user() {
        let people = vec![
            person("jorge", "Jorge", &["pycodeve@gmail.com"], true, false),
            person("jgb", "jorgegaitanboe", &["jorge.gaitan@boenetwork.com"], false, true),
            person("ignacio", "Ignacio Alvarez Nadeau", &["ignacio.alvarez@desintegra.com"], false, true),
            person("boenet", "boenet-ialvarez", &["ignacio.alvarez@boe.network"], false, true),
            person("joaquin", "Joaquin Toro", &["joaquin.toro@boe.network"], false, true),
            person("nahiara", "Nahiara Orgoñ", &["norgon@desarrollosnea.com"], false, true),
            person("claude", "Claude", &["noreply@anthropic.com"], false, true),
        ];
        let found = pairs(&people);
        assert!(found.contains(&("jorge".into(), "jgb".into())), "own person is kept: {found:?}");
        assert_eq!(found.iter().filter(|(k, m)| [k, m].contains(&&"ignacio".to_string())).count(), 1);
        assert!(found.contains(&("ignacio".into(), "boenet".into())), "the full name is kept over the handle: {found:?}");
        assert!(!found.iter().any(|(k, m)| [k, m].contains(&&"joaquin".to_string())));
        assert!(!found.iter().any(|(k, m)| [k, m].contains(&&"claude".to_string())));
        assert!(!found.iter().any(|(k, m)| [k, m].contains(&&"nahiara".to_string())));
    }

    #[test]
    fn same_name_ignores_case_accents_and_punctuation() {
        let people = vec![
            person("a", "Nahiara Orgoñ", &[], false, true),
            person("b", "nahiara  orgon", &[], false, true),
        ];
        let found = find_duplicates(&people);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].reason, "mismo nombre");
    }

    #[test]
    fn short_names_do_not_match_by_accident() {
        let people = vec![
            person("a", "Ana", &["ana@x.io"], false, true),
            person("b", "Anabel Ruiz", &["anabel@y.io"], false, true),
            person("c", "Jo", &[], false, true),
            person("d", "Joel", &[], false, true),
        ];
        assert!(find_duplicates(&people).is_empty());
    }

    #[test]
    fn the_hand_made_person_is_kept_over_an_auto_created_one() {
        let people = vec![
            person("auto", "Maria Lopez", &["maria@a.io"], false, true),
            person("manual", "María López", &[], false, false),
        ];
        let found = find_duplicates(&people);
        assert_eq!((found[0].keep_id.as_str(), found[0].merge_id.as_str()), ("manual", "auto"));
    }

    #[test]
    fn the_pair_key_does_not_depend_on_order() {
        assert_eq!(pair_key("a", "b"), pair_key("b", "a"));
    }
}
