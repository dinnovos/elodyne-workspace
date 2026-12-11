//! The images a person's message points at: a path to a pasted or dragged file, typed in the message.
//!
//! Elodyne shows them in the conversation reader. Only what the *person* wrote is looked at, the server
//! finds the paths itself in the message it keeps (the client never sends one), and a file is only served
//! when it is a regular file that starts like a PNG, a JPEG, a GIF or a WebP: a path to anything else
//! shows nothing. A path on another machine is never opened (Windows would reach out to it).

use std::path::{Component, Path, PathBuf, Prefix};

use tokio::io::AsyncReadExt;

use crate::attachments::ImageKind;

/// More than this in one message are left out.
pub const MAX_IMAGES_PER_MESSAGE: usize = 8;
const EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
const QUOTES: [char; 2] = ['"', '\''];
/// What cannot be part of a path typed without quotes (a space ends it; these ones too).
const NOT_IN_A_PATH: [char; 4] = ['<', '>', '|', '*'];
/// Punctuation that follows a path in a sentence ("see C:\a.png, and…") and is not part of it.
const TRAILING: [char; 7] = ['.', ',', ';', ':', ')', ']', '}'];
/// What may come right before a path written without quotes.
const BEFORE_A_PATH: [char; 6] = ['(', '[', '{', '=', ',', ';'];

/// An image the message names: the text it was written as (to take out of the text) and the file it points at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundImage {
    pub matched: String,
    pub path: PathBuf,
}

impl FoundImage {
    /// The file's own name, for the thumbnail's label.
    pub fn name(&self) -> String {
        self.path.file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned())
    }
}

fn is_drive_path(text: &str) -> bool {
    let mut chars = text.chars();
    matches!((chars.next(), chars.next(), chars.next()), (Some(d), Some(':'), Some('\\' | '/')) if d.is_ascii_alphabetic())
}

/// A whole path to an image: a drive path, or (only when the person quoted it) one that starts at `/`.
/// Never one on the network (`\\host\share`, `//host/share`), and never one holding a NUL or a line break.
fn is_image_path(candidate: &str, quoted: bool) -> bool {
    if candidate.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return false;
    }
    let local = is_drive_path(candidate)
        || (quoted && candidate.starts_with('/') && !candidate.starts_with("//"));
    if !local || candidate.starts_with("\\\\") {
        return false;
    }
    let name = candidate.rsplit(['\\', '/']).next().unwrap_or("");
    let extension = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    extension.is_some_and(|e| EXTENSIONS.contains(&e.as_str()))
        && !Path::new(candidate).components().next().is_some_and(|first| matches!(
            first,
            Component::Prefix(p) if matches!(p.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::DeviceNS(..))
        ))
}

/// The image paths in a message, in the order they are written, each once, at most `MAX_IMAGES_PER_MESSAGE`.
pub fn find_images(text: &str) -> Vec<FoundImage> {
    let chars: Vec<char> = text.chars().collect();
    let mut found: Vec<FoundImage> = Vec::new();
    let mut add = |matched: String, path: &str| {
        if found.len() < MAX_IMAGES_PER_MESSAGE && !found.iter().any(|f| f.matched == matched) {
            found.push(FoundImage { matched, path: PathBuf::from(path) });
        }
    };
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        if QUOTES.contains(&c) {
            let closing = chars[at + 1..].iter().position(|&x| x == c || x == '\n').filter(|&rel| chars[at + 1 + rel] == c);
            if let Some(rel) = closing {
                let inner: String = chars[at + 1..at + 1 + rel].iter().collect();
                if is_image_path(&inner, true) {
                    add(chars[at..at + rel + 2].iter().collect(), &inner);
                    at += rel + 2;
                    continue;
                }
            }
        } else if c.is_ascii_alphabetic() && chars.get(at + 1) == Some(&':') {
            let starts_a_word = at == 0 || chars[at - 1].is_whitespace() || BEFORE_A_PATH.contains(&chars[at - 1]);
            if starts_a_word {
                let mut end = at;
                while end < chars.len() && !chars[end].is_whitespace() && !QUOTES.contains(&chars[end]) && !NOT_IN_A_PATH.contains(&chars[end]) {
                    end += 1;
                }
                while end > at && TRAILING.contains(&chars[end - 1]) {
                    end -= 1;
                }
                let token: String = chars[at..end].iter().collect();
                if is_image_path(&token, false) {
                    add(token.clone(), &token);
                    at = end;
                    continue;
                }
            }
        }
        at += 1;
    }
    found
}

/// Why a file is not shown.
#[derive(Debug, PartialEq, Eq)]
pub enum ImageProblem {
    /// It is gone, or cannot be read.
    Missing,
    /// It is not a regular file (a folder, a link).
    NotAFile,
    TooLarge,
    /// It does not start like a PNG, a JPEG, a GIF or a WebP, whatever its name says.
    NotAnImage,
}

