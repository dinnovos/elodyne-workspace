//! Reading a file of a project's folders, for the Agente widget's viewer, and saving one by hand.
//!
//! The request names a folder of the project (its id) and a path *inside* it, never a path of the machine: an
//! absolute path, a `..`, a drive, a network path, a Windows device name and an NTFS stream are refused before
//! anything is opened, and the file is then resolved with links followed and must still be inside the folder.
//! Only types the viewer can show are served (Markdown and text, source files from a fixed list, pictures, PDF) and each is checked by what it
//! holds, not by its name. Also here: the explorer's listing of one folder (`list_dir`), under the same path rules.
//!
//! The one write: `save` replaces the text of a file that already exists, only when the person asks, and only if
//! the file is still what they opened (its hash). It is written whole or not at all (a temporary file beside it,
//! then a rename), and nothing here can create, delete, rename or write any other kind of file.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

use crate::attachments::{positive_from_env, ImageKind};
use crate::sources::{hex, RESERVED_WINDOWS};

pub const MAX_BYTES_VAR: &str = "ELODYNE_MAX_FILE_BYTES";
const DEFAULT_MAX_BYTES: usize = 10 * 1024 * 1024;
/// A source file is shown whole in the code editor, which a very large one would freeze: it has its own, lower limit.
pub const MAX_CODE_BYTES_VAR: &str = "ELODYNE_MAX_CODE_BYTES";
const DEFAULT_MAX_CODE_BYTES: usize = 2 * 1024 * 1024;
const MAX_RELATIVE_PATH_CHARS: usize = 1024;
pub const MAX_TREE_ENTRIES_VAR: &str = "ELODYNE_MAX_TREE_ENTRIES";
const DEFAULT_MAX_TREE_ENTRIES: usize = 2_000;
/// A folder is scanned for at most this many times the entries it answers with, so a folder of millions of files
/// cannot hold a request: past it the answer is marked as cut.
const TREE_SCAN_FACTOR: usize = 10;
/// A name search answers with at most this many hits, reads at most this many folders and goes at most this deep,
/// so a huge or looping folder cannot hold a request: past any of them the answer is marked as cut.
pub const SEARCH_MAX_HITS: usize = 100;
const SEARCH_MAX_FOLDERS: usize = 5_000;
const SEARCH_MAX_DEPTH: usize = 16;
/// Entries listed in all (before filtering by name) and the time a search may take before it answers with what it has.
const SEARCH_MAX_ENTRIES: usize = 100_000;
const SEARCH_MAX_DURATION: std::time::Duration = std::time::Duration::from_secs(3);
/// Hits gathered before ranking, as a multiple of what is answered, so a very common word stops the walk early.
const SEARCH_HIT_POOL_FACTOR: usize = 5;
/// The longest text a name search takes.
pub const SEARCH_MAX_QUERY_CHARS: usize = 200;
/// Generated or vendored folders the tree never lists, at any depth (a folder whose name starts with a dot is hidden too).
const TREE_HIDDEN_DIRS: [&str; 6] = ["node_modules", "target", "dist", "bin", "obj", "__pycache__"];
/// `FILE_ATTRIBUTE_REPARSE_POINT`: a Windows link or junction, which `is_symlink` does not always say.
#[cfg(windows)]
const WINDOWS_REPARSE_POINT: u32 = 0x400;
const TEXT_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];
/// Source and configuration files shown as plain text in the code editor (read only). A list of what is known to be
/// text, never "whatever is not binary": a secret (`.env`, a key, a certificate) is not on it, so it is not served.
const CODE_EXTENSIONS: &[&str] = &[
    "cs", "csx", "razor", "cshtml", "csproj", "vbproj", "fsproj", "props", "targets", "sln", "slnx", "config", "resx", "xaml",
    "rs", "toml", "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "jsonc", "yml", "yaml", "xml", "html", "htm", "css", "scss",
    "less", "sql", "sh", "bash", "ps1", "psm1", "bat", "cmd", "py", "go", "java", "kt", "c", "h", "cpp", "hpp", "php", "rb",
    "swift", "lua", "ini", "gradle", "proto", "graphql", "vue", "svelte", "tf",
];
/// Files with no extension (or only a leading dot) that are text, by their whole name, in lower case.
const CODE_NAMES: &[&str] = &[
    "dockerfile", "makefile", ".gitignore", ".gitattributes", ".dockerignore", ".editorconfig", ".gitmodules", ".gitleaksignore", "license",
];
const IMAGE_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
const PDF_EXTENSION: &str = "pdf";
const PDF_MAGIC: &[u8] = b"%PDF-";
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
/// What cannot be in a name on Windows; `:` also opens a drive or an NTFS stream.
const NOT_IN_A_NAME: [char; 7] = [':', '?', '*', '<', '>', '|', '"'];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileType {
    Text,
    /// Source or configuration text: shown, never saved.
    Code,
    Image,
    Pdf,
}

/// Configuration and script files whose name may say they hold a secret. Source code is not here: `token.cs` is a
/// class, `appsettings.Production.json` is a configuration with connection strings.
const CONFIG_EXTENSIONS: &[&str] = &["json", "jsonc", "yml", "yaml", "xml", "config", "ini", "toml", "tf", "ps1", "psm1", "sh", "bash", "bat", "cmd"];
/// A configuration file with one of these in its name is not served, whatever its extension says.
const SECRET_NAME_MARKS: &[&str] = &[
    "secret", "credential", "password", "passwd", "token", "serviceaccount", "service-account", "service_account", ".production.", ".prod.",
];

/// Whether a configuration file's name says it holds a secret (`secrets.json`, `credentials.yml`, `appsettings.Production.json`).
fn looks_secret(name: &str, extension: &str) -> bool {
    CONFIG_EXTENSIONS.contains(&extension) && SECRET_NAME_MARKS.iter().any(|mark| name.contains(mark))
}

