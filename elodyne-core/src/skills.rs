// The skills Elodyne gives Claude: step-by-step workflows over the MCP tools.
//
// One copy of each lives in `elodyne-core/skills/<name>/SKILL.md` and is compiled in. It
// reaches Claude two ways, with the same text:
//   - over MCP (Skills extension, MCP 2026-07-28), shown as `elodyne:<name>` — needs an
//     account and session where Claude Code enables MCP skills;
//   - as a local skill in `~/.claude/skills/elodyne-<name>/`, which works everywhere.
// Design: docs/requirements-draft.md §4.5.

use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

pub struct Skill {
    pub name:   &'static str,
    pub source: &'static str,
}

pub const SKILLS: [Skill; 7] = [
    Skill { name: "register-source", source: include_str!("../skills/register-source/SKILL.md") },
    Skill { name: "answer-why",      source: include_str!("../skills/answer-why/SKILL.md") },
    Skill { name: "save-decision",   source: include_str!("../skills/save-decision/SKILL.md") },
    Skill { name: "review-inbox",    source: include_str!("../skills/review-inbox/SKILL.md") },
    Skill { name: "save-pending",    source: include_str!("../skills/save-pending/SKILL.md") },
    Skill { name: "resume-item",     source: include_str!("../skills/resume-item/SKILL.md") },
    Skill { name: "make-diagram",    source: include_str!("../skills/make-diagram/SKILL.md") },
];

/// Prefix of the local copies, so they never collide with the user's own skills.
const LOCAL_PREFIX: &str = "elodyne-";
/// The slash command older versions installed instead of skills.
const LEGACY_COMMAND: &str = ".claude/commands/elodyne.md";

impl Skill {
    pub fn uri(&self) -> String {
        format!("skill://{}/SKILL.md", self.name)
    }

    /// The YAML frontmatter as a JSON object (our files only use `key: value` lines).
    pub fn frontmatter(&self) -> Map<String, Value> {
        let mut out = Map::new();
        let mut lines = self.source.lines();
        if lines.next().map(str::trim) != Some("---") {
            return out;
        }
        for line in lines {
            let line = line.trim_end();
            if line.trim() == "---" {
                break;
            }
            if let Some((key, value)) = line.split_once(':') {
                out.insert(key.trim().to_string(), Value::String(value.trim().to_string()));
            }
        }
        out
    }

    /// `sha256:<hex>` of the bytes served.
    pub fn digest(&self) -> String {
        format!("sha256:{:x}", Sha256::digest(self.source.as_bytes()))
    }

    /// The entry `skills/list` and `skills/get` return for this skill.
    pub fn entry(&self) -> Value {
        json!({
            "uri": self.uri(),
            "frontmatter": self.frontmatter(),
            "resources": [{ "uri": self.uri(), "digest": self.digest(), "size": self.source.len() }],
        })
    }

    pub fn local_name(&self) -> String {
        format!("{LOCAL_PREFIX}{}", self.name)
    }

    /// The text installed locally: the same skill under its local name.
    pub fn local_source(&self) -> String {
        self.source.replacen(&format!("name: {}", self.name), &format!("name: {}", self.local_name()), 1)
    }
}

pub fn by_uri(uri: &str) -> Option<&'static Skill> {
    SKILLS.iter().find(|s| s.uri() == uri)
}

// ---------------------------------------------------------------------------
// Local copies
// ---------------------------------------------------------------------------

fn local_path(home: &Path, skill: &Skill) -> PathBuf {
    home.join(".claude").join("skills").join(skill.local_name()).join("SKILL.md")
}

/// True when every local copy is installed with the current text.
pub fn local_installed(home: &Path) -> bool {
    SKILLS.iter().all(|s| std::fs::read_to_string(local_path(home, s)).is_ok_and(|t| t == s.local_source()))
}

/// Writes (or rewrites) every local copy and removes the slash command older versions left.
/// Only Elodyne's own files are touched.
pub fn install_local(home: &Path) -> Result<(), String> {
    for skill in &SKILLS {
        let path = local_path(home, skill);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        std::fs::write(&path, skill.local_source()).map_err(|e| format!("{}: {e}", path.display()))?;
    }
    let legacy = home.join(LEGACY_COMMAND);
    if legacy.exists() {
        std::fs::remove_file(&legacy).map_err(|e| format!("{}: {e}", legacy.display()))?;
    }
    Ok(())
}

/// Keeps local copies in step with this version: rewrites them when the user installed them
/// before (any of them exists) and they differ. Never installs them on its own.
pub fn refresh_local(home: &Path) {
    let installed_before = SKILLS.iter().any(|s| local_path(home, s).exists());
    if installed_before && !local_installed(home) {
        match install_local(home) {
            Ok(()) => tracing::info!("local Elodyne skills updated"),
            Err(e) => tracing::warn!(error = %e, "could not update the local Elodyne skills"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_skill_is_well_formed() {
        for skill in &SKILLS {
            let fm = skill.frontmatter();
            assert_eq!(fm.get("name").and_then(Value::as_str), Some(skill.name), "name must match the folder");
            let description = fm.get("description").and_then(Value::as_str).unwrap_or("");
            assert!((50..=1024).contains(&description.len()), "{}: description of {} chars", skill.name, description.len());
            assert!(skill.digest().len() == "sha256:".len() + 64);
            assert!(skill.local_source().contains(&format!("name: elodyne-{}", skill.name)));
        }
    }

    #[test]
    fn skills_name_only_existing_tools() {
        let names: Vec<String> = crate::routes::mcp::tools_list_value()["tools"].as_array().unwrap()
            .iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        for skill in &SKILLS {
            for word in skill.source.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
                let tool_like = ["entity_", "review_", "commit_", "project_", "catalog_"].iter().any(|p| word.starts_with(p));
                if tool_like {
                    assert!(names.iter().any(|n| n == word), "{} names a tool that does not exist: {word}", skill.name);
                }
            }
        }
    }

    #[test]
    fn local_copies_install_update_and_replace_the_old_command() {
        let home = tempfile::tempdir().unwrap();
        let legacy = home.path().join(LEGACY_COMMAND);
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, "old").unwrap();

        refresh_local(home.path());
        assert!(!local_installed(home.path()), "never installed without the user asking");

        install_local(home.path()).unwrap();
        assert!(local_installed(home.path()));
        assert!(!legacy.exists(), "the old slash command is gone");

        let first = local_path(home.path(), &SKILLS[0]);
        std::fs::write(&first, "stale").unwrap();
        refresh_local(home.path());
        assert!(local_installed(home.path()), "a stale copy is rewritten");
    }

    #[test]
    fn the_diagram_skill_example_is_a_diagram_the_server_accepts() {
        let skill = SKILLS.iter().find(|s| s.name == "make-diagram").expect("the skill exists");
        let start = skill.source.find("```json").expect("an example") + "```json".len();
        let end = start + skill.source[start..].find("```").expect("the example ends");
        let spec = elodyne_memory::diagram::validate(&skill.source[start..end], &elodyne_memory::DiagramLimits::default());
        assert!(spec.is_ok(), "the example in the skill is refused: {spec:?}");
    }
}
