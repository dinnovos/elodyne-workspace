// Text files a person drops into a project's `documents` folder (a meeting's minutes, a note, an email):
// checked, turned into UTF-8 and copied there, so Claude can read them and the memory can point back.
//
// This is the one place where Elodyne writes into a folder of the person's, so it is strict:
// - Only text is taken: `.md`, `.markdown` and `.txt`, and the bytes must really be text (UTF-8, or UTF-16
//   with its byte order mark); a binary renamed to `.txt` is refused, never kept.
// - The name is made here from what the client sent: one path component, no separators, no `..`, no
//   characters a shell or Windows would act on, no reserved Windows names, a bounded length.
// - It never overwrites: a name that is taken gets `-2`, `-3`... and the file is created exclusively, so two
//   drops at the same moment end up as two files.
// - The destination is the folder itself (no sub-folders), checked to resolve inside it.
// - What is written is the decoded UTF-8 text, with the byte order mark gone, so that is what the hash covers.
// - Size comes from `ELODYNE_MAX_SOURCE_BYTES`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::attachments::positive_from_env;

pub const MAX_BYTES_VAR: &str = "ELODYNE_MAX_SOURCE_BYTES";
const DEFAULT_MAX_BYTES: usize = 2 * 1024 * 1024;
/// Longest stem of a saved name, in characters.
const MAX_STEM_CHARS: usize = 80;
/// Names tried before giving up on finding a free one.
const MAX_NAME_TRIES: usize = 1_000;
const FALLBACK_STEM: &str = "source";
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
const UTF16_LE_BOM: [u8; 2] = [0xFF, 0xFE];
const UTF16_BE_BOM: [u8; 2] = [0xFE, 0xFF];
/// Names Windows keeps for devices, whatever their extension.
pub(crate) const RESERVED_WINDOWS: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1",
    "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Debug)]
pub enum SourceError {
    Empty,
    TooLarge { max: usize },
    /// The name does not end in `.md`, `.markdown` or `.txt`.
    UnsupportedKind,
    /// The bytes are not text Claude can read (binary, or not UTF-8 / UTF-16).
    NotText,
    /// The folder does not exist or is not a folder.
    FolderMissing,
    /// Every name tried was taken.
    NoFreeName,
    Io(std::io::Error),
}

impl std::fmt::Display for SourceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty => write!(f, "el archivo está vacío"),
            Self::TooLarge { max } => write!(f, "el archivo pesa más de {} MB", max.div_ceil(1024 * 1024)),
            Self::UnsupportedKind => write!(f, "solo se aceptan archivos .md, .markdown y .txt"),
            Self::NotText => write!(f, "el archivo no es texto legible: guárdalo como UTF-8"),
            Self::FolderMissing => write!(f, "la carpeta no existe o no es una carpeta"),
            Self::NoFreeName => write!(f, "no se encontró un nombre libre en la carpeta"),
            Self::Io(_) => write!(f, "internal error"),
        }
    }
}

impl From<std::io::Error> for SourceError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

/// A file taken, checked and decoded, not yet written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedSource {
    /// The name it will be saved under (first choice, before any `-2`).
    pub name: String,
    pub text: String,
    /// SHA-256 of `text` as UTF-8, in hex.
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedSource {
    /// Where it was written: the folder as given, joined with `name`.
    pub path: PathBuf,
    /// The name it ended up with inside the folder.
    pub name: String,
    pub text: String,
    pub hash: String,
    pub bytes: usize,
}

