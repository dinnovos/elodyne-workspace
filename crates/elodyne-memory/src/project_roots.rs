// Project roots — the folders a project's knowledge lives in.
//
// A project has at most one `primary` root (its code / working folder: Claude Code, hooks,
// the Claude Code setup, git history) and any number of `documents` roots (documentation
// that lives elsewhere, e.g. a synced drive). Roots are stored on the project node as
// `properties.roots`; `properties.path` stays as an alias of the primary root's path for
// backward compatibility.
//
// This module holds the pure validation rules (no database access) so they can be tested
// in isolation. Elodyne writes into a project's folders in two cases only, both started by the person's hand:
// a text file dropped on the Sources widget is copied into a `documents` root (`elodyne-core/src/sources.rs`), and
// an existing `.md`/`.markdown`/`.txt` file of any root, primary included, is saved from the viewer
// (`elodyne-core/src/project_files.rs`, `save`). Never in the background, never for an agent.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::project_store::normalize_path;

pub const MAX_ROOTS_PER_PROJECT: usize = 20;
pub const MAX_ROOT_ID_LEN: usize = 40;
pub const MAX_ROOT_LABEL_LEN: usize = 120;
pub const MAX_EXCLUDE_PATTERNS: usize = 100;
pub const MAX_EXCLUDE_PATTERN_LEN: usize = 512;

/// Root id given to the primary root created from a project's legacy `path`.
pub const PRIMARY_ROOT_ID: &str = "main";

