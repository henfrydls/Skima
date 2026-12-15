use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_shell::process::CommandChild;

mod backup;
mod packaging;
mod startup;
mod webview2;

/// Holds the sidecar child process so we can kill it on exit
struct SidecarState(Mutex<Option<CommandChild>>);

/// Why the local server could not be started, for the window to show (#171).
#[derive(Default)]
struct StartupError(Mutex<Option<String>>);

/// What one run of the sidecar reports while it starts: whether it already ended,
/// and the last line it printed about itself on stderr.
#[derive(Default)]
struct SidecarRun {
    exited: AtomicBool,
    last_error: Mutex<Option<String>>,
}

const SIDECAR_PORT: u16 = 11420;

/// Stop the sidecar right before the updater installs.
///
/// Auto-update on Windows fails with "Error opening file for writing" if
/// `skima-server.exe` is still alive when NSIS tries to overwrite it. The
/// app's normal exit handler kills the sidecar, but `kill()` only sends a
/// signal — Windows takes a few hundred ms to actually release the file lock,
/// and the installer doesn't wait that long.
///
/// The frontend calls this after the update is downloaded and right before it
/// is installed, and calls `restart_sidecar` if the install then fails.
#[tauri::command]
async fn prepare_for_update(state: State<'_, SidecarState>) -> Result<(), String> {
    // Take ownership of the child so the Exit handler doesn't try to kill it again
    let child = state.0.lock().unwrap().take();
    if let Some(child) = child {
        let _ = child.kill();
    }
    // Give Windows ~1.5s to flush handles and release the file lock on
    // skima-server.exe before the installer overwrites it.
    if cfg!(target_os = "windows") {
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(1500)))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Start the sidecar again after `prepare_for_update` when the install did not go
/// through, so the app keeps working. Does nothing while one is running.
/// Also the window's Retry after a failed start.
#[tauri::command]
async fn restart_sidecar(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || launch(&handle))
        .await
        .map_err(|e| e.to_string())?
}

/// The reason the local server is not running, if starting it failed.
#[tauri::command]
fn startup_error(state: State<'_, StartupError>) -> Option<String> {
    state.0.lock().unwrap().clone()
}

/// Free the port, start the sidecar and wait for it. Records the reason on failure
/// and clears it on success.
fn launch(app: &AppHandle) -> Result<(), String> {
    // One start at a time: a second one would find the first's server on the port
    // and stop it.
    static LAUNCHING: Mutex<()> = Mutex::new(());
    let _one_at_a_time = LAUNCHING.lock().unwrap_or_else(|e| e.into_inner());
    // A sidecar that is still running is kept (Retry pressed twice, or after an
    // update that did not stop it). One that ended is cleared on Terminated.
    if app.state::<SidecarState>().0.lock().unwrap().is_some() {
        return Ok(());
    }
    let result = startup::free_port(SIDECAR_PORT)
        .and_then(|()| start_sidecar(app))
        .and_then(|run| wait_for_sidecar(SIDECAR_PORT, 30, &run));
    if let Err(reason) = &result {
        eprintln!("[Skima] Local server failed to start: {reason}");
        // A process that started but never got ready is not left behind.
        if let Some(child) = app.state::<SidecarState>().0.lock().unwrap().take() {
            let _ = child.kill();
        }
    }
    *app.state::<StartupError>().0.lock().unwrap() = result.as_ref().err().cloned();
    result
}

