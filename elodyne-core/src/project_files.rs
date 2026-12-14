//! Reading a file of a project's folders, for the Agente widget's viewer, and saving one by hand.
//!
//! The request names a folder of the project (its id) and a path *inside* it, never a path of the machine: an
//! absolute path, a `..`, a drive, a network path, a Windows device name and an NTFS stream are refused before
//! anything is opened, and the file is then resolved with links followed and must still be inside the folder.
//! Only types the viewer can show are served (Markdown and text, pictures, PDF) and each is checked by what it
//! holds, not by its name. Also here: which of those files a conversation touched, taken from the actions of
//! Elodyne's own copy of it.
//!
//! The one write: `save` replaces the text of a file that already exists, only when the person asks, and only if
//! the file is still what they opened (its hash). It is written whole or not at all (a temporary file beside it,
//! then a rename), and nothing here can create, delete, rename or write any other kind of file.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use elodyne_memory::project_roots::path_contains;
use elodyne_memory::{ProjectRoot, RootRole};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

use crate::attachments::{positive_from_env, ImageKind};
use crate::sources::{hex, RESERVED_WINDOWS};

pub const MAX_BYTES_VAR: &str = "ELODYNE_MAX_FILE_BYTES";
const DEFAULT_MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_RELATIVE_PATH_CHARS: usize = 1024;
/// Files a list of what a conversation touched answers with (the most recent ones).
pub const MAX_TOUCHED_FILES: usize = 200;
const TEXT_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];
const IMAGE_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
const PDF_EXTENSION: &str = "pdf";
const PDF_MAGIC: &[u8] = b"%PDF-";
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
/// What cannot be in a name on Windows; `:` also opens a drive or an NTFS stream.
const NOT_IN_A_NAME: [char; 7] = [':', '?', '*', '<', '>', '|', '"'];
/// Between a tool's name and the file in the copy's action lines.
const ACTION_SEPARATOR: &str = " · ";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileType {
    Text,
    Image,
    Pdf,
}

/// What the viewer can show a file as, from its name.
pub fn type_of(path: &Path) -> Option<FileType> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    if TEXT_EXTENSIONS.contains(&extension.as_str()) {
        Some(FileType::Text)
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
    max_bytes: usize,
}

impl ProjectFiles {
    pub fn from_env() -> Self {
        Self::new(positive_from_env(MAX_BYTES_VAR, DEFAULT_MAX_BYTES))
    }