/// What the viewer can show a file as, from its name.
pub fn type_of(path: &Path) -> Option<FileType> {
    let name = path.file_name().and_then(|n| n.to_str()).map(str::to_ascii_lowercase);
    if let Some(name) = &name {
        if CODE_NAMES.contains(&name.as_str()) {
            return Some(FileType::Code);
        }
    }
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    if TEXT_EXTENSIONS.contains(&extension.as_str()) {
        Some(FileType::Text)
    } else if CODE_EXTENSIONS.contains(&extension.as_str()) {
        if name.as_deref().is_some_and(|n| looks_secret(n, &extension)) {
            None
        } else {
            Some(FileType::Code)
        }
    } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        Some(FileType::Image)
    } else if extension == PDF_EXTENSION {
        Some(FileType::Pdf)
    } else {
        None
    }
}

/// Why a file is not served.
#[derive(Debug, PartialEq, Eq)]
pub enum FileProblem {
    /// The path is not a path inside a folder (absolute, `..`, a drive, a device, odd characters).
    BadPath,
    /// It resolves to somewhere outside the folder (a link that leaves it).
    Outside,
    Missing,
    NotAFile,
    UnsupportedKind,
    TooLarge { max: usize },
    /// What is inside does not match what its name says (or it is not UTF-8 text).
    NotReadable,
    /// Only text files are saved, not pictures or PDF.
    NotEditable,
    /// The file is not what was opened: it changed on disk since.
    Changed,
    /// The file is marked read only.
    ReadOnly,
    /// The disk refused the write (details go to the log, never to the caller).
    WriteFailed,
    /// The path names a file where a folder was asked for.
    NotAFolder,
    /// The folder could not be listed (details go to the log, never to the caller).
    FolderUnreadable,
    /// A name search with no text, or with more than `SEARCH_MAX_QUERY_CHARS`.
    BadQuery,
}

impl std::fmt::Display for FileProblem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadPath => write!(f, "esa ruta no es la de un archivo dentro de la carpeta del proyecto"),
            Self::Outside => write!(f, "el archivo está fuera de las carpetas del proyecto"),
            Self::Missing => write!(f, "el archivo ya no está"),
            Self::NotAFile => write!(f, "eso no es un archivo"),
            Self::UnsupportedKind => write!(f, "este tipo de archivo todavía no se puede mostrar"),
            Self::TooLarge { max } => write!(f, "el archivo pesa más de {} MB", max.div_ceil(1024 * 1024)),
            Self::NotReadable => write!(f, "el archivo no se puede leer como lo que dice ser (los textos deben ser UTF-8)"),
            Self::NotEditable => write!(f, "solo se pueden guardar archivos de texto (.md, .markdown, .txt)"),
            Self::Changed => write!(f, "el archivo cambió en el disco desde que lo abriste: no se guardó nada"),
            Self::ReadOnly => write!(f, "el archivo es de solo lectura: no se guardó nada"),
            Self::WriteFailed => write!(f, "no se pudo escribir el archivo (permisos, disco lleno o abierto en otro programa): no se guardó nada"),
            Self::NotAFolder => write!(f, "eso no es una carpeta"),
            Self::FolderUnreadable => write!(f, "no se pudo leer la carpeta (permisos o ya no está)"),
            Self::BadQuery => write!(f, "escribe una parte del nombre (hasta {SEARCH_MAX_QUERY_CHARS} caracteres)"),
        }
    }
}

/// A file ready to send.
#[derive(Debug, PartialEq, Eq)]
pub struct ServedFile {
    pub mime:  &'static str,
    pub bytes: Vec<u8>,
    /// SHA-256 (hex) of the file as it is on disk, which is what a save must say it started from.
    pub hash:  String,
}

/// SHA-256 of a file's bytes, in hex.
pub fn hash_of(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// Whether a text is a hash `hash_of` made.
pub fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Debug, Clone)]
pub struct ProjectFiles {
    max_bytes:        usize,
    max_code_bytes:   usize,
    max_tree_entries: usize,
}

impl ProjectFiles {
    pub fn from_env() -> Self {
        Self {
            max_bytes:        positive_from_env(MAX_BYTES_VAR, DEFAULT_MAX_BYTES),
            max_code_bytes:   positive_from_env(MAX_CODE_BYTES_VAR, DEFAULT_MAX_CODE_BYTES),
            max_tree_entries: positive_from_env(MAX_TREE_ENTRIES_VAR, DEFAULT_MAX_TREE_ENTRIES),
        }
    }