#[derive(Debug, Clone)]
pub struct Sources {
    max_bytes: usize,
    /// Held from "is this text already a source?" until the new one is saved, so two uploads of the same text
    /// that arrive together cannot both pass the check.
    intake_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Sources {
    pub fn from_env() -> Self {
        Self::new(positive_from_env(MAX_BYTES_VAR, DEFAULT_MAX_BYTES))
    }

    /// `max_bytes` is held to what an entity of this kind can store, so a text that was accepted always fits.
    pub fn new(max_bytes: usize) -> Self {
        Self { max_bytes: max_bytes.min(elodyne_memory::MAX_SOURCE_CONTENT_LEN), intake_lock: Arc::new(tokio::sync::Mutex::new(())) }
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    /// One text at a time goes through "check for a duplicate, copy, save". The guard is released on drop.
    pub async fn lock_intake(&self) -> tokio::sync::OwnedMutexGuard<()> {
        Arc::clone(&self.intake_lock).lock_owned().await
    }

    /// Checks `bytes` and the name the client gave it. Touches no disk.
    pub fn prepare(&self, client_name: &str, bytes: &[u8]) -> Result<PreparedSource, SourceError> {
        if bytes.is_empty() {
            return Err(SourceError::Empty);
        }
        if bytes.len() > self.max_bytes {
            return Err(SourceError::TooLarge { max: self.max_bytes });
        }
        let name = safe_name(client_name).ok_or(SourceError::UnsupportedKind)?;
        let text = decode_text(bytes)?;
        if text.trim().is_empty() {
            return Err(SourceError::Empty);
        }
        let hash = hex(&Sha256::digest(text.as_bytes()));
        Ok(PreparedSource { name, text, hash })
    }

    /// Copies a file into `folder` (a project's `documents` folder) and says where it went. Never overwrites.
    pub async fn save(&self, folder: &Path, client_name: &str, bytes: &[u8]) -> Result<SavedSource, SourceError> {
        let prepared = self.prepare(client_name, bytes)?;
        let inside = match tokio::fs::canonicalize(folder).await {
            Ok(path) if tokio::fs::metadata(&path).await.is_ok_and(|m| m.is_dir()) => path,
            _ => return Err(SourceError::FolderMissing),
        };

        let (stem, extension) = split_name(&prepared.name);
        for attempt in 1..=MAX_NAME_TRIES {
            let name = if attempt == 1 { prepared.name.clone() } else { format!("{stem}-{attempt}.{extension}") };
            // The name is one component by construction; this proves the folder agrees.
            if inside.join(&name).parent() != Some(inside.as_path()) {
                return Err(SourceError::Io(std::io::Error::other("a saved name left its folder")));
            }
            let target = inside.join(&name);
            match tokio::fs::OpenOptions::new().write(true).create_new(true).open(&target).await {
                Ok(mut file) => {
                    if let Err(e) = write_all(&mut file, prepared.text.as_bytes()).await {
                        drop(file);
                        let _ = tokio::fs::remove_file(&target).await;
                        return Err(e.into());
                    }
                    return Ok(SavedSource {
                        path: folder.join(&name),
                        name,
                        bytes: prepared.text.len(),
                        text: prepared.text,
                        hash: prepared.hash,
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
        Err(SourceError::NoFreeName)
    }
}

async fn write_all(file: &mut tokio::fs::File, bytes: &[u8]) -> std::io::Result<()> {
    file.write_all(bytes).await?;
    file.flush().await?;
    file.sync_all().await
}

pub(crate) fn hex(digest: &[u8]) -> String {
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn split_name(name: &str) -> (&str, &str) {
    name.rsplit_once('.').unwrap_or((name, "md"))
}

/// The name a file is saved under, made from what the client sent, or `None` when it is not a text kind
/// this accepts. One component, lowercase extension (`.markdown` becomes `.md`), a stem of letters, digits,
/// `-` and `_`.
pub fn safe_name(client_name: &str) -> Option<String> {
    // Only the last component: a client may send a whole path, with either separator.
    let last = client_name.rsplit(['/', '\\']).next().unwrap_or("");
    let (stem, extension) = last.rsplit_once('.')?;
    let extension = match extension.to_ascii_lowercase().as_str() {
        "md" | "markdown" => "md",
        "txt" => "txt",
        _ => return None,
    };

    let mut clean = String::new();
    let mut pending_dash = false;
    for ch in stem.chars() {
        if ch.is_alphanumeric() || ch == '_' {
            if pending_dash && !clean.is_empty() {
                clean.push('-');
            }
            pending_dash = false;
            clean.push(ch);
        } else {
            pending_dash = true;
        }
        if clean.chars().count() >= MAX_STEM_CHARS {
            break;
        }
    }
    let mut stem: String = clean.trim_matches(['-', '_']).to_string();
    if stem.is_empty() {
        stem = FALLBACK_STEM.to_string();
    }
    if RESERVED_WINDOWS.contains(&stem.to_lowercase().as_str()) {
        stem.insert(0, '_');
    }
    Some(format!("{stem}.{extension}"))
}

/// The text of `bytes`: UTF-8, or UTF-16 when it opens with its byte order mark. Anything else, or text with
/// control characters other than tab and line breaks, is not something to keep.
fn decode_text(bytes: &[u8]) -> Result<String, SourceError> {
    let text = if let Some(rest) = bytes.strip_prefix(&UTF8_BOM) {
        std::str::from_utf8(rest).map_err(|_| SourceError::NotText)?.to_string()
    } else if let Some(rest) = bytes.strip_prefix(&UTF16_LE_BOM) {
        decode_utf16(rest, u16::from_le_bytes)?
    } else if let Some(rest) = bytes.strip_prefix(&UTF16_BE_BOM) {
        decode_utf16(rest, u16::from_be_bytes)?
    } else {
        std::str::from_utf8(bytes).map_err(|_| SourceError::NotText)?.to_string()
    };
    if text.chars().any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r')) {
        return Err(SourceError::NotText);
    }
    Ok(text)
}

fn decode_utf16(bytes: &[u8], unit: fn([u8; 2]) -> u16) -> Result<String, SourceError> {
    if bytes.len() % 2 != 0 {
        return Err(SourceError::NotText);
    }
    let units = bytes.chunks_exact(2).map(|pair| unit([pair[0], pair[1]]));
    char::decode_utf16(units).collect::<Result<String, _>>().map_err(|_| SourceError::NotText)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources() -> Sources {
        Sources::new(1024)
    }

    fn utf16(text: &str, little: bool) -> Vec<u8> {
        let mut out = if little { UTF16_LE_BOM.to_vec() } else { UTF16_BE_BOM.to_vec() };
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if little { unit.to_le_bytes() } else { unit.to_be_bytes() });
        }
        out
    }

    #[test]
    fn a_name_is_one_safe_component_with_a_text_extension() {
        assert_eq!(safe_name("Reunión 10 dic.docx.md").as_deref(), Some("Reunión-10-dic-docx.md"));
        assert_eq!(safe_name("notas.TXT").as_deref(), Some("notas.txt"));
        assert_eq!(safe_name("acta.markdown").as_deref(), Some("acta.md"));
        assert_eq!(safe_name("a  b   c.md").as_deref(), Some("a-b-c.md"));
    }

    #[test]
    fn a_name_cannot_carry_a_path_out_of_the_folder() {
        for sent in ["../../etc/passwd.md", "..\\..\\Windows\\hosts.txt", "/abs/olute.md", "C:\\x\\y.md", "a/b/c.txt"] {
            let name = safe_name(sent).unwrap();
            assert!(!name.contains(['/', '\\']) && !name.starts_with('.'), "{sent} -> {name}");
        }
        assert_eq!(safe_name("..\\..\\notas.txt").as_deref(), Some("notas.txt"));
        // Only the last component is the name: what came before it is not folded into it.
        assert_eq!(safe_name("../../etc/passwd.md").as_deref(), Some("passwd.md"));
        assert_eq!(safe_name("a/b/c.txt").as_deref(), Some("c.txt"));
        assert_eq!(safe_name("C:\\x\\y.md").as_deref(), Some("y.md"));
    }

    #[test]
    fn what_a_shell_or_windows_would_act_on_does_not_survive() {
        let name = safe_name("a$(rm -rf).`x`\"%!;&|<>:*?.md").unwrap();
        assert!(name.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')), "{name}");
        assert_eq!(safe_name("..md"), Some("source.md".into()));
        assert_eq!(safe_name("...txt").as_deref(), Some("source.txt"));
    }

    #[test]
    fn windows_device_names_are_set_apart_and_the_length_is_bounded() {
        assert_eq!(safe_name("CON.txt").as_deref(), Some("_CON.txt"));
        assert_eq!(safe_name("aux.md").as_deref(), Some("_aux.md"));
        assert_eq!(safe_name("Com1.md").as_deref(), Some("_Com1.md"));
        let long = format!("{}.md", "x".repeat(500));
        assert!(safe_name(&long).unwrap().chars().count() <= MAX_STEM_CHARS + 3);
    }

    #[test]
    fn only_text_kinds_are_accepted() {
        for sent in ["reunion.docx", "x.pdf", "x.exe", "x", "x.md.exe", "", ".md.", "notas."] {
            assert_eq!(safe_name(sent), None, "{sent:?}");
        }
    }

    #[test]
    fn text_is_taken_as_utf8_whatever_it_came_in() {
        let s = sources();
        let plain = s.prepare("a.md", "# Acta\nAcordamos algo ñ".as_bytes()).unwrap();
        assert_eq!(plain.text, "# Acta\nAcordamos algo ñ");
        let mut with_bom = UTF8_BOM.to_vec();
        with_bom.extend_from_slice("hola".as_bytes());
        assert_eq!(s.prepare("a.txt", &with_bom).unwrap().text, "hola");
        assert_eq!(s.prepare("a.txt", &utf16("Reunión ñ 😀", true)).unwrap().text, "Reunión ñ 😀");
        assert_eq!(s.prepare("a.txt", &utf16("Reunión ñ 😀", false)).unwrap().text, "Reunión ñ 😀");
    }

    #[test]
    fn the_same_text_has_the_same_hash_in_any_encoding() {
        let s = sources();
        let utf8 = s.prepare("a.md", "Reunión".as_bytes()).unwrap();
        let wide = s.prepare("b.txt", &utf16("Reunión", true)).unwrap();
        assert_eq!(utf8.hash, wide.hash);
        assert_ne!(utf8.hash, s.prepare("c.md", "otra".as_bytes()).unwrap().hash);
    }

    #[test]
    fn what_is_not_readable_text_is_refused_whatever_its_name() {
        let s = sources();
        for bytes in [&b"MZ\x90\x00\x03\x00\x00\x00"[..], b"PK\x03\x04\x14\x00\x06\x00", &[0x89, b'P', b'N', b'G', 0x00, 0x1a], b"a\x00b"] {
            assert!(matches!(s.prepare("x.txt", bytes), Err(SourceError::NotText)), "{bytes:?}");
        }
        // Windows-1252 "ñ" is not valid UTF-8.
        assert!(matches!(s.prepare("x.txt", b"Reuni\xF3n"), Err(SourceError::NotText)));
        // Odd UTF-16, and a lone surrogate.
        assert!(matches!(s.prepare("x.txt", &[0xFF, 0xFE, 0x41]), Err(SourceError::NotText)));
        assert!(matches!(s.prepare("x.txt", &[0xFF, 0xFE, 0x00, 0xD8]), Err(SourceError::NotText)));
        // Escape sequences and other controls.
        assert!(matches!(s.prepare("x.txt", b"hola \x1b[31m"), Err(SourceError::NotText)));
        assert!(s.prepare("x.txt", b"con\ttab\r\ny saltos").is_ok());
    }

    #[test]
    fn empty_blank_and_too_large_files_are_refused() {
        let s = sources();
        assert!(matches!(s.prepare("x.md", b""), Err(SourceError::Empty)));
        assert!(matches!(s.prepare("x.md", b"  \n\t \r\n"), Err(SourceError::Empty)));
        assert!(matches!(s.prepare("x.md", &vec![b'a'; 1025]), Err(SourceError::TooLarge { max: 1024 })));
        assert_eq!(Sources::new(usize::MAX).max_bytes(), elodyne_memory::MAX_SOURCE_CONTENT_LEN, "a setting above what an entity stores is held to it");
        assert!(s.prepare("x.md", &vec![b'a'; 1024]).is_ok());
        assert!(matches!(s.prepare("x.docx", b"texto"), Err(SourceError::UnsupportedKind)));
    }

    #[tokio::test]
    async fn a_file_is_written_decoded_inside_the_folder_with_its_hash() {
        let dir = tempfile::tempdir().unwrap();
        let saved = sources().save(dir.path(), "Reunión.txt", &utf16("hola ñ", true)).await.unwrap();
        assert_eq!(saved.name, "Reunión.txt");
        assert_eq!(saved.path, dir.path().join("Reunión.txt"));
        assert_eq!(std::fs::read(&saved.path).unwrap(), "hola ñ".as_bytes());
        assert_eq!(saved.bytes, "hola ñ".len());
        assert_eq!(saved.hash, sources().prepare("x.txt", "hola ñ".as_bytes()).unwrap().hash);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "nothing else was left behind");
    }

    #[tokio::test]
    async fn a_taken_name_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("acta.md"), "lo que ya había").unwrap();
        let s = sources();
        let first = s.save(dir.path(), "acta.md", b"uno").await.unwrap();
        let second = s.save(dir.path(), "acta.md", b"dos").await.unwrap();
        assert_eq!((first.name.as_str(), second.name.as_str()), ("acta-2.md", "acta-3.md"));
        assert_eq!(std::fs::read_to_string(dir.path().join("acta.md")).unwrap(), "lo que ya había");
        assert_eq!(std::fs::read_to_string(dir.path().join("acta-2.md")).unwrap(), "uno");
        assert_eq!(std::fs::read_to_string(dir.path().join("acta-3.md")).unwrap(), "dos");
    }

    #[tokio::test]
    async fn drops_at_the_same_moment_all_survive() {
        let dir = tempfile::tempdir().unwrap();
        let s = sources();
        let mut tasks = Vec::new();
        for i in 0..16 {
            let (s, folder) = (s.clone(), dir.path().to_path_buf());
            tasks.push(tokio::spawn(async move { s.save(&folder, "acta.md", format!("texto {i}").as_bytes()).await.unwrap().name }));
        }
        let mut names = Vec::new();
        for task in tasks {
            names.push(task.await.unwrap());
        }
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 16);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 16);
    }

    #[tokio::test]
    async fn a_hostile_name_stays_in_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("docs");
        std::fs::create_dir(&folder).unwrap();
        let saved = sources().save(&folder, "..\\..\\..\\fuera.md", b"x").await.unwrap();
        assert_eq!(saved.path.parent().unwrap(), folder);
        assert!(!dir.path().join("fuera.md").exists());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn a_refused_file_leaves_nothing_and_a_missing_folder_is_said() {
        let dir = tempfile::tempdir().unwrap();
        let s = sources();
        assert!(matches!(s.save(dir.path(), "x.txt", b"MZ\x00\x01").await, Err(SourceError::NotText)));
        assert!(matches!(s.save(dir.path(), "x.pdf", b"texto").await, Err(SourceError::UnsupportedKind)));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        let nothing = dir.path().join("no-existe");
        assert!(matches!(s.save(&nothing, "x.md", b"texto").await, Err(SourceError::FolderMissing)));
        assert!(!nothing.exists(), "a missing folder is not created");
        // A file where a folder was expected.
        let file = dir.path().join("archivo.md");
        std::fs::write(&file, "x").unwrap();
        assert!(matches!(s.save(&file, "y.md", b"texto").await, Err(SourceError::FolderMissing)));
    }
}