    pub fn new(max_bytes: usize) -> Self {
        Self { max_bytes }
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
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
    let root = std::fs::canonicalize(root).map_err(|_| FileProblem::Missing)?;
    let real = std::fs::canonicalize(root.join(relative)).map_err(|_| FileProblem::Missing)?;
    if real.starts_with(&root) {
        Ok(real)
    } else {
        Err(FileProblem::Outside)
    }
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
        FileType::Text => {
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

/// What a conversation did to a file; the later ones are the stronger.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    Read,
    Edited,
    Created,
}

/// A file a conversation touched: the project folder it is in and its path inside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TouchedRef {
    pub root:   String,
    /// Relative to the folder, with `/`.
    pub path:   String,
    pub change: Change,
}

fn is_absolute_text(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with('/') || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/')
}

/// The folder and the path inside it of a file as Claude wrote it: an absolute path inside one of the folders,
/// or a relative one (taken from the primary folder, where Claude Code runs). `None` for anything else.
pub fn locate(roots: &[ProjectRoot], raw: &str) -> Option<(String, String)> {
    let unified = raw.trim().replace('\\', "/");
    let (root, relative) = if is_absolute_text(&unified) {
        roots.iter().find_map(|root| {
            let base = root.path.trim_end_matches('/');
            let inside = path_contains(base, &unified) && unified.len() > base.len();
            inside.then(|| unified.get(base.len() + 1..).map(|rest| (root, rest.to_string()))).flatten()
        })?
    } else {
        (roots.iter().find(|r| r.role == RootRole::Primary)?, unified)
    };
    let clean = clean_relative(&relative).ok()?;
    let parts: Vec<_> = clean.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    Some((root.id.clone(), parts.join("/")))
}

fn change_of(tool: &str, created: bool) -> Option<Change> {
    match tool {
        "Read" => Some(Change::Read),
        "Edit" | "MultiEdit" | "NotebookEdit" => Some(Change::Edited),
        // A file written without being read first is taken as new; one it had read, as an edit.
        "Write" => Some(if created { Change::Created } else { Change::Edited }),
        _ => None,
    }
}

/// The files touched, from the action entries of the copy (lines `Tool · path`), the most recently touched first,
/// each once with the strongest thing done to it. Paths outside the project's folders are left out.
pub fn touched<'a>(roots: &[ProjectRoot], actions: impl IntoIterator<Item = &'a str>) -> Vec<TouchedRef> {
    let mut seen: HashMap<(String, String), usize> = HashMap::new();
    let mut found: Vec<(usize, TouchedRef)> = Vec::new();
    let mut clock = 0;
    for line in actions.into_iter().flat_map(str::lines) {
        let Some((tool, file)) = line.split_once(ACTION_SEPARATOR) else { continue };
        let Some((root, path)) = locate(roots, file) else { continue };
        let key = (root.clone(), path.to_lowercase());
        let slot = seen.get(&key).copied();
        let was_read = slot.is_some();
        let Some(change) = change_of(tool.trim(), !was_read) else { continue };
        clock += 1;
        match slot {
            Some(i) => {
                found[i].0 = clock;
                found[i].1.change = found[i].1.change.max(change);
            }
            None => {
                seen.insert(key, found.len());
                found.push((clock, TouchedRef { root, path, change }));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().take(MAX_TOUCHED_FILES).map(|(_, t)| t).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(id: &str, path: &str, role: RootRole) -> ProjectRoot {
        ProjectRoot { id: id.into(), path: path.into(), label: id.into(), role, index_documents: false, exclude: vec![] }
    }

    fn roots() -> Vec<ProjectRoot> {
        vec![root("main", "d:/work/albi", RootRole::Primary), root("docs", "e:/notas", RootRole::Documents)]
    }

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

    #[tokio::test]
    async fn what_is_not_what_its_name_says_or_not_shown_is_refused() {
        let dir = scratch();
        assert_eq!(read(&file(dir.path(), "codigo.rs", b"fn main() {}"), 1024).await, Err(FileProblem::UnsupportedKind));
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

    #[test]
    fn a_path_as_claude_wrote_it_is_placed_in_its_folder_or_dropped() {
        let roots = roots();
        assert_eq!(locate(&roots, r"d:\work\albi\src\Page.md"), Some(("main".into(), "src/Page.md".into())));
        assert_eq!(locate(&roots, "D:/Work/Albi/README.md"), Some(("main".into(), "README.md".into())), "case does not matter on Windows");
        assert_eq!(locate(&roots, "e:/notas/reuniones/lunes.md"), Some(("docs".into(), "reuniones/lunes.md".into())));
        assert_eq!(locate(&roots, "docs/plan.md"), Some(("main".into(), "docs/plan.md".into())), "a relative path is the primary folder's");
        for outside in ["c:/windows/system32/x.md", "d:/work/albi-otro/x.md", "d:/work/albi", "d:/work/albi/../secreto.md", "/etc/passwd", "../x.md", ""] {
            assert_eq!(locate(&roots, outside), None, "{outside}");
        }
    }

    #[test]
    fn what_a_conversation_touched_says_the_strongest_thing_done_to_each_file_newest_first() {
        let roots = roots();
        let actions = [
            "Read · d:\\work\\albi\\a.md\nBash\nWrite · d:/work/albi/nuevo.md",
            "Edit · d:/work/albi/a.md\nRead · d:/work/albi/a.md\nGrep · d:/work/albi/src\nRead · c:/fuera/x.md",
            "Write · d:/work/albi/a.md\nRead · e:/notas/b.md\nWrite · d:/work/albi/../escape.md",
        ];
        let found = touched(&roots, actions);
        let summary: Vec<_> = found.iter().map(|t| (t.root.as_str(), t.path.as_str(), t.change)).collect();
        assert_eq!(summary, [
            ("docs", "b.md", Change::Read),
            ("main", "a.md", Change::Edited), // read, edited, then written over: an edit, never "created"
            ("main", "nuevo.md", Change::Created),
        ]);
    }

    #[test]
    fn a_file_written_and_never_read_is_new_and_the_tools_that_name_a_folder_are_ignored() {
        let roots = roots();
        let found = touched(&roots, ["Write · d:/work/albi/n.md\nEdit · d:/work/albi/n.md\nGlob · d:/work/albi/src\nBash"]);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].change, Change::Created, "edited after being created is still new");
    }

    #[test]
    fn the_list_is_bounded() {
        let roots = roots();
        let lines: Vec<String> = (0..MAX_TOUCHED_FILES + 50).map(|n| format!("Read · d:/work/albi/f{n}.md")).collect();
        let found = touched(&roots, lines.iter().map(String::as_str));
        assert_eq!(found.len(), MAX_TOUCHED_FILES);
        assert_eq!(found[0].path, format!("f{}.md", MAX_TOUCHED_FILES + 49), "the newest are kept");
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
}