    #[cfg(test)]
    pub fn new(max_bytes: usize) -> Self {
        Self { max_bytes, max_code_bytes: DEFAULT_MAX_CODE_BYTES, max_tree_entries: DEFAULT_MAX_TREE_ENTRIES }
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    /// The most bytes the file at `path` may have to be served: source files have the lower limit.
    pub fn limit_for(&self, path: &Path) -> usize {
        if type_of(path) == Some(FileType::Code) {
            self.max_bytes.min(self.max_code_bytes)
        } else {
            self.max_bytes
        }
    }

    /// Entries one folder of the tree answers with.
    pub fn max_tree_entries(&self) -> usize {
        self.max_tree_entries
    }
}

/// A path inside a folder, as separate clean parts (`/` or `\` between them), or why it is not one.
pub fn clean_relative(raw: &str) -> Result<PathBuf, FileProblem> {
    if raw.is_empty()
        || raw.chars().count() > MAX_RELATIVE_PATH_CHARS
        || raw.chars().any(char::is_control)
        || raw.contains(NOT_IN_A_NAME)
        || raw.starts_with(['/', '\\'])
    {
        return Err(FileProblem::BadPath);
    }
    let mut clean = PathBuf::new();
    for part in raw.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => return Err(FileProblem::BadPath),
            name => {
                // Windows drops a trailing dot or space, so `con.` is `con`.
                let stem = name.split('.').next().unwrap_or("").trim_end().to_lowercase();
                if name.ends_with(['.', ' ']) || RESERVED_WINDOWS.contains(&stem.as_str()) {
                    return Err(FileProblem::BadPath);
                }
                clean.push(name);
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(FileProblem::BadPath);
    }
    Ok(clean)
}

/// The real file at `relative` inside the folder `root`, links followed, if it is still inside it.
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf, FileProblem> {
    let relative = clean_relative(relative)?;
    // The tree never shows a hidden folder (`.vscode`, `node_modules`...), so a file inside one is not read by hand either.
    if relative.parent().is_some_and(|folders| folders.components().any(|part| part.as_os_str().to_str().is_none_or(is_hidden_dir))) {
        return Err(FileProblem::BadPath);
    }
    let root = std::fs::canonicalize(root).map_err(|_| FileProblem::Missing)?;
    let real = std::fs::canonicalize(root.join(relative)).map_err(|_| FileProblem::Missing)?;
    if real.starts_with(&root) {
        Ok(real)
    } else {
        Err(FileProblem::Outside)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TreeKind {
    Dir,
    File,
}

/// One child of a folder, as the explorer's tree shows it. Never carries a path of the machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TreeEntry {
    pub name:     String,
    pub kind:     TreeKind,
    /// Bytes; 0 for a folder.
    pub size:     u64,
    /// The viewer can show its type.
    pub viewable: bool,
    /// The manual save accepts its type.
    pub editable: bool,
}

/// The direct children of a folder, folders first and then names in natural order.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct TreeListing {
    pub entries:   Vec<TreeEntry>,
    /// There were more entries than were listed.
    pub truncated: bool,
}

/// Folders the tree does not show: generated or vendored ones, and any whose name starts with a dot.
fn is_hidden_dir(name: &str) -> bool {
    name.starts_with('.') || TREE_HIDDEN_DIRS.contains(&name.to_ascii_lowercase().as_str())
}

/// Whether the entry is a link of any kind (a Windows junction included), which may lead out of the folder.
fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & WINDOWS_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

/// Compares names the way a person sorts them: ignoring case, and a run of digits by its value (`a2` before `a10`).
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    fn digits(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) -> String {
        let mut run = String::new();
        while let Some(c) = chars.next_if(char::is_ascii_digit) {
            run.push(c);
        }
        run
    }
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            // Same up to case and zeros: the exact text decides, so the order is always the same.
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(p), Some(q)) if p.is_ascii_digit() && q.is_ascii_digit() => {
                let (dx, dy) = (digits(&mut x), digits(&mut y));
                let (tx, ty) = (dx.trim_start_matches('0'), dy.trim_start_matches('0'));
                let order = tx.len().cmp(&ty.len()).then_with(|| tx.cmp(ty));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(p), Some(q)) => {
                x.next();
                y.next();
                let order = p.to_lowercase().cmp(q.to_lowercase());
                if order != Ordering::Equal {
                    return order;
                }
            }
        }
    }
}

/// The folder at `relative` inside `root` (empty or `.` is the root itself), links followed, if it is still inside it.
pub fn resolve_folder(root: &Path, relative: &str) -> Result<PathBuf, FileProblem> {
    let root_real = std::fs::canonicalize(root).map_err(|_| FileProblem::Missing)?;
    let trimmed = relative.trim();
    if trimmed.is_empty() || trimmed == "." {
        return Ok(root_real);
    }
    // The tree never shows a hidden folder, so it does not open one asked for by hand either.
    let clean = clean_relative(relative)?;
    if clean.components().any(|part| part.as_os_str().to_str().is_none_or(is_hidden_dir)) {
        return Err(FileProblem::BadPath);
    }
    resolve(&root_real, relative)
}

/// The direct children of the folder at `relative` inside `root`: at most `max_entries`, no hidden folder, no
/// link that leaves `root`, no name that could not be opened afterwards.
pub fn list_dir(root: &Path, relative: &str, max_entries: usize) -> Result<TreeListing, FileProblem> {
    let root_real = std::fs::canonicalize(root).map_err(|_| FileProblem::Missing)?;
    let folder = resolve_folder(&root_real, relative)?;
    if !std::fs::metadata(&folder).map_err(|_| FileProblem::Missing)?.is_dir() {
        return Err(FileProblem::NotAFolder);
    }
    let reading = std::fs::read_dir(&folder).map_err(|e| {
        tracing::warn!(error = %e, "could not list a folder of the explorer");
        FileProblem::FolderUnreadable
    })?;

    let scan_limit = max_entries.saturating_mul(TREE_SCAN_FACTOR);
    let (mut entries, mut scanned, mut cut) = (Vec::new(), 0usize, false);
    for item in reading {
        scanned += 1;
        if scanned > scan_limit {
            cut = true;
            break;
        }
        let Ok(entry) = item else { continue };
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else { continue };
        // A name `read` would refuse is not offered: the row could not be opened.
        if clean_relative(&name).is_err() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let meta = if is_link(&meta) {
            let Ok(real) = std::fs::canonicalize(entry.path()) else { continue };
            if !real.starts_with(&root_real) {
                continue;
            }
            let Ok(followed) = std::fs::metadata(&real) else { continue };
            followed
        } else {
            meta
        };
        let kind = if meta.is_dir() {
            if is_hidden_dir(&name) {
                continue;
            }
            TreeKind::Dir
        } else if meta.is_file() {
            TreeKind::File
        } else {
            continue;
        };
        let file_type = type_of(Path::new(&name));
        entries.push(TreeEntry {
            kind,
            size: if kind == TreeKind::File { meta.len() } else { 0 },
            viewable: kind == TreeKind::File && file_type.is_some(),
            editable: kind == TreeKind::File && file_type == Some(FileType::Text),
            name,
        });
    }
    entries.sort_by(|a, b| {
        (a.kind == TreeKind::File).cmp(&(b.kind == TreeKind::File)).then_with(|| natural_cmp(&a.name, &b.name))
    });
    let truncated = cut || entries.len() > max_entries;
    entries.truncate(max_entries);
    Ok(TreeListing { entries, truncated })
}

