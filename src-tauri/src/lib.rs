#[cfg(not(dev))]
mod core_lifecycle;
mod dropped_text;
mod open_folder;

use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WindowEvent,
};
#[cfg(not(dev))]
use tauri_plugin_shell::{process::CommandEvent, ShellExt};

/// The window starts hidden and the page shows it once it has loaded. If the page never does
/// (it failed or hung), the shell shows it anyway after this long.
const WINDOW_REVEAL_FALLBACK: Duration = Duration::from_secs(8);

/// Id of the tray icon, so it can be taken off the taskbar explicitly when the app exits.
const TRAY_ID: &str = "main-tray";

/// After the sidecar is stopped for an update, how long to let Windows release its executable
/// before the installer tries to overwrite it (`kill` returns before the process is gone).
#[cfg(not(dev))]
const CORE_EXIT_SETTLE: Duration = Duration::from_millis(500);

#[cfg_attr(dev, allow(dead_code))]
struct CoreProcess(Mutex<Option<tauri_plugin_shell::process::CommandChild>>);

/// Brings the main window back: from the tray, from a second launch, or as the fallback above.
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Launches the bundled sidecar (replacing one an earlier run left behind) and keeps its handle
/// so it can be stopped on exit. The caller decides what a failure means: at startup it is only
/// logged (the page says the server is down), after a failed update it is told to the person.
#[cfg(not(dev))]
fn start_core(app: &AppHandle) -> Result<(), String> {
    let port = core_lifecycle::port();
    core_lifecycle::free_port(port)?;
    let spawned = app
        .shell()
        .sidecar("elodyne-core")
        .map_err(|e| e.to_string())
        .and_then(|command| command.spawn().map_err(|e| e.to_string()));
    let (mut events, child) =
        spawned.map_err(|reason| format!("no se pudo iniciar elodyne-core: {reason}"))?;
    match app.state::<CoreProcess>().0.lock() {
        Ok(mut slot) => *slot = Some(child),
        Err(poisoned) => *poisoned.into_inner() = Some(child),
    }

    // Keep reading the sidecar's output: an unread pipe would eventually block it, and a
    // premature end is worth a line in the log.
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stderr(line) => eprintln!("[elodyne-core] {}", String::from_utf8_lossy(&line).trim_end()),
                CommandEvent::Error(reason) => eprintln!("[elodyne-core] error: {reason}"),
                CommandEvent::Terminated(payload) => {
                    eprintln!("[elodyne-core] exited (code {:?}, signal {:?})", payload.code, payload.signal);
                }
                _ => {}
            }
        }
    });

    Ok(())
}

/// Whether a sidecar has to be launched: there is none of ours and nothing answers on the port.
/// Launching over a live one would stop it (and every terminal it holds) to replace it.
#[cfg(not(dev))]
fn sidecar_needs_start(app_holds_one: bool, port_answers: bool) -> bool {
    !app_holds_one && !port_answers
}

/// Stops the sidecar: asks it to end the terminals and exit, then kills it if it did not.
#[cfg(not(dev))]
fn stop_core(app: &AppHandle) {
    let child = match app.state::<CoreProcess>().0.lock() {
        Ok(mut slot) => slot.take(),
        Err(poisoned) => poisoned.into_inner().take(),
    };
    let Some(child) = child else { return };
    if !core_lifecycle::request_stop(core_lifecycle::port(), core_lifecycle::EXIT_STOP_TIMEOUT) {
        eprintln!("[elodyne] elodyne-core did not stop by itself; killing it");
    }
    // Ends the process if it is still there; an error only means it already exited.
    let _ = child.kill();
}

