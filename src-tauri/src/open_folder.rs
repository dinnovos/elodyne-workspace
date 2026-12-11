//! Opens a folder in the system's file explorer, for the "Abrir carpeta" buttons.
//!
//! Narrow on purpose: the path must be absolute, local (never one on the network), and an existing folder,
//! so this can show a folder but never start a file or a program. The path goes to the explorer as one
//! argument, never through a shell.

use std::path::{Path, PathBuf};

use crate::dropped_text::is_on_the_network;

/// The folder to open, or why it cannot be (in words for the person).
pub fn checked_folder(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.contains('\0') {
        return Err("la ruta de la carpeta no es válida".to_string());
    }
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("la ruta de la carpeta no es completa".to_string());
    }
    if is_on_the_network(path) {
        return Err("solo se abren carpetas de este equipo, no de la red".to_string());
    }
    let described = std::fs::metadata(path).map_err(|_| "la carpeta ya no existe".to_string())?;
    if !described.is_dir() {
        return Err("esa ruta no es una carpeta".to_string());
    }
    Ok(path.to_path_buf())
}

/// What the explorer is given: on Windows it wants backslashes (given `D:/work/x` it can open the documents
/// folder instead), and the rest takes the path as it is.
pub fn explorer_argument(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    if cfg!(windows) { text.replace('/', "\\") } else { text }
}

pub fn open(path: &str) -> Result<(), String> {
    let folder = checked_folder(path)?;
    let argument = explorer_argument(&folder);
    #[cfg(windows)]
    let result = std::process::Command::new("explorer.exe").arg(&argument).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&argument).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&argument).spawn();
    result.map(|_| ()).map_err(|_| "no pude abrir el explorador de archivos".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("elodyne-open-folder-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        dir
    }

    #[test]
    fn an_existing_local_folder_is_accepted() {
        let dir = scratch();
        assert_eq!(checked_folder(&dir.to_string_lossy()).unwrap(), dir);
    }

    #[test]
    fn a_file_is_never_opened_only_a_folder() {
        let dir = scratch();
        let file = dir.join("programa.exe");
        std::fs::write(&file, b"MZ").unwrap();
        assert_eq!(checked_folder(&file.to_string_lossy()).unwrap_err(), "esa ruta no es una carpeta");
    }

    #[test]
    fn a_path_that_is_not_a_whole_one_or_does_not_exist_is_refused() {
        assert_eq!(checked_folder("").unwrap_err(), "la ruta de la carpeta no es válida");
        assert_eq!(checked_folder("a\0b").unwrap_err(), "la ruta de la carpeta no es válida");
        for relative in ["docs", "..", "./x"] {
            assert_eq!(checked_folder(relative).unwrap_err(), "la ruta de la carpeta no es completa", "{relative}");
        }
        let missing = scratch().join("no-existe");
        assert_eq!(checked_folder(&missing.to_string_lossy()).unwrap_err(), "la carpeta ya no existe");
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_on_the_network_is_refused_and_slashes_become_backslashes() {
        assert!(checked_folder(r"\\servidor\recurso").unwrap_err().contains("de la red"));
        assert!(checked_folder("//servidor/recurso").unwrap_err().contains("de la red"));
        assert_eq!(explorer_argument(Path::new("D:/work/client-x")), r"D:\work\client-x");
    }
}