/// A file or folder whose name matched a search; `path` is inside the folder searched, with `/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SearchHit {
    pub path:     String,
    pub name:     String,
    pub kind:     TreeKind,
    pub viewable: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SearchResults {
    pub hits:      Vec<SearchHit>,
    /// There was more than was searched or listed.
    pub truncated: bool,
}

/// The files and folders under `root` whose name contains `needle` (case ignored), breadth first, with the same
/// rules as the tree (nothing hidden, no link that leaves `root`). Names that start with the text come first.
pub fn search_names(root: &Path, needle: &str, max_hits: usize, max_entries: usize) -> Result<SearchResults, FileProblem> {
    let needle = needle.trim().to_lowercase();
    if needle.is_empty() || needle.chars().count() > SEARCH_MAX_QUERY_CHARS {
        return Err(FileProblem::BadQuery);
    }
    let root_real = std::fs::canonicalize(root).map_err(|_| FileProblem::Missing)?;
    let mut queue = std::collections::VecDeque::from([(String::new(), 0usize)]);
    // Folders met through a link are not entered twice, so a link back to a parent cannot loop.
    let mut met = std::collections::HashSet::new();
    let (mut hits, mut folders, mut listed, mut cut) = (Vec::<SearchHit>::new(), 0usize, 0usize, false);
    let started = std::time::Instant::now();
    while let Some((relative, depth)) = queue.pop_front() {
        if folders >= SEARCH_MAX_FOLDERS || listed >= SEARCH_MAX_ENTRIES || started.elapsed() >= SEARCH_MAX_DURATION {
            cut = true;
            break;
        }
        let Ok(real) = resolve_folder(&root_real, &relative) else { continue };
        if !met.insert(real) {
            continue;
        }
        folders += 1;
        // A folder that cannot be read is skipped: the search goes on with the rest.
        let Ok(listing) = list_dir(&root_real, &relative, max_entries) else { continue };
        cut |= listing.truncated;
        listed += listing.entries.len();
        for entry in listing.entries {
            let path = if relative.is_empty() { entry.name.clone() } else { format!("{relative}/{}", entry.name) };
            if entry.name.to_lowercase().contains(&needle) {
                hits.push(SearchHit { path: path.clone(), name: entry.name.clone(), kind: entry.kind, viewable: entry.viewable });
            }
            if entry.kind == TreeKind::Dir {
                if depth + 1 < SEARCH_MAX_DEPTH && queue.len() < SEARCH_MAX_FOLDERS {
                    queue.push_back((path, depth + 1));
                } else {
                    cut = true;
                }
            }
        }
        if hits.len() > max_hits.saturating_mul(SEARCH_HIT_POOL_FACTOR) {
            cut = true;
            break;
        }
    }
    hits.sort_by_cached_key(|hit| {
        (!hit.name.to_lowercase().starts_with(&needle), hit.path.matches('/').count(), hit.path.to_lowercase())
    });
    cut |= hits.len() > max_hits;
    hits.truncate(max_hits);
    Ok(SearchResults { hits, truncated: cut })
}

/// The file at `path` (already resolved), if it is a regular file of a type the viewer shows, small enough,
/// and holds what its name says.
pub async fn read(path: &Path, max_bytes: usize) -> Result<ServedFile, FileProblem> {
    let kind = type_of(path).ok_or(FileProblem::UnsupportedKind)?;
    let described = tokio::fs::symlink_metadata(path).await.map_err(|_| FileProblem::Missing)?;
    if described.file_type().is_symlink() || !described.is_file() {
        return Err(FileProblem::NotAFile);
    }
    if described.len() > max_bytes as u64 {
        return Err(FileProblem::TooLarge { max: max_bytes });
    }
    let file = tokio::fs::File::open(path).await.map_err(|_| FileProblem::Missing)?;
    // One byte past the limit: a file that grew since it was measured is still caught.
    let mut bytes = Vec::new();
    file.take(max_bytes as u64 + 1).read_to_end(&mut bytes).await.map_err(|_| FileProblem::Missing)?;
    if bytes.len() > max_bytes {
        return Err(FileProblem::TooLarge { max: max_bytes });
    }
    let hash = hash_of(&bytes);
    match kind {
        FileType::Text | FileType::Code => {
            let text = bytes.strip_prefix(&UTF8_BOM).unwrap_or(&bytes);
            std::str::from_utf8(text).map_err(|_| FileProblem::NotReadable)?;
            Ok(ServedFile { mime: "text/plain; charset=utf-8", bytes: text.to_vec(), hash })
        }
        FileType::Image => {
            let image = ImageKind::sniff(&bytes).ok_or(FileProblem::NotReadable)?;
            Ok(ServedFile { mime: image.mime(), bytes, hash })
        }
        FileType::Pdf => {
            if bytes.starts_with(PDF_MAGIC) {
                Ok(ServedFile { mime: "application/pdf", bytes, hash })
            } else {
                Err(FileProblem::NotReadable)
            }
        }
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Replaces the text of the existing text file at `real` (already resolved inside a folder) with `text`, if it
/// still hashes to `base`. Answers the hash of what was written. See the module's note for what this never does.
pub fn save(real: &Path, text: &str, base: &str, max_bytes: usize) -> Result<String, FileProblem> {
    save_with(real, text, base, max_bytes, || ())
}

/// `save`, with something that runs after the new text is on disk beside the file and before it takes the
/// file's place (a test changes the file there, as another program could).
fn save_with(real: &Path, text: &str, base: &str, max_bytes: usize, before_swap: impl FnOnce()) -> Result<String, FileProblem> {
    if type_of(real) != Some(FileType::Text) {
        return Err(FileProblem::NotEditable);
    }
    if text.contains('\0') {
        return Err(FileProblem::NotReadable);
    }
    if text.len() > max_bytes {
        return Err(FileProblem::TooLarge { max: max_bytes });
    }
    let described = std::fs::symlink_metadata(real).map_err(|_| FileProblem::Missing)?;
    if described.file_type().is_symlink() || !described.is_file() {
        return Err(FileProblem::NotAFile);
    }
    if described.permissions().readonly() {
        return Err(FileProblem::ReadOnly);
    }
    if described.len() > max_bytes as u64 + UTF8_BOM.len() as u64 {
        return Err(FileProblem::TooLarge { max: max_bytes });
    }
    let current = std::fs::read(real).map_err(|_| FileProblem::Missing)?;
    if hash_of(&current) != base {
        return Err(FileProblem::Changed);
    }
    let mut bytes = Vec::with_capacity(text.len() + UTF8_BOM.len());
    if current.starts_with(&UTF8_BOM) {
        bytes.extend_from_slice(&UTF8_BOM);
    }
    bytes.extend_from_slice(text.as_bytes());

    let folder = real.parent().ok_or(FileProblem::NotAFile)?;
    let temp = folder.join(format!(".elodyne-save-{}-{}.tmp", std::process::id(), TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)));
    let result = write_new(&temp, &bytes)
        .map_err(|e| { tracing::warn!(error = %e, "could not write the temporary file of a save"); FileProblem::WriteFailed })
        .and_then(|()| {
            before_swap();
            // Once more, as late as possible: whatever changed the file meanwhile is not overwritten.
            match std::fs::read(real) {
                Ok(now) if hash_of(&now) == base => Ok(()),
                Ok(_) => Err(FileProblem::Changed),
                Err(_) => Err(FileProblem::Missing),
            }
        })
        .and_then(|()| {
            std::fs::rename(&temp, real)
                .map_err(|e| { tracing::warn!(error = %e, "could not put a saved file in place"); FileProblem::WriteFailed })
        });
    match result {
        Ok(()) => Ok(hash_of(&bytes)),
        Err(problem) => {
            if let Err(e) = std::fs::remove_file(&temp) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(error = %e, "could not remove the temporary file of a save that failed");
                }
            }
            Err(problem)
        }
    }
}

