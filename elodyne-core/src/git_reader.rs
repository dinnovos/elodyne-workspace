// Read-only access to a project's git history through the `git` CLI.
//
// Never interferes with the repository:
// - only read commands, except the explicit, user-triggered `fetch` (which updates refs
//   under `.git`, never the working files);
// - `GIT_OPTIONAL_LOCKS=0` so reads never take the index lock a concurrent `git` command of
//   the user might need; `core.fsmonitor` disabled so a repository's config can't make a
//   read run an external program; `GIT_TERMINAL_PROMPT=0` so it never waits for
//   credentials;
// - every command has a timeout and runs without a console window on Windows.
//
// History is scoped to the project folder (`--relative -- .`), so a project that is a
// subfolder of a bigger repository only sees its own commits, with paths relative to it.

use std::path::Path;
use std::time::Duration;

use tokio::process::Command;

const READ_TIMEOUT: Duration = Duration::from_secs(60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(180);
/// Field / record separators in `git log` output (ASCII unit / record separators).
const FIELD: char = '\u{1f}';
const RECORD: char = '\u{1e}';

#[derive(Debug, Clone)]
pub struct GitCommit {
    pub sha:          String,
    pub parents:      usize,
    pub author_name:  String,
    pub author_email: String,
    /// Strict ISO 8601 / RFC 3339.
    pub authored_at:  String,
    pub subject:      String,
    pub body:         String,
    pub files:        Vec<String>,
}

#[derive(Debug, Clone)]
pub struct GitRef {
    /// Short name, e.g. `feat/x` or `origin/feat/x`.
    pub name:         String,
    pub remote:       bool,
    pub sha:          String,
    pub committed_at: String,
    pub author_name:  String,
    pub author_email: String,
    pub subject:      String,
}

fn git(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(root)
        .args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-c", "color.ui=false"])
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        /// Win32 `CREATE_NO_WINDOW`: no console flashes when the desktop app runs git.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

async fn run(root: &Path, args: &[&str], timeout: Duration) -> Result<String, String> {
    let output = tokio::time::timeout(timeout, git(root).args(args).output())
        .await
        .map_err(|_| format!("git {} timed out after {}s", args.first().unwrap_or(&""), timeout.as_secs()))?
        .map_err(|e| format!("cannot run git (is it installed?): {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("git {} failed: {}", args.first().unwrap_or(&""), stderr.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// True when `root` is inside a git working tree.
pub async fn is_repository(root: &Path) -> bool {
    run(root, &["rev-parse", "--is-inside-work-tree"], READ_TIMEOUT)
        .await
        .is_ok_and(|out| out.trim() == "true")
}

/// True when git tracks `relative` (a path inside the repository at `root`). False for files
/// git doesn't know and for folders that are not repositories.
pub async fn is_tracked(root: &Path, relative: &str) -> bool {
    run(root, &["ls-files", "--error-unmatch", "--", relative], READ_TIMEOUT).await.is_ok()
}

/// The `user.email` configured for this repository (local or global config).
pub async fn identity_email(root: &Path) -> Option<String> {
    run(root, &["config", "--get", "user.email"], READ_TIMEOUT).await.ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Commits on every local and remote-tracking branch (stashes and tags excluded) that touch
/// the folder, newest first. `since` is an RFC 3339 / ISO date git understands.
pub async fn read_commits(root: &Path, since: Option<&str>, max_count: usize) -> Result<Vec<GitCommit>, String> {
    let format = format!("--format={RECORD}%H{FIELD}%P{FIELD}%an{FIELD}%ae{FIELD}%aI{FIELD}%s{FIELD}%b{FIELD}");
    let max = format!("--max-count={max_count}");
    let since_arg = since.map(|s| format!("--since={s}"));
    let mut args: Vec<&str> = vec!["log", "--branches", "--remotes", "--relative", "--name-only", "--no-renames", &format, &max];
    if let Some(s) = &since_arg {
        args.push(s);
    }
    args.extend(["--", "."]);
    let out = run(root, &args, READ_TIMEOUT).await?;
    Ok(parse_log(&out))
}

fn parse_log(out: &str) -> Vec<GitCommit> {
    out.split(RECORD)
        .filter(|r| !r.trim().is_empty())
        .filter_map(|record| {
            let fields: Vec<&str> = record.splitn(8, FIELD).collect();
            if fields.len() < 8 {
                return None;
            }
            let files = fields[7]
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(str::to_string)
                .collect();
            Some(GitCommit {
                sha:          fields[0].trim().to_string(),
                parents:      fields[1].split_whitespace().count(),
                author_name:  fields[2].to_string(),
                author_email: fields[3].to_string(),
                authored_at:  fields[4].to_string(),
                subject:      fields[5].to_string(),
                body:         fields[6].trim().to_string(),
                files,
            })
        })
        .collect()
}

/// Local branches and remote-tracking branches (the `HEAD` aliases skipped).
pub async fn read_refs(root: &Path) -> Result<Vec<GitRef>, String> {
    let format = format!(
        "--format=%(refname){FIELD}%(objectname){FIELD}%(committerdate:iso-strict){FIELD}%(authorname){FIELD}%(authoremail){FIELD}%(subject)"
    );
    let out = run(root, &["for-each-ref", &format, "refs/heads", "refs/remotes"], READ_TIMEOUT).await?;
    Ok(out.lines().filter_map(parse_ref).collect())
}

fn parse_ref(line: &str) -> Option<GitRef> {
    let f: Vec<&str> = line.splitn(6, FIELD).collect();
    if f.len() < 6 || f[0].ends_with("/HEAD") {
        return None;
    }
    let (name, remote) = if let Some(n) = f[0].strip_prefix("refs/heads/") {
        (n, false)
    } else {
        (f[0].strip_prefix("refs/remotes/")?, true)
    };
    Some(GitRef {
        name:         name.to_string(),
        remote,
        sha:          f[1].to_string(),
        committed_at: f[2].to_string(),
        author_name:  f[3].to_string(),
        author_email: f[4].trim_matches(|c| c == '<' || c == '>').to_string(),
        subject:      f[5].to_string(),
    })
}

/// Brings remote branches up to date (`git fetch --all`). Only ever run on an explicit user
/// request: it updates refs under `.git`, never the working files.
pub async fn fetch(root: &Path) -> Result<(), String> {
    run(root, &["fetch", "--all", "--quiet"], FETCH_TIMEOUT).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_records_with_multiline_bodies_and_files() {
        let out = format!(
            "{RECORD}abc{FIELD}p1{FIELD}Ana{FIELD}ana@x.io{FIELD}2026-11-20T10:00:00-03:00{FIELD}feat: x{FIELD}line 1\nline 2{FIELD}\n\nsrc/a.rs\nsrc/b.rs\n\
             {RECORD}def{FIELD}p1 p2{FIELD}Bob{FIELD}bob@x.io{FIELD}2026-11-19T10:00:00Z{FIELD}Merge{FIELD}{FIELD}\n"
        );
        let commits = parse_log(&out);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].body, "line 1\nline 2");
        assert_eq!(commits[0].files, vec!["src/a.rs", "src/b.rs"]);
        assert_eq!(commits[0].parents, 1);
        assert_eq!(commits[1].parents, 2, "merge");
        assert!(commits[1].files.is_empty());
    }

    #[test]
    fn parses_refs_and_skips_head_aliases() {
        let line = |r: &str| format!("{r}{FIELD}sha{FIELD}2026-11-20T10:00:00Z{FIELD}Ana{FIELD}<ana@x.io>{FIELD}msg");
        assert!(parse_ref(&line("refs/remotes/origin/HEAD")).is_none());
        let local = parse_ref(&line("refs/heads/feat/x")).unwrap();
        assert_eq!((local.name.as_str(), local.remote), ("feat/x", false));
        assert_eq!(local.author_email, "ana@x.io");
        let remote = parse_ref(&line("refs/remotes/origin/feat/y")).unwrap();
        assert_eq!((remote.name.as_str(), remote.remote), ("origin/feat/y", true));
    }

    /// Runs against a real temporary repository (skipped when git isn't installed).
    #[tokio::test]
    async fn reads_a_real_repository_scoped_to_a_subfolder() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path();
        if run(root, &["init", "-q", "-b", "main"], READ_TIMEOUT).await.is_err() {
            return; // git not available
        }
        for (key, value) in [("user.name", "Ana"), ("user.email", "ana@x.io"), ("commit.gpgsign", "false")] {
            run(root, &["config", key, value], READ_TIMEOUT).await.unwrap();
        }
        std::fs::create_dir_all(root.join("app/src")).unwrap();
        std::fs::write(root.join("app/src/a.rs"), "a").unwrap();
        std::fs::write(root.join("other.txt"), "o").unwrap();
        run(root, &["add", "."], READ_TIMEOUT).await.unwrap();
        run(root, &["commit", "-q", "-m", "first", "-m", "details"], READ_TIMEOUT).await.unwrap();
        std::fs::write(root.join("other.txt"), "changed").unwrap();
        run(root, &["commit", "-q", "-am", "outside the app folder"], READ_TIMEOUT).await.unwrap();

        assert!(is_repository(root).await);
        assert_eq!(identity_email(root).await.as_deref(), Some("ana@x.io"));

        let app = root.join("app");
        let commits = read_commits(&app, None, 100).await.unwrap();
        assert_eq!(commits.len(), 1, "only commits touching the project folder");
        assert_eq!(commits[0].subject, "first");
        assert_eq!(commits[0].body, "details");
        assert_eq!(commits[0].files, vec!["src/a.rs"], "paths relative to the project folder");

        let refs = read_refs(root).await.unwrap();
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].name, "main");
    }
}
