// What a person puts into a terminal so Claude can be pointed at it: a pasted screenshot, saved as a
// file in Elodyne's own folder (never in a project) whose path is then typed at the prompt.
//
// - The kind is decided by the first bytes, never by what the client says it is; SVG (which can
//   carry script) and every other format is refused.
// - The name is made here (`pasted-<hash>.<ext>`): nothing the client sends reaches the file system.
// - A terminal's files live in a folder named by its key (checked: letters, digits, `-`, `_`), are
//   deleted when the terminal closes, and anything older than the time to live is swept at start.
// - Size per file, files per terminal and the time to live come from environment variables.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

pub const MAX_BYTES_VAR: &str = "ELODYNE_MAX_ATTACHMENT_BYTES";
pub const TTL_DAYS_VAR: &str = "ELODYNE_ATTACHMENT_TTL_DAYS";
pub const DIR_VAR: &str = "ELODYNE_ATTACHMENTS_DIR";

const DEFAULT_MAX_BYTES: usize = 10 * 1024 * 1024;
const DEFAULT_TTL_DAYS: u64 = 7;
/// Files one terminal may hold at once: pasting in a loop cannot fill the disk.
const MAX_FILES_PER_TERMINAL: usize = 100;
/// Bytes of the content hash that name a file: enough that two different images never share one.
const NAME_HASH_BYTES: usize = 8;
const SECONDS_PER_DAY: u64 = 86_400;
const PART_SUFFIX: &str = "part";
const NAME_PREFIX: &str = "pasted-";

static NEXT_PART: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Png,
    Jpeg,
    Gif,
    Webp,
}

impl ImageKind {
    /// What the first bytes say the file is.
    pub fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Self::Png)
        } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            Some(Self::Jpeg)
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            Some(Self::Gif)
        } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            Some(Self::Webp)
        } else {
            None
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
        }
    }
}

#[derive(Debug)]
pub enum AttachmentError {
    /// The terminal's key is not the letters, digits, `-` and `_` a key is made of.
    InvalidKey,
    Empty,
    TooLarge { max: usize },
    NotAnImage,
    TooMany { max: usize },
    Io(std::io::Error),
}

impl std::fmt::Display for AttachmentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidKey => write!(f, "that is not a terminal key"),
            Self::Empty => write!(f, "the file is empty"),
            Self::TooLarge { max } => write!(f, "the file is larger than {} MB", max.div_ceil(1024 * 1024)),
            Self::NotAnImage => write!(f, "only PNG, JPEG, GIF and WebP images are accepted"),
            Self::TooMany { max } => write!(f, "this terminal already holds {max} attachments: close it to clear them"),
            Self::Io(_) => write!(f, "internal error"),
        }
    }
}

impl From<std::io::Error> for AttachmentError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

#[derive(Debug)]
pub struct SavedAttachment {
    pub path: PathBuf,
    pub kind: ImageKind,
    pub bytes: usize,
}

#[derive(Debug, Clone)]
pub struct Attachments {
    root: PathBuf,
    max_bytes: usize,
    ttl: Duration,
}

/// A positive number from the environment, or the default (a bad value is said, not ignored).
pub(crate) fn positive_from_env<T: std::str::FromStr + PartialOrd + Default>(name: &str, default: T) -> T {
    match std::env::var(name) {
        Ok(raw) => match raw.trim().parse::<T>() {
            Ok(value) if value > T::default() => value,
            _ => {
                tracing::warn!(var = name, value = %raw, "not a positive number: using the default");
                default
            }
        },
        Err(_) => default,
    }
}

/// The same path with its separators made the platform's own (the data folder may be written with `/`).
fn tidy(path: &Path) -> PathBuf {
    path.components().collect::<PathBuf>()
}

impl Attachments {
    /// Beside the database (`<data folder>/attachments`) unless `ELODYNE_ATTACHMENTS_DIR` says otherwise.
    pub fn from_env(db_path: &Path) -> Self {
        let root = match std::env::var(DIR_VAR) {
            Ok(dir) if !dir.trim().is_empty() => PathBuf::from(dir),
            _ => db_path.parent().map_or_else(|| PathBuf::from(".elodyne"), Path::to_path_buf).join("attachments"),
        };
        let root = if root.is_absolute() {
            root
        } else {
            std::env::current_dir().map_or(root.clone(), |here| here.join(&root))
        };
        Self::new(
            tidy(&root),
            positive_from_env(MAX_BYTES_VAR, DEFAULT_MAX_BYTES),
            Duration::from_secs(positive_from_env(TTL_DAYS_VAR, DEFAULT_TTL_DAYS).saturating_mul(SECONDS_PER_DAY)),
        )
    }