/// Writes `bytes` to a file that must not exist yet, and makes sure they reached the disk.
fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_that_is_not_inside_a_folder_is_refused_before_anything_is_opened() {
        for raw in [
            "", ".", "..", "../x.md", "a/../../x.md", "a/..", "/etc/passwd.md", "\\\\servidor\\recurso\\a.md", "//servidor/recurso/a.md",
            "C:\\x.md", "C:x.md", "c:/x.md", "a/con.md", "NUL", "aux.txt", "a/COM1.md", "lpt9", "con.", "a.md.", "a.md ", "a.md:stream",
            "a/b.md:$DATA", "x\0.md", "a\n.md", "a*.md", "a?.md", "a<b>.md", "a|b.md", "\"a\".md",
        ] {
            assert_eq!(clean_relative(raw), Err(FileProblem::BadPath), "{raw:?}");
        }
        assert_eq!(clean_relative(&"a/".repeat(MAX_RELATIVE_PATH_CHARS)), Err(FileProblem::BadPath), "too long");
    }

    #[test]
    fn a_path_inside_a_folder_is_cleaned_to_its_parts() {
        assert_eq!(clean_relative("a.md"), Ok(PathBuf::from("a.md")));
        assert_eq!(clean_relative("docs\\guia/a.md"), Ok(PathBuf::from("docs").join("guia").join("a.md")));
        assert_eq!(clean_relative("./docs//a.md"), Ok(PathBuf::from("docs").join("a.md")));
        assert!(clean_relative("controles.md").is_ok(), "a name that only starts like a device is fine");
        assert!(clean_relative("notas.v2.md").is_ok());
    }

    fn scratch() -> tempfile::TempDir {
        tempfile::TempDir::new().unwrap()
    }

    #[test]
    fn a_file_inside_the_folder_resolves_and_one_that_is_not_there_is_missing() {
        let dir = scratch();
        std::fs::create_dir_all(dir.path().join("docs")).unwrap();
        std::fs::write(dir.path().join("docs").join("a.md"), "# a").unwrap();
        let real = resolve(dir.path(), "docs/a.md").unwrap();
        assert!(real.starts_with(std::fs::canonicalize(dir.path()).unwrap()) && real.ends_with("a.md"));
        assert_eq!(resolve(dir.path(), "docs/b.md"), Err(FileProblem::Missing));
        assert_eq!(resolve(&dir.path().join("no-hay"), "a.md"), Err(FileProblem::Missing), "the folder itself is gone");
        assert_eq!(resolve(dir.path(), "../a.md"), Err(FileProblem::BadPath));
        // A file inside a folder the tree hides is not read by hand either; a hidden file at the top level is.
        std::fs::create_dir_all(dir.path().join(".vscode")).unwrap();
        std::fs::create_dir_all(dir.path().join("node_modules")).unwrap();
        for hidden in [".vscode/settings.json", "node_modules/x.js", "docs/node_modules/x.js"] {
            assert_eq!(resolve(dir.path(), hidden), Err(FileProblem::BadPath), "{hidden}");
        }
        std::fs::write(dir.path().join(".gitignore"), "x").unwrap();
        assert!(resolve(dir.path(), ".gitignore").is_ok());
    }

    fn link(target: &Path, at: &Path) -> bool {
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(target, at);
        #[cfg(windows)]
        let made = if target.is_dir() { std::os::windows::fs::symlink_dir(target, at) } else { std::os::windows::fs::symlink_file(target, at) };
        made.is_ok()
    }

    #[test]
    fn a_link_that_leaves_the_folder_is_refused_whether_it_points_at_a_file_or_a_folder() {
        let dir = scratch();
        let (root, elsewhere) = (dir.path().join("proyecto"), dir.path().join("fuera"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("secreto.md"), "nadie debe leer esto").unwrap();
        let file_link = link(&elsewhere.join("secreto.md"), &root.join("atajo.md"));
        let folder_link = link(&elsewhere, &root.join("carpeta"));
        if !file_link && !folder_link {
            eprintln!("this machine cannot make links: the case is not exercised");
            return;
        }
        if file_link {
            assert_eq!(resolve(&root, "atajo.md"), Err(FileProblem::Outside));
        }
        if folder_link {
            assert_eq!(resolve(&root, "carpeta/secreto.md"), Err(FileProblem::Outside));
        }
    }

    #[test]
    fn a_link_that_stays_inside_the_folder_is_fine() {
        let dir = scratch();
        std::fs::write(dir.path().join("real.md"), "# real").unwrap();
        if link(&dir.path().join("real.md"), &dir.path().join("alias.md")) {
            assert!(resolve(dir.path(), "alias.md").unwrap().ends_with("real.md"));
        }
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest of an image";

    fn file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[tokio::test]
    async fn text_pictures_and_pdf_are_served_as_what_they_are() {
        let dir = scratch();
        let served = read(&file(dir.path(), "a.md", "# Título ñ".as_bytes()), 1024).await.unwrap();
        assert_eq!((served.mime, served.bytes.as_slice()), ("text/plain; charset=utf-8", "# Título ñ".as_bytes()));
        let with_mark = [&UTF8_BOM[..], b"hola"].concat();
        assert_eq!(read(&file(dir.path(), "b.TXT", &with_mark), 1024).await.unwrap().bytes, b"hola", "the mark is not part of the text");
        assert_eq!(read(&file(dir.path(), "c.png", PNG), 1024).await.unwrap().mime, "image/png");
        assert_eq!(read(&file(dir.path(), "d.pdf", b"%PDF-1.7 ..."), 1024).await.unwrap().mime, "application/pdf");
        assert_eq!(read(&file(dir.path(), "vacio.md", b""), 1024).await.unwrap().bytes, b"", "an empty file is served empty");
    }

    #[test]
    fn source_files_have_a_lower_limit_than_the_rest_and_never_a_higher_one() {
        let files = ProjectFiles::new(10 * 1024 * 1024);
        assert_eq!(files.limit_for(Path::new("a.cs")), 2 * 1024 * 1024);
        assert_eq!(files.limit_for(Path::new("a.md")), 10 * 1024 * 1024);
        assert_eq!(files.limit_for(Path::new("Dockerfile")), 2 * 1024 * 1024);
        assert_eq!(ProjectFiles::new(1024).limit_for(Path::new("a.cs")), 1024);
    }

    #[tokio::test]
    async fn source_files_from_the_list_are_served_as_text_but_never_saved() {
        let dir = scratch();
        for name in ["Program.cs", "main.rs", "App.TSX", "Dockerfile", ".gitignore", "Albi.slnx", "appsettings.json", "q.SQL"] {
            let served = read(&file(dir.path(), name, "// ñ".as_bytes()), 1024).await.unwrap_or_else(|e| panic!("{name}: {e:?}"));
            assert_eq!((served.mime, served.bytes.as_slice()), ("text/plain; charset=utf-8", "// ñ".as_bytes()), "{name}");
            assert_eq!(type_of(Path::new(name)), Some(FileType::Code), "{name}");
        }
        assert_eq!(read(&file(dir.path(), "roto.cs", &[0xFF, 0xFE, 0x00, 0x01]), 1024).await, Err(FileProblem::NotReadable), "it must be UTF-8 text");
        let (cs, base) = opened(dir.path(), "a.cs", b"class A {}");
        assert_eq!(save(&cs, "class B {}", &base, 1024), Err(FileProblem::NotEditable));
        assert_eq!(std::fs::read_to_string(&cs).unwrap(), "class A {}");
    }

    #[tokio::test]
    async fn what_is_not_what_its_name_says_or_not_shown_is_refused() {
        let dir = scratch();
        for secret_or_binary in [".env", ".env.local", "id_rsa", "app.exe", "libreria.dll", "datos.sqlite", "acciones.log", "sin-extension"] {
            assert_eq!(read(&file(dir.path(), secret_or_binary, b"SECRET=1"), 1024).await, Err(FileProblem::UnsupportedKind), "{secret_or_binary}");
        }
        for secret in ["secrets.json", "Credentials.yml", "appsettings.Production.json", "service-account.json", "token.yaml", "deploy-password.sh", "web.prod.config"] {
            assert_eq!(read(&file(dir.path(), secret, b"{}"), 1024).await, Err(FileProblem::UnsupportedKind), "{secret}");
        }
        for fine in ["token.cs", "appsettings.json", "tokenizer.ts", "web.config"] {
            assert!(read(&file(dir.path(), fine, b"{}"), 1024).await.is_ok(), "{fine}");
        }
        assert_eq!(read(&file(dir.path(), "clave.pem", b"-----BEGIN PRIVATE KEY-----"), 1024).await, Err(FileProblem::UnsupportedKind));
        assert_eq!(read(&file(dir.path(), "dibujo.svg", b"<svg onload=alert(1)>"), 1024).await, Err(FileProblem::UnsupportedKind), "svg can run script");
        assert_eq!(read(&file(dir.path(), "mentira.png", b"-----BEGIN PRIVATE KEY-----"), 1024).await, Err(FileProblem::NotReadable));
        assert_eq!(read(&file(dir.path(), "mentira.pdf", b"not a pdf"), 1024).await, Err(FileProblem::NotReadable));
        assert_eq!(read(&file(dir.path(), "binario.md", &[0xFF, 0xFE, 0x00, 0x01]), 1024).await, Err(FileProblem::NotReadable));
        std::fs::create_dir(dir.path().join("carpeta.md")).unwrap();
        assert_eq!(read(&dir.path().join("carpeta.md"), 1024).await, Err(FileProblem::NotAFile));
        assert_eq!(read(&dir.path().join("nada.md"), 1024).await, Err(FileProblem::Missing));
    }

    #[tokio::test]
    async fn a_file_over_the_limit_is_refused_and_the_limit_itself_is_allowed() {
        let dir = scratch();
        let path = file(dir.path(), "grande.md", &[b'a'; 100]);
        assert_eq!(read(&path, 99).await, Err(FileProblem::TooLarge { max: 99 }));
        assert!(read(&path, 100).await.is_ok());
    }

    fn opened(dir: &Path, name: &str, bytes: &[u8]) -> (PathBuf, String) {
        let path = file(dir, name, bytes);
        (path, hash_of(bytes))
    }

    fn leftovers(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.contains(".tmp")).collect()
    }

    #[test]
    fn a_save_writes_exactly_the_text_given_and_answers_the_hash_of_it() {
        let dir = scratch();
        let (path, base) = opened(dir.path(), "a.md", b"viejo");
        let text = "# nuevo\r\nlinea con CRLF\n\nñandú";
        let hash = save(&path, text, &base, 1024).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), text.as_bytes(), "not a byte more or less: the line endings are the editor's");
        assert_eq!(hash, hash_of(text.as_bytes()));
        assert!(leftovers(dir.path()).is_empty());
        assert!(save(&path, "otra vez", &hash, 1024).is_ok(), "the answered hash is what the next save starts from");
    }

    #[test]
    fn a_file_that_began_with_a_mark_keeps_it() {
        let dir = scratch();
        let with_mark = [&UTF8_BOM[..], b"hola"].concat();
        let (path, base) = opened(dir.path(), "a.txt", &with_mark);
        save(&path, "adiós", &base, 1024).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), [&UTF8_BOM[..], "adiós".as_bytes()].concat());
        let (plain, base) = opened(dir.path(), "b.txt", b"hola");
        save(&plain, "adiós", &base, 1024).unwrap();
        assert_eq!(std::fs::read(&plain).unwrap(), "adiós".as_bytes(), "a mark is not added to a file that had none");
    }

    #[test]
    fn a_file_that_changed_since_it_was_opened_is_left_as_it_is() {
        let dir = scratch();
        let (path, base) = opened(dir.path(), "a.md", b"lo que abri");
        std::fs::write(&path, "lo de otro").unwrap();
        assert_eq!(save(&path, "lo mio", &base, 1024), Err(FileProblem::Changed));
        assert_eq!(std::fs::read(&path).unwrap(), b"lo de otro");
        assert!(leftovers(dir.path()).is_empty());
    }

    #[test]
    fn a_change_between_the_check_and_the_swap_is_caught_and_the_other_programs_text_stays() {
        let dir = scratch();
        let (path, base) = opened(dir.path(), "a.md", b"lo que abri");
        let result = save_with(&path, "lo mio", &base, 1024, || std::fs::write(&path, "llego a mitad").unwrap());
        assert_eq!(result, Err(FileProblem::Changed));
        assert_eq!(std::fs::read(&path).unwrap(), b"llego a mitad");
        assert!(leftovers(dir.path()).is_empty(), "the temporary file goes too");
    }

    #[test]
    fn what_cannot_be_saved_is_refused_before_anything_is_written() {
        let dir = scratch();
        let (png, base) = opened(dir.path(), "a.png", PNG);
        assert_eq!(save(&png, "x", &base, 1024), Err(FileProblem::NotEditable));
        let (rs, base) = opened(dir.path(), "a.rs", b"fn main() {}");
        assert_eq!(save(&rs, "x", &base, 1024), Err(FileProblem::NotEditable));
        let (md, base) = opened(dir.path(), "a.md", b"ok");
        assert_eq!(save(&md, "con\0nulo", &base, 1024), Err(FileProblem::NotReadable));
        assert_eq!(save(&md, &"a".repeat(1025), &base, 1024), Err(FileProblem::TooLarge { max: 1024 }));
        assert_eq!(save(&dir.path().join("no-hay.md"), "x", &base, 1024), Err(FileProblem::Missing));
        std::fs::create_dir(dir.path().join("carpeta.md")).unwrap();
        assert_eq!(save(&dir.path().join("carpeta.md"), "x", &base, 1024), Err(FileProblem::NotAFile));
        assert_eq!(std::fs::read(&md).unwrap(), b"ok");
        assert!(!dir.path().join("no-hay.md").exists(), "a save never creates a file");
        assert!(leftovers(dir.path()).is_empty());
    }

    #[test]
    fn a_hash_is_64_lowercase_hex_digits() {
        assert!(is_hash(&hash_of(b"x")));
        for bad in ["", "abc", &"g".repeat(64), &"A".repeat(64), &"a".repeat(65)] {
            assert!(!is_hash(bad), "{bad}");
        }
    }

    fn names(listing: &TreeListing) -> Vec<&str> {
        listing.entries.iter().map(|e| e.name.as_str()).collect()
    }

    #[test]
    fn a_folder_lists_its_direct_children_folders_first_and_in_natural_order() {
        let dir = scratch();
        for folder in ["src", "Docs", "app10", "app2"] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        std::fs::write(dir.path().join("src").join("deep.md"), "x").unwrap();
        for name in ["zeta.md", "Alfa.txt", "nota10.md", "nota2.md", "nota02.md", "main.rs", "foto.png"] {
            file(dir.path(), name, b"x");
        }
        let listing = list_dir(dir.path(), "", 100).unwrap();
        assert_eq!(
            names(&listing),
            ["app2", "app10", "Docs", "src", "Alfa.txt", "foto.png", "main.rs", "nota02.md", "nota2.md", "nota10.md", "zeta.md"],
            "folders first, case ignored, digits by value, and nothing from inside a folder"
        );
        assert!(!listing.truncated);
        let by_name = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap().clone();
        assert_eq!(by_name("src").kind, TreeKind::Dir);
        assert_eq!((by_name("src").size, by_name("src").viewable, by_name("src").editable), (0, false, false));
        assert_eq!((by_name("Alfa.txt").viewable, by_name("Alfa.txt").editable), (true, true));
        assert_eq!((by_name("foto.png").viewable, by_name("foto.png").editable), (true, false));
        assert_eq!((by_name("main.rs").viewable, by_name("main.rs").editable, by_name("main.rs").size), (true, false, 1), "source is shown, not saved");
        assert_eq!(names(&list_dir(dir.path(), "src", 100).unwrap()), ["deep.md"]);
        assert_eq!(list_dir(dir.path(), ".", 100).unwrap(), listing, "a dot is the folder itself");
    }

    #[test]
    fn generated_and_dot_folders_are_not_listed_at_any_depth_nor_opened_by_hand() {
        let dir = scratch();
        for folder in [".git", ".vscode", ".claude", "node_modules", "Target", "dist", "bin", "obj", "__pycache__", "src", "src/.cache", "src/node_modules"] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        file(dir.path(), ".gitignore", b"x");
        file(dir.path(), ".hidden-folder-is-only-for-folders.md", b"x");
        assert_eq!(names(&list_dir(dir.path(), "", 100).unwrap()), ["src", ".gitignore", ".hidden-folder-is-only-for-folders.md"]);
        assert_eq!(names(&list_dir(dir.path(), "src", 100).unwrap()), Vec::<&str>::new());
        for hidden in [".git", ".vscode", "node_modules", "src/.cache", "src/node_modules", "TARGET"] {
            assert_eq!(list_dir(dir.path(), hidden, 100), Err(FileProblem::BadPath), "{hidden}");
        }
    }

    #[test]
    fn a_path_that_is_not_a_folder_inside_the_root_is_refused() {
        let dir = scratch();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        file(dir.path(), "a.md", b"x");
        for bad in ["..", "../x", "src/..", "/etc", "\\\\servidor\\x", "C:\\x", "con", "src/aux", "a:b", "x\0y", "src/", &"a/".repeat(MAX_RELATIVE_PATH_CHARS)] {
            if bad == "src/" {
                assert!(list_dir(dir.path(), bad, 100).is_ok(), "a trailing slash is the same folder");
            } else {
                assert_eq!(list_dir(dir.path(), bad, 100), Err(FileProblem::BadPath), "{bad:?}");
            }
        }
        assert_eq!(list_dir(dir.path(), "no-hay", 100), Err(FileProblem::Missing));
        assert_eq!(list_dir(dir.path(), "a.md", 100), Err(FileProblem::NotAFolder));
        assert_eq!(list_dir(&dir.path().join("no-hay"), "", 100), Err(FileProblem::Missing), "the folder itself is gone");
    }

    #[test]
    fn a_link_leaving_the_root_is_not_listed_nor_opened_and_one_staying_inside_is() {
        let dir = scratch();
        let (root, elsewhere) = (dir.path().join("proyecto"), dir.path().join("fuera"));
        std::fs::create_dir_all(root.join("real")).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        file(&elsewhere, "secreto.md", b"nadie debe verlo");
        file(&root, "ok.md", b"x");
        let leaving_folder = link(&elsewhere, &root.join("sale"));
        let leaving_file = link(&elsewhere.join("secreto.md"), &root.join("sale.md"));
        let staying = link(&root.join("real"), &root.join("queda"));
        if !leaving_folder && !leaving_file && !staying {
            eprintln!("this machine cannot make links: the case is not exercised");
            return;
        }
        let listing = names(&list_dir(&root, "", 100).unwrap()).into_iter().map(str::to_owned).collect::<Vec<_>>();
        assert!(!listing.contains(&"sale".to_string()) && !listing.contains(&"sale.md".to_string()), "{listing:?}");
        if staying {
            assert!(listing.contains(&"queda".to_string()), "{listing:?}");
        }
        if leaving_folder {
            assert!(matches!(list_dir(&root, "sale", 100), Err(FileProblem::Outside)), "asked for by hand");
        }
    }

    #[test]
    fn a_folder_over_the_cap_answers_the_first_entries_and_says_so() {
        let dir = scratch();
        for n in 1..=5 {
            file(dir.path(), &format!("f{n}.md"), b"x");
        }
        let listing = list_dir(dir.path(), "", 3).unwrap();
        assert_eq!((names(&listing), listing.truncated), (vec!["f1.md", "f2.md", "f3.md"], true));
        let exact = list_dir(dir.path(), "", 5).unwrap();
        assert_eq!((exact.entries.len(), exact.truncated), (5, false), "the limit itself is allowed");
        // A folder far past the cap is not read to its end.
        for n in 6..=40 {
            file(dir.path(), &format!("f{n}.md"), b"x");
        }
        let scanned = list_dir(dir.path(), "", 3).unwrap();
        assert!(scanned.truncated && scanned.entries.len() == 3);
    }

    #[test]
    fn a_name_that_could_not_be_opened_afterwards_is_not_offered() {
        let dir = scratch();
        file(dir.path(), "bien.md", b"x");
        // Not creatable on Windows: this only has something to prove where the file system allows the name.
        let odd = dir.path().join("a?b.md");
        if std::fs::write(&odd, b"x").is_ok() {
            assert_eq!(names(&list_dir(dir.path(), "", 100).unwrap()), ["bien.md"]);
        }
    }

    #[test]
    fn names_sort_the_way_a_person_expects() {
        use std::cmp::Ordering::{Equal, Greater, Less};
        assert_eq!(natural_cmp("a2", "a10"), Less);
        assert_eq!(natural_cmp("A", "b"), Less);
        assert_eq!(natural_cmp("b", "A"), Greater);
        assert_eq!(natural_cmp("file", "file1"), Less);
        assert_eq!(natural_cmp("x007", "x7"), Less, "equal by value: the exact text decides, always the same way");
        assert_eq!(natural_cmp("same", "same"), Equal);
        assert_eq!(natural_cmp("a99999999999999999999999", "a100000000000000000000000"), Less, "longer than any integer");
    }
}
