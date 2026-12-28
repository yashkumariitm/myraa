use serde::Serialize;
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

const SIDECAR_PORT: &str = "8766";
const NODE_PORT: &str = "3001";
const SIDECAR_HOST: &str = "127.0.0.1";

enum ActiveChild {
    Sidecar(CommandChild),
    Fallback(Child),
}

#[derive(Default)]
struct SidecarState {
    child: Option<ActiveChild>,
    node_child: Option<ActiveChild>,
    mode: String,
    node_mode: String,
    port: String,
    last_error: Option<String>,
}

fn port_is_listening(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok()
}

fn resolve_server_bundle(app: &AppHandle) -> Option<(PathBuf, PathBuf, PathBuf)> {
    let mut roots = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        roots.push(res_dir.join("resources"));
        roots.push(res_dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(macos_dir) = exe.parent() {
            if let Some(contents) = macos_dir.parent() {
                roots.push(contents.join("Resources/resources"));
                roots.push(contents.join("Resources"));
            }
        }
    }
    for root in roots {
        let server_cjs = root.join("server.cjs");
        if server_cjs.exists() {
            return Some((server_cjs, root.join("scripts"), root.join("dist")));
        }
    }
    None
}

#[derive(Clone)]
struct SharedSidecar(Arc<Mutex<SidecarState>>);

#[derive(Serialize)]
struct SidecarStatusPayload {
    running: bool,
    mode: String,
    url: String,
    last_error: Option<String>,
}