    pub fn new(root: PathBuf, max_bytes: usize, ttl: Duration) -> Self {
        Self { root, max_bytes, ttl }
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    fn folder(&self, key: &str) -> Result<PathBuf, AttachmentError> {
        if crate::routes::terminal::valid_key(key) {
            Ok(self.root.join(key))
        } else {
            Err(AttachmentError::InvalidKey)
        }
    }

    /// Keeps `bytes` (an image) for the terminal `key` and says where. The same image twice is one file.
    pub async fn save(&self, key: &str, bytes: &[u8]) -> Result<SavedAttachment, AttachmentError> {
        let folder = self.folder(key)?;
        if bytes.is_empty() {
            return Err(AttachmentError::Empty);
        }
        if bytes.len() > self.max_bytes {
            return Err(AttachmentError::TooLarge { max: self.max_bytes });
        }
        let kind = ImageKind::sniff(bytes).ok_or(AttachmentError::NotAnImage)?;

        let digest = Sha256::digest(bytes);
        let hash: String = digest.iter().take(NAME_HASH_BYTES).map(|b| format!("{b:02x}")).collect();
        let path = folder.join(format!("{NAME_PREFIX}{hash}.{}", kind.extension()));
        let saved = SavedAttachment { path: path.clone(), kind, bytes: bytes.len() };

        tokio::fs::create_dir_all(&folder).await?;
        if tokio::fs::try_exists(&path).await? {
            // Used again: it counts as new for the time to live.
            touch(&path).await;
            return Ok(saved);
        }
        if count_files(&folder).await? >= MAX_FILES_PER_TERMINAL {
            return Err(AttachmentError::TooMany { max: MAX_FILES_PER_TERMINAL });
        }
        // Written aside and renamed, so a reader never sees half a file.
        let part = folder.join(format!(".{}.{PART_SUFFIX}", NEXT_PART.fetch_add(1, Ordering::Relaxed)));
        if let Err(e) = tokio::fs::write(&part, bytes).await {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(e.into());
        }
        if let Err(e) = tokio::fs::rename(&part, &path).await {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(e.into());
        }
        Ok(saved)
    }

    /// The terminal ended: its files go with it.
    pub async fn remove_terminal(&self, key: &str) {
        let Ok(folder) = self.folder(key) else { return };
        match tokio::fs::remove_dir_all(&folder).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::warn!(error = %e, "could not remove a terminal's attachments"),
        }
    }

    /// Removes what is older than the time to live, and the folders left empty. Run once at start.
    pub async fn sweep(&self) {
        let Ok(mut folders) = tokio::fs::read_dir(&self.root).await else { return };
        let limit = SystemTime::now().checked_sub(self.ttl);
        let mut removed = 0_usize;
        while let Ok(Some(folder)) = folders.next_entry().await {
            let path = folder.path();
            if !folder.file_type().await.is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let Ok(mut files) = tokio::fs::read_dir(&path).await else { continue };
            while let Ok(Some(file)) = files.next_entry().await {
                let old = match (file.metadata().await.and_then(|m| m.modified()), limit) {
                    (Ok(modified), Some(limit)) => modified < limit,
                    _ => false,
                };
                if old && tokio::fs::remove_file(file.path()).await.is_ok() {
                    removed += 1;
                }
            }
            // Only succeeds when nothing is left.
            let _ = tokio::fs::remove_dir(&path).await;
        }
        if removed > 0 {
            tracing::info!(removed, "old terminal attachments swept");
        }
    }
}

async fn count_files(folder: &Path) -> std::io::Result<usize> {
    let mut entries = tokio::fs::read_dir(folder).await?;
    let mut count = 0;
    while entries.next_entry().await?.is_some() {
        count += 1;
    }
    Ok(count)
}

