//! Reads a text file the person dropped on the app, so it can be copied into a project as a source.
//!
//! The webview cannot read a path it is handed (Tauri gives a drop's real paths, not its bytes), so this is
//! the one place that does, and it is deliberately narrow: only `.md`, `.markdown` and `.txt`, only a regular
//! file (never a symlink, a folder or a device), up to the size the server takes, and nothing is ever written.
//! A path with any other extension, or one that is not absolute, is refused before it is opened.

use std::io::Read;
use std::path::{Component, Path, Prefix};

/// The same variable the server reads for the largest source it takes.
pub const MAX_BYTES_VAR: &str = "ELODYNE_MAX_SOURCE_BYTES";
const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// What the server can store as one source; a bigger setting is held to it, as the server does.
const LIMIT_MAX_BYTES: u64 = 4 * 1024 * 1024;
const BYTES_PER_MB: u64 = 1024 * 1024;
const TEXT_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];
/// Names Windows keeps for devices, whatever their extension: opening one can block.
const RESERVED_WINDOWS: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1",
    "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// The largest file taken: `ELODYNE_MAX_SOURCE_BYTES`, or 2 MiB, never more than the server stores.
pub fn max_bytes_from_env() -> u64 {
    std::env::var(MAX_BYTES_VAR)
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|bytes| *bytes > 0)
        .map_or(DEFAULT_MAX_BYTES, |bytes| bytes.min(LIMIT_MAX_BYTES))
}

/// A path on another machine (`\\host\share\…`) or a device. Windows reaching out to one would send the
/// person's credentials along, so a drop from the explorer, which is a local file, never opens these.
pub fn is_on_the_network(path: &Path) -> bool {
    path.components().next().is_some_and(|first| matches!(
        first,
        Component::Prefix(p) if matches!(p.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::DeviceNS(..))
    ))
}

