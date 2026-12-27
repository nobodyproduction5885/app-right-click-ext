#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use capture_core::{
    protocol::{self, MAX_FRAME},
    Actor,
};
use capture_ipc::{OpenCallback, SharedStore};
use serde_json::{json, Value};
use std::{
    fs::{File, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

struct RuntimeState {
    store: SharedStore,
    dir: PathBuf,
    _lock: Mutex<File>,
    native_error: Arc<Mutex<Option<String>>>,
}
fn owner() -> Actor {
    Actor {
        id: "owner".into(),
        role: "owner".into(),
        origin: None,
    }
}
fn trusted(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("This command is restricted to the local management window.".into());
    }
    let url = window
        .url()
        .map_err(|_| "Window origin cannot be verified.")?;
    let local = url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost");
    #[cfg(debug_assertions)]
    let local = local || (url.host_str() == Some("127.0.0.1") && url.port() == Some(3107));
    if !local {
        return Err("Remote pages cannot invoke capture management commands.".into());
    }
    Ok(())
}
fn show_inbox(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("NobodyWorld Capture")
        .inner_size(1380.0, 880.0)
        .min_inner_size(680.0, 520.0)
        .on_navigation(|url| {
            let permitted = url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost");
            #[cfg(debug_assertions)]
            let permitted =
                permitted || (url.host_str() == Some("127.0.0.1") && url.port() == Some(3107));
            permitted
        })
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
async fn owner_call(
    window: tauri::WebviewWindow,
    state: State<'_, RuntimeState>,
    op: String,
    args: Value,
) -> Result<Value, String> {
    trusted(&window)?;
    if op.len() > 64
        || serde_json::to_vec(&args)
            .map_err(|_| "Invalid request")?
            .len()
            > MAX_FRAME
    {
        return Err("Request exceeds the bounded management interface.".into());
    }
    let store = state.store.clone();
    let error = state
        .native_error
        .lock()
        .map_err(|_| "Native status lock unavailable")?
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut value = store
            .lock()
            .map_err(|_| "Storage lock unavailable".to_string())?
            .call(&owner(), &op, &args)
            .map_err(|e| format!("{}: {}", e.code, e.message))?;
        if op == "health" {
            value["nativeListenerError"] = json!(error);
        }
        Ok(value)
    })
    .await
    .map_err(|_| "Storage worker failed".to_string())?
}
#[tauri::command]
fn copy_text(window: tauri::WebviewWindow, app: AppHandle, text: String) -> Result<(), String> {
    trusted(&window)?;
    if text.len() > MAX_FRAME {
        return Err("Clipboard request exceeds its limit.".into());
    }
    app.clipboard()
        .write_text(text)
        .map_err(|_| "Clipboard is currently unavailable.".into())
}
#[tauri::command]
fn open_source(window: tauri::WebviewWindow, app: AppHandle, url: String) -> Result<(), String> {
    trusted(&window)?;
    if !protocol::valid_url(&url) {
        return Err("Only validated HTTP and HTTPS sources can be opened.".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "The source could not be opened.".into())
}
#[tauri::command]
fn set_startup(
    window: tauri::WebviewWindow,
    app: AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    trusted(&window)?;
    let manager = app.autolaunch();
    if enabled {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|_| "The Windows startup setting could not be changed.".to_string())?;
    Ok(enabled)
}
#[tauri::command]
async fn save_text(
    window: tauri::WebviewWindow,
    app: AppHandle,
    name: String,
    content: String,
) -> Result<Option<String>, String> {
    trusted(&window)?;
    if content.len() > 64 * 1024 * 1024 {
        return Err("Export exceeds 64 MiB. Use a database backup instead.".into());
    }
    if name.is_empty()
        || name.len() > 120
        || name.chars().any(|c| matches!(c, '/' | '\\' | ':' | '\0'))
    {
        return Err("Invalid export filename.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("Save local export")
            .set_file_name(&name)
            .add_filter("JSON export", &["json"])
            .blocking_save_file();
        let Some(file) = selected else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "Choose a local file path.")?;
        // Never overwrite a different file merely because its path was selected.
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| "Choose an unused filename; the existing file was not overwritten.")?;
        output
            .write_all(content.as_bytes())
            .map_err(|_| "Export write failed; the file may be incomplete.")?;
        output.sync_all().map_err(|_| "Export flush failed.")?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| "Export worker failed".to_string())?
}
#[tauri::command]
async fn backup_database(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, RuntimeState>,
) -> Result<Option<String>, String> {
    trusted(&window)?;
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let name = format!("captures-backup-{}.db", protocol::now());
        let selected = app
            .dialog()
            .file()
            .set_title("Create a verified capture backup")
            .set_file_name(&name)
            .add_filter("Capture database", &["db"])
            .blocking_save_file();
        let Some(file) = selected else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "Choose a local file path.")?;
        store
            .lock()
            .map_err(|_| "Storage lock unavailable")?
            .backup_to(&path)
            .map_err(|e| format!("{}: {}", e.code, e.message))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| "Backup worker failed".to_string())?
}
#[tauri::command]
async fn restore_database(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, RuntimeState>,
) -> Result<Option<String>, String> {
    trusted(&window)?;
    let store = state.store.clone();
    let dir = state.dir.clone();
    tauri::async_runtime::spawn_blocking(move||{
  let selected=app.dialog().file().set_title("Restore a capture database backup").add_filter("Capture database",&["db"]).blocking_pick_file();
  let Some(file)=selected else{return Ok(None);};let path=file.into_path().map_err(|_|"Choose a local backup file.")?;
  let approved=app.dialog().message("Replace the current capture database with this backup? A verified pre-restore copy will be saved. External clients will be revoked and delivery paused.").title("Confirm database restore").buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show();
  if !approved{return Ok(None);}
  let backups=dir.join("backups");capture_ipc::protect_directory(&backups).map_err(|e|e.message)?;let backup=backups.join(format!("before-restore-{}.db",protocol::new_id()));
  store.lock().map_err(|_|"Storage lock unavailable")?.restore_from(&path,&backup).map_err(|e|format!("{}: {}",e.code,e.message))?;
  Ok(Some(path.to_string_lossy().into_owned()))
 }).await.map_err(|_|"Restore worker failed".to_string())?
}
fn main() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == "--background") {
                let _ = show_inbox(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--background"]),
        ))
        .invoke_handler(tauri::generate_handler![
            owner_call,
            copy_text,
            save_text,
            backup_database,
            restore_database,
            open_source,
            set_startup
        ])
        .setup(|app| {
            let dir = capture_ipc::data_dir();
            let (lock, store, _) = capture_ipc::open_store(&dir)?;
            let listener_error = Arc::new(Mutex::new(None));
            app.manage(RuntimeState {
                store: store.clone(),
                dir: dir.clone(),
                _lock: Mutex::new(lock),
                native_error: listener_error.clone(),
            });
            let handle = app.handle().clone();
            let cb: OpenCallback = Arc::new(move || {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    let _ = show_inbox(&h);
                });
            });
            tauri::async_runtime::spawn(async move {
                if let Err(e) = capture_ipc::serve(&dir, store, Some(cb)).await {
                    if let Ok(mut message) = listener_error.lock() {
                        *message = Some(format!("{}: {}", e.code, e.message));
                    }
                }
            });
            let open =
                tauri::menu::MenuItem::with_id(app, "open", "Open Inbox", true, None::<&str>)?;
            let pause = tauri::menu::MenuItem::with_id(
                app,
                "pause",
                "Pause capture and delivery",
                true,
                None::<&str>,
            )?;
            let resume = tauri::menu::MenuItem::with_id(
                app,
                "resume",
                "Resume capture and delivery",
                true,
                None::<&str>,
            )?;
            let quit =
                tauri::menu::MenuItem::with_id(app, "quit", "Quit companion", true, None::<&str>)?;
            let menu = tauri::menu::Menu::with_items(app, &[&open, &pause, &resume, &quit])?;
            let mut tray = tauri::tray::TrayIconBuilder::new()
                .tooltip("NobodyWorld Capture")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        let _ = show_inbox(app);
                    }
                    "quit" => app.exit(0),
                    "pause" | "resume" => {
                        let paused = event.id.as_ref() == "pause";
                        if let Some(state) = app.try_state::<RuntimeState>() {
                            if let Ok(mut store) = state.store.lock() {
                                let _ = store.call(
                                    &owner(),
                                    "settings.update",
                                    &json!({"paused":paused}),
                                );
                            }
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::DoubleClick {
                        button: tauri::tray::MouseButton::Left,
                        ..
                    } = event
                    {
                        let _ = show_inbox(tray.app_handle());
                    }
                });
            if let Some(image) = app.default_window_icon() {
                tray = tray.icon(image.clone());
            }
            tray.build(app)?;
            if !std::env::args().any(|arg| arg == "--background") {
                show_inbox(app.handle()).map_err(std::io::Error::other)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!());
    match result {
        Ok(app) => app.run(|_, _| {}),
        Err(error) => {
            eprintln!("Capture companion failed to start: {error}");
            std::process::exit(1);
        }
    }
}