/// Sets a file's modification time to now. A failure only means it may age out a little early.
async fn touch(path: &Path) {
    let Ok(file) = tokio::fs::OpenOptions::new().write(true).open(path).await else { return };
    if let Err(e) = file.into_std().await.set_modified(SystemTime::now()) {
        tracing::debug!(error = %e, "could not refresh an attachment's modification time");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest of an image";

    fn store(dir: &Path) -> Attachments {
        Attachments::new(dir.join("attachments"), 1024, Duration::from_secs(7 * SECONDS_PER_DAY))
    }

    #[tokio::test]
    async fn an_image_is_kept_under_a_name_made_here_inside_its_terminal_folder() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        let saved = a.save("term-1", PNG).await.unwrap();
        assert_eq!(saved.kind, ImageKind::Png);
        assert!(saved.path.starts_with(dir.path().join("attachments").join("term-1")));
        let name = saved.path.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with("pasted-") && name.ends_with(".png"), "{name}");
        assert_eq!(std::fs::read(&saved.path).unwrap(), PNG);
        assert!(!saved.path.to_str().unwrap().contains(".."));
    }

    #[tokio::test]
    async fn the_same_image_twice_is_one_file_and_two_images_are_two() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        let first = a.save("t", PNG).await.unwrap();
        let again = a.save("t", PNG).await.unwrap();
        assert_eq!(first.path, again.path);
        let other = a.save("t", b"\xFF\xD8\xFFjpeg data").await.unwrap();
        assert_ne!(first.path, other.path);
        assert!(other.path.to_str().unwrap().ends_with(".jpg"));
        assert_eq!(std::fs::read_dir(dir.path().join("attachments").join("t")).unwrap().count(), 2);
    }

    #[tokio::test]
    async fn every_supported_kind_is_told_apart_by_its_first_bytes() {
        assert_eq!(ImageKind::sniff(b"GIF89a.."), Some(ImageKind::Gif));
        assert_eq!(ImageKind::sniff(b"GIF87a.."), Some(ImageKind::Gif));
        assert_eq!(ImageKind::sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some(ImageKind::Webp));
        assert_eq!(ImageKind::sniff(b"RIFF\0\0\0\0WAVEfmt "), None);
        assert_eq!(ImageKind::sniff(b"RIFF"), None);
    }

    #[tokio::test]
    async fn what_is_not_a_supported_image_is_refused_whatever_it_claims_to_be() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        for bytes in [&b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"[..], b"MZ\x90\x00 an executable", b"plain text"] {
            assert!(matches!(a.save("t", bytes).await, Err(AttachmentError::NotAnImage)));
        }
        assert!(!dir.path().join("attachments").join("t").exists(), "nothing was created for a refused file");
    }

    #[tokio::test]
    async fn empty_and_too_large_files_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        assert!(matches!(a.save("t", b"").await, Err(AttachmentError::Empty)));
        let mut big = PNG.to_vec();
        big.resize(1025, 0);
        assert!(matches!(a.save("t", &big).await, Err(AttachmentError::TooLarge { max: 1024 })));
    }

    #[tokio::test]
    async fn a_terminal_key_that_could_leave_the_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        for key in ["", "../escape", "a/b", "a\\b", "..", "x y", "ñ"] {
            assert!(matches!(a.save(key, PNG).await, Err(AttachmentError::InvalidKey)), "{key:?}");
        }
        assert!(!dir.path().join("escape").exists());
    }

    #[tokio::test]
    async fn a_terminal_cannot_hold_more_than_its_share() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        let image = |i: usize| {
            let mut bytes = PNG.to_vec();
            bytes.extend_from_slice(&i.to_le_bytes());
            bytes
        };
        for i in 0..MAX_FILES_PER_TERMINAL {
            a.save("t", &image(i)).await.unwrap();
        }
        assert!(matches!(a.save("t", &image(MAX_FILES_PER_TERMINAL)).await, Err(AttachmentError::TooMany { .. })));
        // An image the terminal already holds is not "one more".
        assert!(a.save("t", &image(0)).await.is_ok());
    }

    #[tokio::test]
    async fn closing_a_terminal_removes_its_files_and_only_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        let mine = a.save("mine", PNG).await.unwrap();
        let theirs = a.save("theirs", b"\xFF\xD8\xFFother").await.unwrap();
        a.remove_terminal("mine").await;
        assert!(!mine.path.exists());
        assert!(theirs.path.exists());
        a.remove_terminal("never-existed").await;
        a.remove_terminal("../theirs").await;
        assert!(theirs.path.exists());
    }

    #[tokio::test]
    async fn the_sweep_removes_what_is_past_its_time_and_the_folders_left_empty() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        let old = a.save("old-term", PNG).await.unwrap();
        let fresh = a.save("fresh-term", b"\xFF\xD8\xFFfresh").await.unwrap();
        let eight_days_ago = SystemTime::now() - Duration::from_secs(8 * SECONDS_PER_DAY);
        std::fs::File::options().write(true).open(&old.path).unwrap().set_modified(eight_days_ago).unwrap();
        a.sweep().await;
        assert!(!old.path.exists());
        assert!(!old.path.parent().unwrap().exists(), "its folder was left empty");
        assert!(fresh.path.exists());
    }

    #[tokio::test]
    async fn an_image_used_again_is_new_for_the_sweep() {
        let dir = tempfile::tempdir().unwrap();
        let a = store(dir.path());
        let saved = a.save("term-1", PNG).await.unwrap();
        let eight_days_ago = SystemTime::now() - Duration::from_secs(8 * SECONDS_PER_DAY);
        std::fs::File::options().write(true).open(&saved.path).unwrap().set_modified(eight_days_ago).unwrap();
        a.save("term-1", PNG).await.unwrap();
        a.sweep().await;
        assert!(saved.path.exists());
    }

    #[tokio::test]
    async fn the_sweep_of_a_folder_that_does_not_exist_is_nothing() {
        let dir = tempfile::tempdir().unwrap();
        store(dir.path()).sweep().await;
    }
}