/// Stops the sidecar right before the updater's installer replaces the files. On Windows the
/// updater ends the process itself (`std::process::exit`), which skips `RunEvent::Exit`, so the
/// sidecar would stay alive holding its executable and the installer could not overwrite it.
/// Runs on a blocking thread: stopping waits for the terminals to end.
#[tauri::command]
#[cfg_attr(dev, allow(unused_variables))]
async fn prepare_for_update(app: AppHandle) -> Result<(), String> {
    #[cfg(not(dev))]
    tauri::async_runtime::spawn_blocking(move || {
        stop_core(&app);
        std::thread::sleep(CORE_EXIT_SETTLE);
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Quits the whole app on purpose: the same exit as the tray's "Salir", which goes through
/// `RunEvent::Exit` and so stops the sidecar and its terminals. The window's close button only
/// hides the app, so this is the way out for someone who cannot use the tray menu.
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Starts the sidecar again after `prepare_for_update` when the installation did not go through,
/// so the app is not left without its server. Does nothing when a sidecar is already running, so
/// calling it without a stop before (or twice) cannot end the terminals. Fails, with a message the
/// person can read, when the sidecar does not come back.
#[tauri::command]
#[cfg_attr(dev, allow(unused_variables))]
async fn resume_core(app: AppHandle) -> Result<(), String> {
    #[cfg(not(dev))]
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let port = core_lifecycle::port();
        let app_holds_one = match app.state::<CoreProcess>().0.lock() {
            Ok(slot) => slot.is_some(),
            Err(poisoned) => poisoned.into_inner().is_some(),
        };
        if !sidecar_needs_start(app_holds_one, core_lifecycle::is_ready(port)) {
            return Ok(());
        }
        start_core(&app)?;
        if core_lifecycle::wait_ready(port, core_lifecycle::READY_TIMEOUT) {
            Ok(())
        } else {
            Err(format!("elodyne-core no respondió en el puerto {port}"))
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(())
}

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
        // Registered first: a second launch must stop here and bring the first window back,
        // not start another sidecar and tray icon.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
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
            prepare_for_update,
            resume_core,
            quit_app,
        ])
        .setup(|app| {
            // In release builds, launch the bundled elodyne-core sidecar.
            // In dev mode, start it manually: cargo run -p elodyne-core
            #[cfg(not(dev))]
            match start_core(app.handle()) {
                Ok(()) => {
                    // Only worth a line in the log: the page says the server is down when it is.
                    std::thread::spawn(|| {
                        let port = core_lifecycle::port();
                        if !core_lifecycle::wait_ready(port, core_lifecycle::READY_TIMEOUT) {
                            eprintln!("[elodyne] elodyne-core did not answer on port {port} in time");
                        }
                    });
                }
                Err(reason) => eprintln!("[elodyne] {reason}"),
            }

            #[cfg(dev)]
            eprintln!("[elodyne] Dev mode: start elodyne-core on port 3335 manually");

            let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "Mostrar", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            TrayIconBuilder::with_id(TRAY_ID)
                .tooltip("Elodyne Workspace")
                .menu(&menu)
                // Left click opens the window (handled below); the menu is for the right click.
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    // The sidecar is stopped by the `RunEvent::Exit` handler below.
                    "quit" => app.exit(0),
                    "show" => show_main_window(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(WINDOW_REVEAL_FALLBACK);
                let hidden = handle
                    .get_webview_window("main")
                    .is_some_and(|window| !window.is_visible().unwrap_or(true));
                if hidden {
                    eprintln!("[elodyne] the page did not show the window in time; showing it");
                    show_main_window(&handle);
                }
            });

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
        .run(|app, event| match event {
            // Closing the last window (no exit code) only hides it: the app lives in the tray.
            // An exit asked for on purpose (tray "Salir", an update's restart) goes through.
            RunEvent::ExitRequested { code, api, .. } => {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
            RunEvent::Exit => {
                // Windows keeps a dead process's icon in the tray until the pointer passes over it.
                let _ = app.remove_tray_by_id(TRAY_ID);
                #[cfg(not(dev))]
                stop_core(app);
            }
            _ => {}
        });
}

#[cfg(all(test, not(dev)))]
mod tests {
    use super::sidecar_needs_start;

    #[test]
    fn starts_only_when_nothing_is_running() {
        assert!(sidecar_needs_start(false, false));
    }

    #[test]
    fn never_replaces_a_sidecar_the_app_holds() {
        assert!(!sidecar_needs_start(true, false));
        assert!(!sidecar_needs_start(true, true));
    }

    #[test]
    fn never_replaces_one_that_answers_on_the_port() {
        assert!(!sidecar_needs_start(false, true));
    }
}