/// Files whose presence suggests a folder is a code repository, not a documents folder.
const CODE_REPO_MARKERS: &[&str] = &[
    ".git", "Cargo.toml", "package.json", "pyproject.toml", "go.mod", "pom.xml",
    "build.gradle", "composer.json", "Gemfile", "*.sln",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RootRole {
    /// The project's code / working folder. At most one per project.
    Primary,
    /// A folder holding documents only.
    Documents,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRoot {
    /// Short stable slug, unique within the project. Documents and module path globs
    /// reference it, so relabelling or re-pointing the root never breaks them.
    pub id:              String,
    /// Normalized absolute path (`normalize_path`).
    pub path:            String,
    pub label:           String,
    pub role:            RootRole,
    #[serde(default)]
    pub index_documents: bool,
    /// Extra glob patterns Elodyne ignores in this root, on top of its own `.gitignore`.
    #[serde(default)]
    pub exclude:         Vec<String>,
}

/// Input for adding a root. `id` and `label` are derived from the path when omitted.
#[derive(Debug, Clone)]
pub struct NewProjectRoot {
    pub id:              Option<String>,
    pub path:            String,
    pub label:           Option<String>,
    pub role:            RootRole,
    pub index_documents: bool,
    pub exclude:         Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ProjectRootPatch {
    pub path:            Option<String>,
    pub label:           Option<String>,
    pub index_documents: Option<bool>,
    pub exclude:         Option<Vec<String>>,
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/// `[a-z0-9-]{1,MAX_ROOT_ID_LEN}`, not starting or ending with '-'.
pub fn validate_root_id(id: &str) -> Result<(), String> {
    let valid_chars = id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if id.is_empty() || id.len() > MAX_ROOT_ID_LEN || !valid_chars || id.starts_with('-') || id.ends_with('-') {
        return Err(format!(
            "invalid root id '{id}': use 1-{MAX_ROOT_ID_LEN} lowercase letters, digits or '-'"
        ));
    }
    Ok(())
}

/// Derives a root id from a label or path segment: lowercase ASCII slug, never empty.
pub fn slugify_root_id(source: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in source.chars().flat_map(char::to_lowercase) {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= MAX_ROOT_ID_LEN {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() { "root".to_string() } else { slug }
}

/// Makes `base` unique among `taken` by appending `-2`, `-3`, ...
pub fn unique_root_id(base: &str, taken: &[&str]) -> String {
    if !taken.contains(&base) {
        return base.to_string();
    }
    // `taken` has at most MAX_ROOTS_PER_PROJECT ids, so this range always finds a free one.
    (2..=MAX_ROOTS_PER_PROJECT + 2)
        .map(|n| {
            let suffix = format!("-{n}");
            let keep = MAX_ROOT_ID_LEN.saturating_sub(suffix.len()).min(base.len());
            format!("{}{suffix}", &base[..keep])
        })
        .find(|candidate| !taken.contains(&candidate.as_str()))
        .unwrap_or_else(|| base.to_string())
}

pub fn validate_root_label(label: &str) -> Result<(), String> {
    let t = label.trim();
    if t.is_empty() || t.len() > MAX_ROOT_LABEL_LEN {
        return Err(format!("root label must be 1-{MAX_ROOT_LABEL_LEN} characters"));
    }
    Ok(())
}

/// Exclusion globs are relative to the root: no absolute paths, no `..`.
pub fn validate_exclude_patterns(patterns: &[String]) -> Result<(), String> {
    if patterns.len() > MAX_EXCLUDE_PATTERNS {
        return Err(format!("at most {MAX_EXCLUDE_PATTERNS} exclude patterns per root"));
    }
    for p in patterns {
        validate_relative_glob(p).map_err(|e| format!("invalid exclude pattern '{p}': {e}"))?;
    }
    Ok(())
}

/// Shared rules for globs that are relative to a root (exclusions, module paths).
pub fn validate_relative_glob(glob: &str) -> Result<(), String> {
    let g = glob.trim();
    if g.is_empty() || g.len() > MAX_EXCLUDE_PATTERN_LEN {
        return Err(format!("must be 1-{MAX_EXCLUDE_PATTERN_LEN} characters"));
    }
    if g.starts_with('/') || g.starts_with('\\') || looks_like_drive_path(g) {
        return Err("must be relative to the root".into());
    }
    if g.split(['/', '\\']).any(|segment| segment == "..") {
        return Err("must not contain '..'".into());
    }
    globset::Glob::new(g).map_err(|e| e.to_string())?;
    Ok(())
}

fn looks_like_drive_path(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Normalizes a root path and rejects paths that are too broad to index safely: drive
/// roots (`C:`), the filesystem root and the user's home directory itself. `home` is
/// injected so tests don't depend on the environment.
pub fn validate_root_path(raw: &str, home: Option<&str>) -> Result<String, String> {
    let normalized = normalize_path(raw)?;
    let is_absolute = normalized.starts_with('/') || looks_like_drive_path(&normalized);
    if !is_absolute {
        return Err(format!("root path must be absolute: '{normalized}'"));
    }
    if normalized.len() == 2 && looks_like_drive_path(&normalized) {
        return Err(format!("root path cannot be a whole drive: '{normalized}'"));
    }
    if let Some(home) = home.and_then(|h| normalize_path(h).ok()) {
        if home.eq_ignore_ascii_case(&normalized) {
            return Err("root path cannot be your whole home directory — pick a project folder".into());
        }
    }
    Ok(normalized)
}

/// The current user's home directory from the environment, if known.
pub fn home_dir_from_env() -> Option<String> {
    std::env::var("USERPROFILE").ok()
        .or_else(|| std::env::var("HOME").ok())
        .filter(|h| !h.trim().is_empty())
}

/// True when `candidate` equals `base` or is inside it (both normalized, case-insensitive).
pub fn path_contains(base: &str, candidate: &str) -> bool {
    let b = base.to_lowercase();
    let c = candidate.to_lowercase();
    c == b || (c.starts_with(&b) && c.as_bytes().get(b.len()) == Some(&b'/'))
}

/// Validates the whole root list of one project: unique ids, at most one primary root,
/// and no root equal to or nested inside another (that would index files twice).
pub fn validate_root_set(roots: &[ProjectRoot]) -> Result<(), String> {
    if roots.len() > MAX_ROOTS_PER_PROJECT {
        return Err(format!("at most {MAX_ROOTS_PER_PROJECT} folders per project"));
    }
    if roots.iter().filter(|r| r.role == RootRole::Primary).count() > 1 {
        return Err("a project can have only one primary folder (where its code lives)".into());
    }
    for (i, a) in roots.iter().enumerate() {
        validate_root_id(&a.id)?;
        validate_root_label(&a.label)?;
        validate_exclude_patterns(&a.exclude)?;
        for b in &roots[i + 1..] {
            if a.id == b.id {
                return Err(format!("duplicate root id '{}'", a.id));
            }
            if path_contains(&a.path, &b.path) || path_contains(&b.path, &a.path) {
                return Err(format!(
                    "folders '{}' and '{}' overlap — one is inside the other, so files would be indexed twice",
                    a.path, b.path
                ));
            }
        }
    }
    Ok(())
}

/// Non-blocking warnings for a root about to be added or re-pointed. A documents root that
/// looks like a code repository is allowed (wikis are git repos too) but flagged, because
/// code belongs in the primary root or in a project of its own.
pub fn root_warnings(root: &ProjectRoot) -> Vec<String> {
    let mut warnings = Vec::new();
    let path = Path::new(&root.path);
    if !path.is_dir() {
        warnings.push(format!("folder '{}' does not exist or is not reachable right now", root.path));
        return warnings;
    }
    if root.role == RootRole::Documents {
        if let Some(marker) = find_code_marker(path) {
            warnings.push(format!(
                "'{}' looks like a code repository (found {marker}). Code is only handled in the \
                 primary folder — consider making it its own project or the primary folder",
                root.path
            ));
        }
    }
    warnings
}

/// A file or folder in `dir` that says it is a code repository (`.git`, `Cargo.toml`, `package.json`...).
pub fn find_code_marker(dir: &Path) -> Option<String> {
    let entries: Vec<String> = std::fs::read_dir(dir).ok()?
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    CODE_REPO_MARKERS.iter().find_map(|marker| match marker.strip_prefix('*') {
        Some(ext) => entries.iter().find(|name| name.ends_with(ext)).cloned(),
        None => entries.iter().any(|name| name == marker).then(|| (*marker).to_string()),
    })
}

/// Builds the root list stored for a project that only has a legacy `path`.
pub fn primary_root_from_path(path: &str, project_name: &str) -> ProjectRoot {
    ProjectRoot {
        id:              PRIMARY_ROOT_ID.to_string(),
        path:            path.to_string(),
        label:           project_name.trim().chars().take(MAX_ROOT_LABEL_LEN).collect(),
        role:            RootRole::Primary,
        index_documents: false,
        exclude:         Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn root(id: &str, path: &str, role: RootRole) -> ProjectRoot {
        ProjectRoot {
            id: id.into(), path: path.into(), label: id.into(), role,
            index_documents: false, exclude: vec![],
        }
    }

    #[test]
    fn root_ids_are_slugs() {
        assert!(validate_root_id("main").is_ok());
        assert!(validate_root_id("client-docs-2").is_ok());
        for bad in ["", "Main", "with space", "-x", "x-", "a/b", &"a".repeat(MAX_ROOT_ID_LEN + 1)] {
            assert!(validate_root_id(bad).is_err(), "{bad:?} should be rejected");
        }
    }

    #[test]
    fn slugify_produces_valid_ids() {
        assert_eq!(slugify_root_id("Client X — Docs"), "client-x-docs");
        assert_eq!(slugify_root_id("Año 2024"), "a-o-2024");
        assert_eq!(slugify_root_id("***"), "root");
        assert!(validate_root_id(&slugify_root_id(&"word ".repeat(30))).is_ok());
    }

    #[test]
    fn unique_ids_get_suffixes() {
        assert_eq!(unique_root_id("docs", &["main"]), "docs");
        assert_eq!(unique_root_id("docs", &["docs", "docs-2"]), "docs-3");
    }

    #[test]
    fn root_paths_reject_too_broad_locations() {
        assert_eq!(validate_root_path(r"D:\work\client-x\", None).unwrap(), "D:/work/client-x");
        assert!(validate_root_path(r"C:\", None).is_err(), "whole drive");
        assert!(validate_root_path("/", None).is_err(), "filesystem root");
        assert!(validate_root_path("relative/dir", None).is_err(), "relative");
        assert!(validate_root_path(r"C:\Users\ana", Some(r"C:\Users\Ana")).is_err(), "home dir");
        assert!(validate_root_path(r"C:\Users\ana\proj", Some(r"C:\Users\Ana")).is_ok());
    }

    #[test]
    fn relative_globs_are_validated() {
        assert!(validate_relative_glob("src/payments/**").is_ok());
        assert!(validate_relative_glob("**/login*").is_ok());
        for bad in ["", "/abs/**", r"C:\x", "../outside/**", "a/../b", "src/[unclosed"] {
            assert!(validate_relative_glob(bad).is_err(), "{bad:?} should be rejected");
        }
    }

    #[test]
    fn root_set_rejects_overlap_duplicates_and_two_primaries() {
        let ok = vec![
            root("main", "D:/work/x", RootRole::Primary),
            root("docs", "C:/Drive/X", RootRole::Documents),
        ];
        assert!(validate_root_set(&ok).is_ok());

        let nested = vec![
            root("main", "D:/work/x", RootRole::Primary),
            root("docs", "D:/Work/X/docs", RootRole::Documents),
        ];
        assert!(validate_root_set(&nested).unwrap_err().contains("overlap"));

        let siblings_with_shared_prefix = vec![
            root("a", "D:/work/x", RootRole::Documents),
            root("b", "D:/work/x-docs", RootRole::Documents),
        ];
        assert!(validate_root_set(&siblings_with_shared_prefix).is_ok());

        let two_primaries = vec![
            root("a", "D:/a", RootRole::Primary),
            root("b", "D:/b", RootRole::Primary),
        ];
        assert!(validate_root_set(&two_primaries).is_err());

        let dup_ids = vec![root("a", "D:/a", RootRole::Documents), root("a", "D:/b", RootRole::Documents)];
        assert!(validate_root_set(&dup_ids).is_err());
    }

    #[test]
    fn documents_root_that_looks_like_code_is_flagged() {
        let dir = tempfile::TempDir::new().unwrap();
        std::fs::write(dir.path().join("Cargo.toml"), "").unwrap();
        let path = normalize_path(dir.path().to_str().unwrap()).unwrap();

        let docs = root("docs", &path, RootRole::Documents);
        assert_eq!(root_warnings(&docs).len(), 1);

        let primary = root("main", &path, RootRole::Primary);
        assert!(root_warnings(&primary).is_empty(), "code is expected in the primary root");

        let missing = root("gone", "D:/definitely/not/here/elodyne-test", RootRole::Documents);
        assert!(root_warnings(&missing)[0].contains("does not exist"));
    }
}