/// Spawn the sidecar, log its output, and keep its handle for shutdown.
fn start_sidecar(app: &AppHandle) -> Result<Arc<SidecarRun>, String> {
    let db_path = get_db_path(app)?;
    let port = SIDECAR_PORT.to_string();

    println!("[Skima] DB path: {}", db_path);
    println!("[Skima] Starting sidecar on port {}", port);

    // Detect install source for the anonymous check-in
    let install_source = packaging::detect_install_source();
    let is_store = packaging::is_msix();

    println!("[Skima] Install source: {}", install_source);

    let mut sidecar_args = vec![
        "--db-path".to_string(),
        db_path,
        "--port".to_string(),
        port,
        "--install-source".to_string(),
        install_source.to_string(),
    ];
    if is_store {
        sidecar_args.push("--store-install".to_string());
    }

    let (mut rx, child) = app
        .shell()
        .sidecar("skima-server")
        .map_err(|e| e.to_string())?
        .args(&sidecar_args)
        .spawn()
        .map_err(|e| format!("Skima's local server could not be launched: {e}"))?;

    let run = Arc::new(SidecarRun::default());
    let events = Arc::clone(&run);
    let pid = child.pid();
    let app_events = app.clone();

    // Log sidecar stdout/stderr
    tauri::async_runtime::spawn(async move {
        use tauri_plugin_shell::process::CommandEvent;
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    let line = String::from_utf8_lossy(&line);
                    println!("[Sidecar] {}", line);
                }
                CommandEvent::Stderr(line) => {
                    let line = String::from_utf8_lossy(&line);
                    eprintln!("[Sidecar ERR] {}", line);
                    // The server's own messages carry this prefix; stack lines do not.
                    if let Some(message) = line.trim().strip_prefix("[Skima Server]") {
                        *events.last_error.lock().unwrap() = Some(message.trim().to_string());
                    }
                }
                CommandEvent::Terminated(payload) => {
                    events.exited.store(true, Ordering::SeqCst);
                    // Forget this child if it is still the one kept, so Retry can start
                    // a new one; and give the window a reason if it was not stopped
                    // on purpose (exit and prepare_for_update take the child first).
                    let state = app_events.state::<SidecarState>();
                    let mut kept = state.0.lock().unwrap();
                    if kept.as_ref().map(|c| c.pid()) == Some(pid) {
                        *kept = None;
                        drop(kept);
                        let reason =
                            startup::exited_message(events.last_error.lock().unwrap().as_deref());
                        *app_events.state::<StartupError>().0.lock().unwrap() = Some(reason);
                    }
                    println!(
                        "[Sidecar] Process terminated with code: {:?}, signal: {:?}",
                        payload.code, payload.signal
                    );
                }
                _ => {}
            }
        }
    });

    // Store child handle for cleanup
    *app.state::<SidecarState>().0.lock().unwrap() = Some(child);
    Ok(run)
}

/// Wait for the sidecar to accept connections. Stops early when the process ends.
fn wait_for_sidecar(port: u16, max_seconds: u32, run: &SidecarRun) -> Result<(), String> {
    for attempt in 1..=(max_seconds * 2) {
        if run.exited.load(Ordering::SeqCst) {
            return Err(startup::exited_message(
                run.last_error.lock().unwrap().as_deref(),
            ));
        }
        if startup::port_is_open(port) {
            println!("[Skima] Sidecar ready (check {attempt})");
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Err(format!(
        "Skima's local server did not start within {max_seconds} seconds."
    ))
}

/// Get the app data directory path for the SQLite database
fn get_db_path(app: &AppHandle) -> Result<String, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?;

    // Ensure directory exists
    std::fs::create_dir_all(&app_data)
        .map_err(|e| format!("failed to create app data dir: {e}"))?;

    let db_path = app_data.join("skima.db");
    Ok(db_path.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Store copy only: the NSIS installer installs WebView2, and a false positive there
    // would stop working installs from opening. Before the builder: no window exists yet.
    #[cfg(target_os = "windows")]
    if packaging::is_msix() && webview2::is_missing() {
        webview2::explain_and_exit();
    }

    tauri::Builder::default()
        // First: a second launch hands over to the running window and exits, before
        // it could start a second local server on the same port (#170).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            prepare_for_update,
            restart_sidecar,
            startup_error,
            backup::choose_backup_path,
            backup::write_backup
        ])
        .manage(SidecarState(Mutex::new(None)))
        .manage(StartupError::default())
        .manage(backup::PendingBackupPath::default())
        .setup(|app| {
            // Waits for the server before the window shows. A failure does not stop the
            // app: the window explains it and offers Retry (startup_error, restart_sidecar).
            let _ = launch(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Skima")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Graceful shutdown: kill the sidecar process
                let state: tauri::State<SidecarState> = app.state();
                let child = state.0.lock().unwrap().take();
                if let Some(child) = child {
                    println!("[Skima] Shutting down sidecar...");
                    let _ = child.kill();
                }
            }
        });
}
