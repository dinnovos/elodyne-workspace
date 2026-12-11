mod dropped_text;
mod open_folder;

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, RunEvent, WindowEvent,
};
#[cfg(not(dev))]
use tauri_plugin_shell::ShellExt;

struct CoreProcess(Mutex<Option<tauri_plugin_shell::process::CommandChild>>);

#[tauri::command]
fn save_layout(app: tauri::AppHandle, layout: String) -> Result<(), String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("desktop-layout.json");

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    std::fs::write(&path, layout).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_layout(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("desktop-layout.json");

    if path.exists() {
        std::fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
    } else {
        Ok(None)
    }
}

/// Opens an http(s) link in the user's default browser (the webview cannot). The URL goes
/// straight to the system's opener as one argument, never through a shell.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let valid = (url.starts_with("https://") || url.starts_with("http://"))
        && url.len() <= 2048
        && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"');
    if !valid {
        return Err("only http(s) links can be opened".to_string());
    }
    #[cfg(windows)]
    let result = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|e| e.to_string())
}

/// The bytes of a text file (.md, .markdown, .txt) dropped on the app, for the Sources widget to upload: the
/// webview only receives a drop's paths. Read only, never writes; see `dropped_text.rs` for what it refuses.
#[tauri::command]
async fn read_dropped_text(path: String) -> Result<tauri::ipc::Response, String> {
    let max_bytes = dropped_text::max_bytes_from_env();
    tauri::async_runtime::spawn_blocking(move || dropped_text::read_text_file(&path, max_bytes))
        .await
        .map_err(|_| "no pude leer el archivo".to_string())?
        .map(tauri::ipc::Response::new)
}

/// Shows a folder in the file explorer (the "Abrir carpeta" buttons). Only an existing local folder is opened.
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    open_folder::open(&path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(CoreProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            save_layout,
            load_layout,
            open_url,
            read_dropped_text,
            open_folder,
        ])
        .setup(|app| {
            // In release builds, launch the bundled elodyne-core sidecar.
            // In dev mode, start it manually: cargo run -p elodyne-core
            #[cfg(not(dev))]
            {
                let sidecar = app.shell().sidecar("elodyne-core")?;
                let (_, child) = sidecar.spawn()?;
                *app.state::<CoreProcess>().0.lock().unwrap() = Some(child);
            }

            #[cfg(dev)]
            eprintln!("[elodyne] Dev mode: start elodyne-core on port 3335 manually");

            let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "Mostrar", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            TrayIconBuilder::new()
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => {
                        if let Some(child) =
                            app.state::<CoreProcess>().0.lock().unwrap().take()
                        {
                            let _ = child.kill();
                        }
                        app.exit(0);
                    }
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error building tauri app")
        .run(|_app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                api.prevent_exit();
            }
        });
}