/// The bytes of the text file at `path`, or why it cannot be taken (in words for the person).
pub fn read_text_file(path: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    if path.is_empty() || path.contains('\0') {
        return Err("la ruta del archivo no es válida".to_string());
    }
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("la ruta del archivo no es completa".to_string());
    }
    if is_on_the_network(path) {
        return Err("solo se leen archivos de este equipo, no de la red".to_string());
    }
    let extension = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    if !extension.as_deref().is_some_and(|e| TEXT_EXTENSIONS.contains(&e)) {
        return Err("solo se aceptan archivos .md, .markdown y .txt".to_string());
    }
    let reserved = path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| RESERVED_WINDOWS.contains(&s.to_lowercase().as_str()));
    if reserved {
        return Err("ese nombre de archivo no se puede leer".to_string());
    }

    let described = std::fs::symlink_metadata(path).map_err(|_| "no pude leer el archivo".to_string())?;
    if described.file_type().is_symlink() || !described.is_file() {
        return Err("solo se leen archivos normales, no accesos directos ni carpetas".to_string());
    }
    let too_large = || format!("el archivo pesa más de {} MB", max_bytes.div_ceil(BYTES_PER_MB));
    if described.len() > max_bytes {
        return Err(too_large());
    }
    // Read one byte past the limit: a file that grows while it is read is still caught.
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(max_bytes + 1).read_to_end(&mut bytes))
        .map_err(|_| "no pude leer el archivo".to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(too_large());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT: AtomicU32 = AtomicU32::new(0);

    /// A folder of its own under the system's temporary one, gone when the test ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("elodyne-dropped-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            std::fs::create_dir_all(&path).expect("a scratch folder");
            Self(path)
        }

        fn file(&self, name: &str, content: &[u8]) -> String {
            let path = self.0.join(name);
            std::fs::write(&path, content).expect("a scratch file");
            path.to_string_lossy().into_owned()
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const MAX: u64 = 1024;

    #[test]
    fn a_text_file_is_read_as_it_is() {
        let s = Scratch::new();
        let utf16: Vec<u8> = [0xFF, 0xFE, b'h', 0, b'i', 0].to_vec();
        for (name, content) in [("acta.md", &b"# Acta\ncon \xC3\xB1"[..]), ("ACTA.TXT", b"texto"), ("a.markdown", b"x"), ("wide.txt", &utf16[..])] {
            let path = s.file(name, content);
            assert_eq!(read_text_file(&path, MAX).unwrap(), content, "{name}");
        }
    }

    #[test]
    fn only_text_kinds_are_read_whatever_the_file_holds() {
        let s = Scratch::new();
        for name in ["informe.docx", "datos.xlsx", "x.pdf", "clave.pem", "noextension", "x.md.exe", "x.txt.bak"] {
            let path = s.file(name, b"hola");
            assert!(read_text_file(&path, MAX).unwrap_err().contains("solo se aceptan"), "{name}");
        }
    }

    #[test]
    fn a_path_that_is_not_a_whole_one_is_refused_before_anything_is_opened() {
        for path in ["", "a\0.md"] {
            assert_eq!(read_text_file(path, MAX).unwrap_err(), "la ruta del archivo no es válida", "{path:?}");
        }
        for path in ["acta.md", "..\\acta.md", "../acta.md", "docs/acta.md"] {
            assert_eq!(read_text_file(path, MAX).unwrap_err(), "la ruta del archivo no es completa", "{path:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_file_on_the_network_is_never_opened() {
        for path in [r"\\servidor\recurso\acta.md", r"\\?\UNC\servidor\recurso\acta.md", r"\\.\pipe\acta.txt"] {
            assert!(read_text_file(path, MAX).unwrap_err().contains("de la red"), "{path}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_local_path_written_the_long_way_is_still_read() {
        let s = Scratch::new();
        let path = s.file("acta.md", b"hola");
        assert_eq!(read_text_file(&format!(r"\\?\{path}"), MAX).unwrap(), b"hola");
    }

    #[test]
    fn windows_device_names_are_not_opened() {
        let s = Scratch::new();
        for name in ["CON.txt", "nul.md", "Com1.txt", "LPT9.md"] {
            let path = s.0.join(name).to_string_lossy().into_owned();
            assert!(read_text_file(&path, MAX).unwrap_err().contains("no se puede leer"), "{name}");
        }
    }

    #[test]
    fn a_folder_is_not_a_file_even_with_a_text_name() {
        let s = Scratch::new();
        let folder = s.0.join("carpeta.md");
        std::fs::create_dir(&folder).unwrap();
        assert!(read_text_file(&folder.to_string_lossy(), MAX).unwrap_err().contains("archivos normales"));
    }

    #[test]
    fn a_missing_file_is_said_not_panicked_over() {
        let s = Scratch::new();
        let path = s.0.join("no-existe.md").to_string_lossy().into_owned();
        assert_eq!(read_text_file(&path, MAX).unwrap_err(), "no pude leer el archivo");
    }

    #[test]
    fn a_file_over_the_limit_is_refused_and_one_at_it_is_taken() {
        let s = Scratch::new();
        let at_limit = s.file("justo.md", &vec![b'a'; MAX as usize]);
        assert_eq!(read_text_file(&at_limit, MAX).unwrap().len(), MAX as usize);
        let over = s.file("grande.md", &vec![b'a'; MAX as usize + 1]);
        assert!(read_text_file(&over, MAX).unwrap_err().contains("pesa más de"));
    }

    #[test]
    fn the_limit_follows_the_server_and_never_exceeds_what_it_stores() {
        std::env::remove_var(MAX_BYTES_VAR);
        assert_eq!(max_bytes_from_env(), DEFAULT_MAX_BYTES);
        std::env::set_var(MAX_BYTES_VAR, "1048576");
        assert_eq!(max_bytes_from_env(), 1_048_576);
        std::env::set_var(MAX_BYTES_VAR, "999999999");
        assert_eq!(max_bytes_from_env(), LIMIT_MAX_BYTES);
        for bad in ["0", "-5", "mucho", ""] {
            std::env::set_var(MAX_BYTES_VAR, bad);
            assert_eq!(max_bytes_from_env(), DEFAULT_MAX_BYTES, "{bad:?}");
        }
        std::env::remove_var(MAX_BYTES_VAR);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_named_like_a_text_file_is_not_followed() {
        let s = Scratch::new();
        let target = s.file("secreto", b"no debe leerse");
        let link = s.0.join("inocente.txt");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(read_text_file(&link.to_string_lossy(), MAX).unwrap_err().contains("archivos normales"));
    }
}