/// The image at `path`, if it is a regular file of at most `max_bytes` that starts like a picture.
pub async fn read_image(path: &Path, max_bytes: usize) -> Result<(ImageKind, Vec<u8>), ImageProblem> {
    let described = tokio::fs::symlink_metadata(path).await.map_err(|_| ImageProblem::Missing)?;
    if described.file_type().is_symlink() || !described.is_file() {
        return Err(ImageProblem::NotAFile);
    }
    if described.len() > max_bytes as u64 {
        return Err(ImageProblem::TooLarge);
    }
    let file = tokio::fs::File::open(path).await.map_err(|_| ImageProblem::Missing)?;
    // One byte past the limit: a file that grew since it was measured is still caught.
    let mut bytes = Vec::new();
    file.take(max_bytes as u64 + 1).read_to_end(&mut bytes).await.map_err(|_| ImageProblem::Missing)?;
    if bytes.len() > max_bytes {
        return Err(ImageProblem::TooLarge);
    }
    let kind = ImageKind::sniff(&bytes).ok_or(ImageProblem::NotAnImage)?;
    Ok((kind, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(text: &str) -> Vec<String> {
        find_images(text).into_iter().map(|f| f.path.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn finds_the_quoted_path_elodyne_types_for_a_pasted_image() {
        let text = r#"mira esto "C:\Users\Jorge\.elodyne\attachments\term-1\pasted-ab12.png" y dime"#;
        let found = find_images(text);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, PathBuf::from(r"C:\Users\Jorge\.elodyne\attachments\term-1\pasted-ab12.png"));
        assert_eq!(found[0].matched, r#""C:\Users\Jorge\.elodyne\attachments\term-1\pasted-ab12.png""#, "the quotes go with it");
        assert_eq!(found[0].name(), "pasted-ab12.png");
    }

    #[test]
    fn finds_a_path_with_spaces_when_quoted_and_one_without_quotes() {
        assert_eq!(paths(r#""D:/Mis Fotos/captura 1.JPG""#), ["D:/Mis Fotos/captura 1.JPG"]);
        assert_eq!(paths(r"mira D:\fotos\a.webp, y también (E:\x\b.gif)."), [r"D:\fotos\a.webp", r"E:\x\b.gif"]);
    }

    #[test]
    fn a_slash_path_counts_only_when_it_was_quoted() {
        assert_eq!(paths(r#"mira "/home/ana/foto.png""#), ["/home/ana/foto.png"]);
        assert!(paths("la ruta /img/logo.png del sitio").is_empty(), "a word of a web address is not a file the person named");
    }

    #[test]
    fn a_link_a_document_or_a_path_on_the_network_is_not_an_image() {
        for text in [
            "https://sitio.com/foto.png", r"D:\docs\acta.pdf", r"D:\fotos\sin-extension", r#""\\servidor\recurso\a.png""#,
            r#""//servidor/recurso/a.png""#, r"\\servidor\recurso\a.png", "C:relativo.png", r#""foto.png""#,
        ] {
            assert!(find_images(text).is_empty(), "{text}");
        }
    }

    #[test]
    fn each_image_once_in_order_and_no_more_than_the_limit() {
        let text = r#""C:\a.png" "C:\b.png" "C:\a.png""#;
        assert_eq!(paths(text), [r"C:\a.png", r"C:\b.png"]);
        let many: String = (0..20).map(|i| format!("\"C:\\x\\{i}.png\" ")).collect();
        assert_eq!(find_images(&many).len(), MAX_IMAGES_PER_MESSAGE);
    }

    #[test]
    fn text_in_other_scripts_and_odd_quotes_does_not_break_the_scan() {
        assert_eq!(paths("日本語 \"C:\\写真\\猫.png\" ñandú"), ["C:\\写真\\猫.png"]);
        assert!(find_images("\"sin cerrar C:\\a.png").len() <= 1);
        assert!(find_images("'").is_empty() && find_images("").is_empty() && find_images("C:").is_empty());
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("elodyne-message-images-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest of an image";

    #[tokio::test]
    async fn a_picture_is_read_and_anything_else_is_refused() {
        let dir = scratch("read");
        let ok = dir.join("a.png");
        std::fs::write(&ok, PNG).unwrap();
        assert_eq!(read_image(&ok, 1024).await.unwrap(), (ImageKind::Png, PNG.to_vec()));

        let liar = dir.join("secreto.png");
        std::fs::write(&liar, b"-----BEGIN PRIVATE KEY-----").unwrap();
        assert_eq!(read_image(&liar, 1024).await.unwrap_err(), ImageProblem::NotAnImage, "the name is not what decides");
        assert_eq!(read_image(&dir, 1024).await.unwrap_err(), ImageProblem::NotAFile, "a folder");
        assert_eq!(read_image(&dir.join("no-esta.png"), 1024).await.unwrap_err(), ImageProblem::Missing);
        assert_eq!(read_image(&ok, PNG.len() - 1).await.unwrap_err(), ImageProblem::TooLarge);
        assert!(read_image(&ok, PNG.len()).await.is_ok(), "the limit itself is allowed");
    }
}