fn find_dev_fallback_script() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("scripts/dev_sidecar_fallback.sh"));
        candidates.push(cwd.join("../scripts/dev_sidecar_fallback.sh"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("../../../scripts/dev_sidecar_fallback.sh"));
            candidates.push(parent.join("../../../../scripts/dev_sidecar_fallback.sh"));
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

fn send_graceful_shutdown_http(port: &str) {
    // Use curl with short timeout to avoid adding reqwest/tokio dependencies to Rust shell
    let url = format!("http://{}:{}/shutdown", SIDECAR_HOST, port);
    let curl_bin = if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "/usr/bin/curl"
    };
    let _ = Command::new(curl_bin)
        .args(["-fsS", "-X", "POST", "--max-time", "1", &url])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn stop_sidecar(shared: &SharedSidecar) {
    let (py_child, node_child, port) = {
        let Ok(mut state) = shared.0.lock() else {
            return;
        };
        let port = if state.port.is_empty() {
            SIDECAR_PORT.to_string()
        } else {
            state.port.clone()
        };
        state.mode = "stopped".to_string();
        state.node_mode = "stopped".to_string();
        (state.child.take(), state.node_child.take(), port)
    };

    if py_child.is_some() {
        send_graceful_shutdown_http(&port);
        std::thread::sleep(Duration::from_millis(200));
    }

    if let Some(active) = py_child {
        match active {
            ActiveChild::Sidecar(c) => {
                let _ = c.kill();
            }
            ActiveChild::Fallback(mut c) => {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }

    if let Some(active) = node_child {
        match active {
            ActiveChild::Sidecar(c) => {
                let _ = c.kill();
            }
            ActiveChild::Fallback(mut c) => {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

fn start_node_bridge(app: &AppHandle, shared: &SharedSidecar) {
    // Respect an already-running external `npm run dev` on port 3001
    if port_is_listening(3001) {
        if let Ok(mut state) = shared.0.lock() {
            state.node_mode = "external-server".to_string();
        }
        return;
    }

    let Some((server_cjs, scripts_dir, dist_dir)) = resolve_server_bundle(app) else {
        if let Ok(mut state) = shared.0.lock() {
            state.node_mode = "bundle-missing".to_string();
        }
        return;
    };

    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().to_string());
    let env_dir = std::path::Path::new(&home)
        .join(".mayra")
        .to_string_lossy()
        .to_string();

    if let Ok(cmd) = app.shell().sidecar("mayra-node") {
        let spawn_res = cmd
            .args([server_cjs.to_string_lossy().to_string()])
            .env("NODE_ENV", "production")
            .env("PORT", NODE_PORT)
            .env("MYRAA_SCRIPTS_DIR", scripts_dir.to_string_lossy().to_string())
            .env("MYRAA_DIST_DIR", dist_dir.to_string_lossy().to_string())
            .env("MYRAA_ENV_DIR", &env_dir)
            .env("MYRAA_WORKSPACE_DIR", &home)
            .spawn();
        match spawn_res {
            Ok((_rx, child)) => {
                if let Ok(mut state) = shared.0.lock() {
                    state.node_child = Some(ActiveChild::Sidecar(child));
                    state.node_mode = "bundled-node".to_string();
                }
            }
            Err(err) => {
                if let Ok(mut state) = shared.0.lock() {
                    state.node_mode = "error".to_string();
                    state.last_error = Some(format!("Bundled Node bridge failed: {}", err));
                }
            }
        }
    }
}

fn start_sidecar(app: &AppHandle, shared: &SharedSidecar) {
    stop_sidecar(shared);

    // 0. Start standalone bundled Node bridge (server.cjs on 127.0.0.1:3001)
    start_node_bridge(app, shared);

    // Respect an already-running external Python sidecar on port 8766
    if port_is_listening(8766) {
        if let Ok(mut state) = shared.0.lock() {
            state.mode = "external-sidecar".to_string();
            state.port = SIDECAR_PORT.to_string();
        }
        return;
    }

    // 1. Try bundled Tauri externalBin (`binaries/mayra-backend-aarch64-apple-darwin`)
    if let Ok(cmd) = app.shell().sidecar("mayra-backend") {
        match cmd
            .args(["serve", "--host", SIDECAR_HOST, "--port", SIDECAR_PORT])
            .spawn()
        {
            Ok((_rx, child)) => {
                if let Ok(mut state) = shared.0.lock() {
                    state.child = Some(ActiveChild::Sidecar(child));
                    state.mode = "bundled-sidecar".to_string();
                    state.port = SIDECAR_PORT.to_string();
                    state.last_error = None;
                }
                return;
            }
            Err(err) => {
                if let Ok(mut state) = shared.0.lock() {
                    state.last_error = Some(format!("Bundled sidecar unavailable: {}", err));
                }
            }
        }
    }

    // 2. Dev-mode fallback: run local Python backend via scripts/dev_sidecar_fallback.sh (Unix) or python (Windows)
    #[cfg(not(target_os = "windows"))]
    if let Some(script) = find_dev_fallback_script() {
        match Command::new("/bin/bash")
            .arg(&script)
            .args(["serve", "--host", SIDECAR_HOST, "--port", SIDECAR_PORT])
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .spawn()
        {
            Ok(child) => {
                if let Ok(mut state) = shared.0.lock() {
                    state.child = Some(ActiveChild::Fallback(child));
                    state.mode = "dev-fallback".to_string();
                    state.port = SIDECAR_PORT.to_string();
                    state.last_error = None;
                }
            }
            Err(err) => {
                if let Ok(mut state) = shared.0.lock() {
                    state.mode = "error".to_string();
                    state.last_error = Some(format!("Fallback script failed: {}", err));
                }
            }
        }
        return;
    }

    #[cfg(target_os = "windows")]
    if let Ok(child) = Command::new("python")
        .args(["scripts/main.py", "serve", "--host", SIDECAR_HOST, "--port", SIDECAR_PORT])
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
    {
        if let Ok(mut state) = shared.0.lock() {
            state.child = Some(ActiveChild::Fallback(child));
            state.mode = "dev-fallback".to_string();
            state.port = SIDECAR_PORT.to_string();
            state.last_error = None;
        }
        return;
    }

    if let Ok(mut state) = shared.0.lock() {
        state.mode = "unavailable".to_string();
        state.last_error =
            Some("Neither bundled mayra-backend nor local Python fallback found.".to_string());
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn sidecar_status(shared: tauri::State<'_, SharedSidecar>) -> SidecarStatusPayload {
    if let Ok(state) = shared.0.lock() {
        let port = if state.port.is_empty() {
            SIDECAR_PORT
        } else {
            &state.port
        };
        return SidecarStatusPayload {
            running: state.child.is_some(),
            mode: state.mode.clone(),
            url: format!("http://{}:{}", SIDECAR_HOST, port),
            last_error: state.last_error.clone(),
        };
    }
    SidecarStatusPayload {
        running: false,
        mode: "unknown".to_string(),
        url: format!("http://{}:{}", SIDECAR_HOST, SIDECAR_PORT),
        last_error: Some("State lock error".to_string()),
    }
}

#[cfg(target_os = "macos")]
mod macos_ax {
    use std::ffi::c_void;
    use std::ptr;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: *const c_void;
        fn AXIsProcessTrusted() -> u8;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    pub fn is_trusted(prompt: bool) -> bool {
        unsafe {
            if !prompt {
                return AXIsProcessTrusted() != 0;
            }
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let dict = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            );
            if dict.is_null() {
                return AXIsProcessTrusted() != 0;
            }
            let trusted = AXIsProcessTrustedWithOptions(dict) != 0;
            CFRelease(dict);
            trusted
        }
    }

    pub fn open_accessibility_settings() {
        let _ = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .spawn();
    }
}

#[cfg(not(target_os = "macos"))]
mod macos_ax {
    pub fn is_trusted(_prompt: bool) -> bool {
        true
    }
    pub fn open_accessibility_settings() {}
}

#[tauri::command]
fn check_accessibility_permission() -> bool {
    macos_ax::is_trusted(false)
}

#[tauri::command]
fn request_accessibility_permission() -> bool {
    let trusted = macos_ax::is_trusted(true);
    if !trusted {
        macos_ax::open_accessibility_settings();
    }
    trusted
}

#[tauri::command]
fn restart_sidecar(app: AppHandle, shared: tauri::State<'_, SharedSidecar>) -> SidecarStatusPayload {
    start_sidecar(&app, shared.inner());
    sidecar_status(shared)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared_sidecar = SharedSidecar(Arc::new(Mutex::new(SidecarState {
        child: None,
        node_child: None,
        mode: "initializing".to_string(),
        node_mode: "initializing".to_string(),
        port: SIDECAR_PORT.to_string(),
        last_error: None,
    })));
    let sidecar_for_exit = shared_sidecar.clone();

    let app = tauri::Builder::default()
        .manage(shared_sidecar.clone())
        .plugin(tauri_plugin_shell::init())
        // Single-instance lock: focus existing Myraa window on second launch
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app);
        }))
        .invoke_handler(tauri::generate_handler![
            sidecar_status,
            restart_sidecar,
            check_accessibility_permission,
            request_accessibility_permission
        ])
        .setup(move |app| {
            // Build desktop tray icon + menu
            let show_item = MenuItem::with_id(app, "show", "Show Myraa", true, None::<&str>)?;
            let hide_item = MenuItem::with_id(app, "hide", "Hide to Tray", true, None::<&str>)?;
            #[cfg(target_os = "macos")]
            let ax_item = MenuItem::with_id(
                app,
                "accessibility",
                "Accessibility Permission…",
                true,
                None::<&str>,
            )?;
            #[cfg(target_os = "macos")]
            let scr_item = MenuItem::with_id(
                app,
                "screen_recording",
                "Screen Recording Permission…",
                true,
                None::<&str>,
            )?;
            let restart_item =
                MenuItem::with_id(app, "restart_sidecar", "Restart Backend", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Myraa", true, None::<&str>)?;
            #[cfg(target_os = "macos")]
            let menu = Menu::with_items(
                app,
                &[&show_item, &hide_item, &ax_item, &scr_item, &restart_item, &sep, &quit_item],
            )?;
            #[cfg(not(target_os = "macos"))]
            let menu = Menu::with_items(
                app,
                &[&show_item, &hide_item, &restart_item, &sep, &quit_item],
            )?;

            let tray_builder = TrayIconBuilder::with_id("myraa-tray")
                .menu(&menu)
                .tooltip("Myraa — Voice Assistant")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => focus_main_window(app),
                    "hide" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.hide();
                        }
                    }
                    "accessibility" => {
                        #[cfg(target_os = "macos")]
                        if !macos_ax::is_trusted(true) {
                            macos_ax::open_accessibility_settings();
                        }
                    }
                    "screen_recording" => {
                        #[cfg(target_os = "macos")]
                        let _ = std::process::Command::new("/usr/bin/open")
                            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
                            .spawn();
                    }
                    "restart_sidecar" => {
                        let shared = app.state::<SharedSidecar>();
                        start_sidecar(app, shared.inner());
                    }
                    "quit" => {
                        let shared = app.state::<SharedSidecar>();
                        stop_sidecar(shared.inner());
                        app.exit(0);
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
                        focus_main_window(tray.app_handle());
                    }
                });

            let tray_builder = if let Some(icon) = app.default_window_icon() {
                tray_builder.icon(icon.clone())
            } else {
                tray_builder
            };
            let _ = tray_builder.build(app)?;

            // Register Myraa officially in System Settings → Privacy & Security → Accessibility
            if !macos_ax::is_trusted(false) {
                let _ = macos_ax::is_trusted(true);
            }

            // Start bundled sidecar (or dev-mode Python fallback)
            start_sidecar(app.handle(), &shared_sidecar);
            Ok(())
        })
        // Hide to menu-bar tray on window close; full shutdown occurs via Tray -> Quit Myraa
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Myraa Tauri application");

    app.run(move |_app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            stop_sidecar(&sidecar_for_exit);
        }
        _ => {}
    });
}
