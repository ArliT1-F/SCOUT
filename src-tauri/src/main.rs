//! SCOUT desktop app (the "shell").
//!
//! One app window, one overlay:
//!
//! * the **app window** — the whole of SCOUT for the operator: it starts on a splash shipped inside the app and,
//!   as soon as the local host answers, shows the host's app (`/app`: dashboard, control panel, every setting).
//!   There is exactly one; the dashboard and the control panel used to open in two separate windows. Closing it
//!   hides SCOUT to the **system tray** (or quits, if the app's Desktop setting says so): the tray icon reopens the
//!   window, switches the overlay and quits SCOUT — together with the host this app started — so nothing is ever
//!   left running with no way back short of Task Manager;
//! * the **overlay** — a transparent, click-through, always-on-top window that shows the host's `/game` page
//!   exactly over the CS2 window while CS2 is in the foreground, and is hidden otherwise.
//!
//! The overlay is switched on and off **from the app** (Desktop app → Overlay). Once a second the shell checks in
//! with the host (`POST /api/shell/heartbeat`, `scout_shell_core::remote`): it reports what it is doing and which
//! hotkeys it could register, and gets the switch, the hotkeys and any command (quit, show the window, reload the
//! overlay) back. The global hotkeys (F8 overlay, F9 app window, Ctrl+Shift+F8 quit by default) are a convenience
//! on top: they are chosen in the app, and the app says when one could not be registered — before, a hotkey that
//! some other program owned left the overlay with no off switch at all.
//!
//! A second launch does not start a second shell (two overlays, the second one's hotkeys refused): it brings the
//! running app window to the front instead.
//!
//! With `--require-link` (or `SCOUT_SHELL_REQUIRE_LINK=1`) the shell also asks the host whether this installation is
//! entitled to run, and draws nothing while the answer is an explicit refusal.
//!
//! It is an *external* window, in keeping with the rest of SCOUT: it never reads the game's memory, injects into it or
//! hooks it. It asks Windows where the CS2 window is and whether it is in front (the same questions a task switcher
//! asks), and draws its own window on top. CS2 must run in "Fullscreen Windowed" (borderless): a window cannot be
//! drawn over exclusive fullscreen.
//!
//! Every decision lives in `scout-shell-core` (tested without Tauri); this file observes, asks it, and acts.
#![cfg_attr(windows, windows_subsystem = "windows")]

mod win32;

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use scout_shell_core::config::host_port;
use scout_shell_core::licence::Licence;
use scout_shell_core::remote::{self, Hotkey, HotkeyState, OverlaySwitch, Reply, Report};
use scout_shell_core::{plan, Action, Prefs, Rect, ShellConfig, Target, Tracker};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const OVERLAY_LABEL: &str = "overlay";
/// The one app window. The label is kept from the launcher it grew out of, so capabilities keep matching.
const APP_LABEL: &str = "launcher";
/// The observer radar in a window of its own (the host's /radar page), opened from the app or a shortcut.
const RADAR_LABEL: &str = "radar";
const VERSION: &str = env!("CARGO_PKG_VERSION");
/// The host this app started, if it started one, so leaving SCOUT can put the machine back the way it found it — a
/// host the app did not start is never touched. A static (not thread-local) so that every way out — the tray, the
/// app's Quit button, the quit hotkey — can stop it from whichever thread it runs on.
static STARTED_HOST: Mutex<Option<Child>> = Mutex::new(None);
const TRAY_ID: &str = "scout";
/// If the event loop has not let the process go this long after Quit, it is ended outright: quitting SCOUT must
/// never need Task Manager.
const QUIT_DEADLINE: Duration = Duration::from_secs(3);
/// How long between licence re-checks while the shell is running.
const LICENCE_POLL: Duration = Duration::from_secs(60);
/// How often the shell checks in with the host. A change in the app reaches the overlay within this.
const HEARTBEAT: Duration = Duration::from_secs(1);
/// A hotkey that could not be registered is tried again this often, in case the program holding it let go.
const HOTKEY_RETRY_BEATS: u32 = 15;

fn log(message: &str) {
    eprintln!("[scout-shell] {message}");
}

/// State shared by the poller, the check-in thread and the hotkey handlers.
struct Shared {
    overlay: Mutex<OverlaySwitch>,
    /// Wakes the poller so a switch takes effect at once, not at the next poll.
    poll_wake: Mutex<Sender<()>>,
    /// Wakes the check-in thread so a hotkey press reaches the app at once.
    beat_wake: Mutex<Sender<()>>,
    overlay_visible: AtomicBool,
    game: Mutex<&'static str>,
    licence_blocked: AtomicBool,
    hotkeys: Mutex<HotkeyTable>,
    /// Closing the app window hides SCOUT to the tray (the default) instead of quitting.
    close_to_tray: AtomicBool,
    /// The tray menu's "Overlay over CS2" tick, kept in step with the switch however it changes.
    tray_overlay: Mutex<Option<CheckMenuItem<Wry>>>,
    /// The radar window's switch (the app, its shortcut, the tray, or its own ✕), and its tray tick.
    radar: Mutex<OverlaySwitch>,
    tray_radar: Mutex<Option<CheckMenuItem<Wry>>>,
    /// Where the radar window is now, and where the host last heard it was.
    radar_rect: Mutex<Option<Rect>>,
    radar_rect_reported: Mutex<Option<Rect>>,
    radar_on_top: AtomicBool,
    /// Shortcut presses for the host (toggle-autozoom), sent with the next check-in.
    actions: Mutex<Vec<&'static str>>,
}

#[derive(Default)]
struct HotkeyTable {
    /// What is registered with the OS right now, per action.
    registered: HashMap<Hotkey, String>,
    /// What the app is told: the key wanted and whether it is registered.
    state: HashMap<Hotkey, HotkeyState>,
}

impl Shared {
    fn wake_poller(&self) {
        if let Ok(sender) = self.poll_wake.lock() {
            let _ = sender.send(());
        }
    }
    fn wake_heartbeat(&self) {
        if let Ok(sender) = self.beat_wake.lock() {
            let _ = sender.send(());
        }
    }
    fn overlay_enabled(&self) -> bool {
        self.overlay.lock().map(|switch| switch.enabled()).unwrap_or(true)
    }
    /// The overlay switch from the keyboard or the tray: flip it here at once, and tell the app on the next check-in.
    fn toggle_overlay(&self, how: &str) {
        let now_enabled = self.overlay.lock().map(|mut switch| switch.toggle()).unwrap_or(true);
        log(&format!("overlay {} ({how})", if now_enabled { "on" } else { "off" }));
        self.overlay_changed();
        self.wake_heartbeat();
    }
    /// The radar window from its shortcut or the tray: flip it here, and let the check-in open or close it.
    fn toggle_radar(&self, how: &str) {
        let now_open = self.radar.lock().map(|mut switch| switch.toggle()).unwrap_or(false);
        log(&format!("radar window {} ({how})", if now_open { "on" } else { "off" }));
        self.radar_changed();
        self.wake_heartbeat();
    }
    fn radar_changed(&self) {
        let open = self.radar.lock().map(|switch| switch.enabled()).unwrap_or(false);
        if let Ok(item) = self.tray_radar.lock() {
            if let Some(item) = item.as_ref() {
                let _ = item.set_checked(open);
            }
        }
    }
    /// Whatever changed the switch: redraw now, and keep the tray's tick honest.
    fn overlay_changed(&self) {
        self.wake_poller();
        let enabled = self.overlay_enabled();
        if let Ok(item) = self.tray_overlay.lock() {
            if let Some(item) = item.as_ref() {
                let _ = item.set_checked(enabled);
            }
        }
    }
}

/// Closing the app window hides SCOUT to the tray (the overlay keeps running; the tray icon opens the window again or
/// quits), or quits outright when the app's Desktop setting says so. Never what it was: the window gone, the hidden
/// overlay window keeping the process — and the host — alive with no way back short of Task Manager.
fn on_app_window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() == RADAR_LABEL {
        on_radar_window_event(window, event);
        return;
    }
    if window.label() != APP_LABEL {
        return;
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let to_tray = window.app_handle().try_state::<Arc<Shared>>().map(|shared| shared.close_to_tray.load(Ordering::SeqCst)).unwrap_or(false);
            if to_tray {
                api.prevent_close();
                let _ = window.hide();
                log("the app window was closed: SCOUT keeps running in the system tray (right-click the tray icon to quit)");
            } else {
                quit(window.app_handle(), "the app window was closed");
            }
        }
        // However the window went (a close the handler above did not get to see), SCOUT does not stay behind it.
        WindowEvent::Destroyed => quit(window.app_handle(), "the app window is gone"),
        _ => {}
    }
}

/// The radar window closed with its own ✕ is the radar switched off (the app shows it), and wherever the operator
/// moves or resizes it is where it opens next time.
fn on_radar_window_event(window: &tauri::Window, event: &WindowEvent) {
    let Some(shared) = window.app_handle().try_state::<Arc<Shared>>() else { return };
    match event {
        WindowEvent::CloseRequested { .. } => {
            if shared.radar.lock().map(|mut switch| switch.set(false)).unwrap_or(false) {
                log("radar window closed");
                shared.radar_changed();
                shared.wake_heartbeat();
            }
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if window.is_minimized().unwrap_or(false) {
                return;
            }
            if let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) {
                if let Ok(mut rect) = shared.radar_rect.lock() {
                    *rect = Some(Rect::new(position.x, position.y, size.width, size.height));
                }
            }
        }
        _ => {}
    }
}

/// Open or close the radar window to match its switch, keep it on top (or not), and put a new one where the last
/// one was left.
fn sync_radar_window(app: &AppHandle, shared: &Arc<Shared>, config: &ShellConfig, on_top: bool, place: Option<Rect>) {
    let wanted = shared.radar.lock().map(|switch| switch.enabled()).unwrap_or(false);
    let existing = app.get_webview_window(RADAR_LABEL);
    match (wanted, existing) {
        (false, Some(window)) => {
            let _ = window.close();
        }
        (true, Some(window)) => {
            if shared.radar_on_top.swap(on_top, Ordering::SeqCst) != on_top {
                let _ = window.set_always_on_top(on_top);
            }
        }
        (true, None) => {
            let Ok(mut url) = tauri::Url::parse(&config.panel_url) else { return };
            url.set_path("/radar");
            url.set_query(None);
            let built = WebviewWindowBuilder::new(app, RADAR_LABEL, WebviewUrl::External(url))
                .title("SCOUT radar")
                .inner_size(520.0, 520.0)
                .min_inner_size(160.0, 160.0)
                .resizable(true)
                .always_on_top(on_top)
                .focused(false)
                .visible(false)
                .build();
            match built {
                Ok(window) => {
                    shared.radar_on_top.store(on_top, Ordering::SeqCst);
                    if let Some(rect) = place {
                        let _ = window.set_size(PhysicalSize::new(rect.width, rect.height));
                        let _ = window.set_position(PhysicalPosition::new(rect.x, rect.y));
                    }
                    let _ = window.show();
                    log("radar window open");
                }
                Err(error) => log(&format!("could not open the radar window: {error}")),
            }
        }
        (false, None) => {}
    }
}

/// Run the update installer the host downloaded and verified (server/updates.ts), then quit so it can replace
/// the program files. Inno Setup's /SILENT shows only a progress window; /RELAUNCH=1 starts SCOUT again when
/// it is done (installer/scout.iss), with the port and tokens this machine already uses.
fn install_update(app: &AppHandle, installer: Option<&str>) {
    let Some(installer) = installer else {
        log("install update: the host sent no installer");
        return;
    };
    let Some(data) = data_dir() else {
        log("install update: no SCOUT data directory on this machine, so no installer is trusted");
        return;
    };
    let updates = data.join("config").join("updates");
    if !remote::allowed_installer(installer, &updates.to_string_lossy()) || !std::path::Path::new(installer).is_file() {
        log(&format!("install update: refused {installer} — only a downloaded installer in {} is run", updates.display()));
        return;
    }
    let mut command = Command::new(installer);
    command.args(["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS", "/RELAUNCH=1"]);
    match command.spawn() {
        Ok(_) => quit(app, "installing an update"),
        Err(error) => log(&format!("install update: could not start {installer}: {error}")),
    }
}

/// Leave SCOUT: stop the host this app started, end the event loop, and make sure the process really goes.
fn quit(app: &AppHandle, why: &str) {
    log(&format!("quitting SCOUT ({why})"));
    stop_host_started_here();
    let _ = std::thread::Builder::new().name("scout-shell-quit".into()).spawn(|| {
        std::thread::sleep(QUIT_DEADLINE);
        log("SCOUT did not close in time: ending the process");
        std::process::exit(0);
    });
    app.exit(0);
}

/// The tray icon: the way back to a hidden window, and the way out. Left click opens SCOUT; the menu also switches
/// the overlay and quits.
fn build_tray(app: &AppHandle, shared: &Arc<Shared>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open SCOUT", true, None::<&str>)?;
    let overlay = CheckMenuItem::with_id(app, "overlay", "Overlay over CS2", true, shared.overlay_enabled(), None::<&str>)?;
    let radar_open = shared.radar.lock().map(|switch| switch.enabled()).unwrap_or(false);
    let radar = CheckMenuItem::with_id(app, "radar", "Radar window", true, radar_open, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit SCOUT", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &overlay, &radar, &separator, &quit_item])?;
    if let Ok(mut slot) = shared.tray_overlay.lock() {
        *slot = Some(overlay);
    }
    if let Ok(mut slot) = shared.tray_radar.lock() {
        *slot = Some(radar);
    }
    let menu_shared = Arc::clone(shared);
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("SCOUT")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => show_app_window(app),
            "overlay" => menu_shared.toggle_overlay("tray"),
            "radar" => menu_shared.toggle_radar("tray"),
            "quit" => quit(app, "tray"),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_app_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn main() {
    win32::attach_parent_console();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let installed_url = data_dir()
        .and_then(|data| read_trimmed(&data.join("port.txt")))
        .and_then(|port| port.parse::<u16>().ok())
        .filter(|port| *port > 0)
        .map(|port| format!("http://127.0.0.1:{port}/game"));
    let config = ShellConfig::parse(args, |key| {
        std::env::var(key).ok().or_else(|| if key == "SCOUT_URL" { installed_url.clone() } else { None })
    });
    for warning in &config.warnings {
        log(warning);
    }
    if config.always {
        log(&format!("--always: covering {},{} {}x{} permanently", config.rect.x, config.rect.y, config.rect.width, config.rect.height));
    } else {
        log(&format!("following the window \"{}\" (class \"{}\"), overlay {}", config.title, config.class, config.url));
    }

    let result = tauri::Builder::default()
        // First, so a second launch is turned away before it builds a single window or grabs a hotkey.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            log("SCOUT is already running: bringing its window to the front");
            show_app_window(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_window_event(on_app_window_event)
        .setup(move |app| {
            // The overlay starts on a blank, transparent page shipped inside the app (`ui/index.html`) and hidden. The
            // overlay page is only loaded once the host answers, so a host that is not up yet shows nothing at all
            // instead of a browser error page over the game.
            let overlay = WebviewWindowBuilder::new(app, OVERLAY_LABEL, WebviewUrl::App("index.html".into()))
                .title("SCOUT overlay")
                .transparent(true)
                .decorations(false)
                // `shadow(true)` would give an undecorated Windows window a 1 px white border.
                .shadow(false)
                .resizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                // Never take keyboard focus from the game: not when created, not when shown.
                .focused(false)
                .focusable(false)
                .visible(false)
                .inner_size(1280.0, 720.0)
                .position(0.0, 0.0)
                .build()?;
            // Click-through: mouse input goes to the game underneath. Set again on every show (see the poller): GTK
            // (a Linux development run) panics if it is set on a window that has never been shown, which took the
            // whole event loop down with it — no close, no tray, no quit.
            #[cfg(windows)]
            overlay.set_ignore_cursor_events(true)?;

            let (poll_wake, poll_woken) = mpsc::channel::<()>();
            let (beat_wake, beat_woken) = mpsc::channel::<()>();
            let shared = Arc::new(Shared {
                overlay: Mutex::new(OverlaySwitch::default()),
                poll_wake: Mutex::new(poll_wake),
                beat_wake: Mutex::new(beat_wake),
                overlay_visible: AtomicBool::new(false),
                game: Mutex::new("none"),
                licence_blocked: AtomicBool::new(false),
                hotkeys: Mutex::new(HotkeyTable::default()),
                close_to_tray: AtomicBool::new(true),
                tray_overlay: Mutex::new(None),
                radar: Mutex::new(OverlaySwitch::new(false)),
                tray_radar: Mutex::new(None),
                radar_rect: Mutex::new(None),
                radar_rect_reported: Mutex::new(None),
                radar_on_top: AtomicBool::new(true),
                actions: Mutex::new(Vec::new()),
            });
            app.manage(Arc::clone(&shared));
            // The app window: the splash first, the host's app once it answers (see the poller).
            let app_window = if config.panel {
                let splash = format!("launcher.html?host={}", query_value(&config.panel_url));
                let built = WebviewWindowBuilder::new(app, APP_LABEL, WebviewUrl::App(splash.into()))
                    .title("SCOUT")
                    .decorations(true)
                    .resizable(true)
                    .always_on_top(false)
                    .skip_taskbar(false)
                    .focused(true)
                    .visible(true)
                    .inner_size(1440.0, 900.0)
                    .min_inner_size(900.0, 600.0)
                    .center()
                    .build();
                match built {
                    Ok(window) => {
                        // Closing it is handled by `on_app_window_event` (registered on the builder).
                        Some(window)
                    }
                    Err(error) => {
                        // An overlay-only shell is a working shell: report it and carry on.
                        log(&format!("could not create the app window: {error}"));
                        None
                    }
                }
            } else {
                None
            };


            if let Err(error) = build_tray(app.handle(), &shared) {
                // Without a tray, closing the window must quit, or SCOUT would be stranded out of sight.
                log(&format!("could not create the tray icon: {error} — closing the window will quit SCOUT"));
                shared.close_to_tray.store(false, Ordering::SeqCst);
            }

            // The hotkeys from the command line / environment, until the host sends the ones chosen in the app.
            let initial = [
                (Hotkey::Overlay, config.hotkey.clone()),
                (Hotkey::App, if config.panel { config.panel_hotkey.clone() } else { String::new() }),
                (Hotkey::Quit, config.quit_hotkey.clone()),
            ];
            sync_hotkeys(app.handle(), &shared, &initial, true);

            // The licence gate. Without --require-link nothing here runs.
            let licence_gate = if config.require_link {
                let state = Arc::new(AtomicBool::new(true));
                let checked = overlay.clone();
                let gate_config = config.clone();
                let gate_state = Arc::clone(&state);
                let gate_shared = Arc::clone(&shared);
                std::thread::Builder::new().name("scout-shell-licence".into()).spawn(move || {
                    let mut first = true;
                    loop {
                        let licence = check_licence(&gate_config.url, first);
                        first = false;
                        let allowed = !licence.refuses();
                        gate_state.store(allowed, Ordering::SeqCst);
                        gate_shared.licence_blocked.store(!allowed, Ordering::SeqCst);
                        if !allowed {
                            log(&format!("licence: {} — {}", licence.state, licence.describe()));
                            let _ = checked.hide();
                        }
                        std::thread::sleep(LICENCE_POLL);
                    }
                })?;
                Some(state)
            } else {
                None
            };

            // The installed app is the whole of SCOUT as far as an observer is concerned, so it brings the host up
            // itself when one ships next to it.
            if config.start_host {
                start_host_if_needed(&config);
            }

            {
                let handle = app.handle().clone();
                let shared = Arc::clone(&shared);
                let config = config.clone();
                let overlay = overlay.clone();
                std::thread::Builder::new()
                    .name("scout-shell-heartbeat".into())
                    .spawn(move || heartbeat_loop(handle, shared, config, overlay, beat_woken))?;
            }

            let config = config.clone();
            std::thread::Builder::new()
                .name("scout-shell-poll".into())
                .spawn(move || poll_loop(overlay, app_window, config, shared, licence_gate, poll_woken))?;
            Ok(())
        })
        .build(tauri::generate_context!());

    let app = match result {
        Ok(app) => app,
        Err(error) => {
            log(&format!("stopped with an error: {error}"));
            std::process::exit(1);
        }
    };
    app.run(|_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            stop_host_started_here();
        }
    });
}

/// Bring the app window up from wherever it is: hidden with the hotkey, minimised, or behind something.
fn show_app_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(APP_LABEL) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The app hotkey: hide the window when it is in front, bring it up otherwise.
fn toggle_app_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(APP_LABEL) else { return };
    let visible = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    if visible {
        log("app window hidden (hotkey)");
        let _ = window.hide();
    } else {
        log("app window shown (hotkey)");
        show_app_window(app);
    }
}

/// Make the registered hotkeys match `wanted`. Keys that changed are unregistered first, so two actions can swap
/// keys in one go. A key that failed before is tried again when `retry` is set.
fn sync_hotkeys(app: &AppHandle, shared: &Arc<Shared>, wanted: &[(Hotkey, String)], retry: bool) {
    let Ok(mut table) = shared.hotkeys.lock() else { return };
    let shortcuts = app.global_shortcut();
    // 1. Let go of every key whose action now wants a different one.
    for (which, key) in wanted {
        if let Some(current) = table.registered.get(which).cloned() {
            if !current.eq_ignore_ascii_case(key) {
                if let Err(error) = shortcuts.unregister(current.as_str()) {
                    log(&format!("could not release the {} hotkey {current}: {error}", which.name()));
                }
                table.registered.remove(which);
            }
        }
    }
    // 2. Register what is wanted and not registered yet.
    for (which, key) in wanted {
        if table.registered.contains_key(which) {
            continue;
        }
        if key.is_empty() {
            table.state.insert(*which, HotkeyState { key: String::new(), ok: true, error: None });
            continue;
        }
        let previous = table.state.get(which).cloned();
        let unchanged_failure = previous.as_ref().map(|state| !state.ok && state.key == *key).unwrap_or(false);
        if unchanged_failure && !retry {
            continue;
        }
        let shared_for_handler = Arc::clone(shared);
        let which_for_handler = *which;
        let result = shortcuts.on_shortcut(key.as_str(), move |app, _shortcut, event| {
            if !matches!(event.state(), ShortcutState::Pressed) {
                return;
            }
            match which_for_handler {
                Hotkey::Overlay => shared_for_handler.toggle_overlay("hotkey"),
                Hotkey::App => toggle_app_window(app),
                Hotkey::Quit => quit(app, "hotkey"),
                Hotkey::Radar => shared_for_handler.toggle_radar("hotkey"),
                Hotkey::Autozoom => {
                    log("radar autozoom toggled (hotkey)");
                    if let Ok(mut actions) = shared_for_handler.actions.lock() {
                        actions.push("toggle-autozoom");
                    }
                    shared_for_handler.wake_heartbeat();
                }
            }
        });
        let state = match result {
            Ok(()) => {
                table.registered.insert(*which, key.clone());
                log(&format!("{} hotkey: {key}", which.name()));
                HotkeyState { key: key.clone(), ok: true, error: None }
            }
            Err(error) => {
                let message = error.to_string();
                if previous.as_ref().and_then(|state| state.error.as_deref()) != Some(message.as_str()) {
                    log(&format!(
                        "could not register the {} hotkey \"{key}\": {message} — use the switch in the app, or pick another key there",
                        which.name()
                    ));
                }
                HotkeyState { key: key.clone(), ok: false, error: Some(message) }
            }
        };
        table.state.insert(*which, state);
    }
}

/// Once a second: tell the host what the shell is doing, and take the app's switches, hotkeys and commands back.
fn heartbeat_loop(app: AppHandle, shared: Arc<Shared>, config: ShellConfig, overlay: WebviewWindow, woken: Receiver<()>) {
    let Some((host, port)) = host_port(&config.url) else {
        log("the overlay address has no host: the app cannot control this shell");
        return;
    };
    let mut beats: u32 = 0;
    let mut connected = false;
    loop {
        beats = beats.wrapping_add(1);
        let (sent_presses, overlay_set) = shared.overlay.lock().map(|switch| switch.outgoing()).unwrap_or((0, None));
        let (sent_radar, radar_window_set) = shared.radar.lock().map(|switch| switch.outgoing()).unwrap_or((0, None));
        let radar_rect = {
            let now = shared.radar_rect.lock().ok().and_then(|rect| *rect);
            let told = shared.radar_rect_reported.lock().ok().and_then(|rect| *rect);
            if now != told { now } else { None }
        };
        let actions: Vec<&'static str> = shared.actions.lock().map(|mut actions| actions.drain(..).collect()).unwrap_or_default();
        let hotkeys = shared
            .hotkeys
            .lock()
            .map(|table| {
                [Hotkey::Overlay, Hotkey::App, Hotkey::Quit, Hotkey::Radar, Hotkey::Autozoom]
                    .into_iter()
                    .filter_map(|which| table.state.get(&which).map(|state| (which, state.clone())))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let report = Report {
            version: VERSION.into(),
            overlay_visible: shared.overlay_visible.load(Ordering::SeqCst),
            game: shared.game.lock().map(|game| *game).unwrap_or("none"),
            app_visible: app.get_webview_window(APP_LABEL).and_then(|window| window.is_visible().ok()).unwrap_or(false),
            licence_blocked: shared.licence_blocked.load(Ordering::SeqCst),
            hotkeys,
            overlay_set,
            radar_visible: app.get_webview_window(RADAR_LABEL).and_then(|window| window.is_visible().ok()).unwrap_or(false),
            radar_window_set,
            radar_rect,
            actions: actions.clone(),
        };
        let reply = http_post_json(&host, port, "/api/shell/heartbeat", &report.to_json()).and_then(|body| Reply::parse(&body));
        match reply {
            Some(reply) => {
                if !connected {
                    connected = true;
                    log("connected to the SCOUT host: the overlay and hotkeys follow the app's Desktop settings");
                }
                if radar_rect.is_some() {
                    if let Ok(mut told) = shared.radar_rect_reported.lock() {
                        *told = radar_rect;
                    }
                }
                if shared.radar.lock().map(|mut switch| switch.apply_value(sent_radar, reply.revision, reply.radar_window)).unwrap_or(false) {
                    shared.radar_changed();
                }
                sync_radar_window(&app, &shared, &config, reply.radar_on_top, reply.radar_rect);
                let changed = shared.overlay.lock().map(|mut switch| switch.apply(sent_presses, &reply)).unwrap_or(false);
                if changed {
                    log(if shared.overlay_enabled() { "overlay on (from the app)" } else { "overlay off (from the app)" });
                    shared.overlay_changed();
                }
                // Only a working tray may keep SCOUT alive out of sight (see build_tray's fallback).
                let tray_ok = shared.tray_overlay.lock().map(|item| item.is_some()).unwrap_or(false);
                shared.close_to_tray.store(reply.close_to_tray && tray_ok, Ordering::SeqCst);
                let wanted: Vec<(Hotkey, String)> =
                    reply.hotkeys().into_iter().map(|(which, key)| (which, if which == Hotkey::App && !config.panel { String::new() } else { key.to_string() })).collect();
                sync_hotkeys(&app, &shared, &wanted, beats % HOTKEY_RETRY_BEATS == 0);
                for command in &reply.commands {
                    match command {
                        remote::Command::Quit => quit(&app, "from the app"),
                        remote::Command::ShowApp => show_app_window(&app),
                        remote::Command::InstallUpdate => install_update(&app, reply.update_installer.as_deref()),
                        remote::Command::ReloadOverlay => {
                            log("reloading the overlay page (from the app)");
                            let _ = overlay.eval("location.reload()");
                        }
                    }
                }
            }
            None => {
                // Not delivered: the presses go with the next check-in instead.
                if !actions.is_empty() {
                    if let Ok(mut pending) = shared.actions.lock() {
                        pending.extend(actions);
                    }
                }
                if connected {
                    connected = false;
                    log("lost the SCOUT host: the overlay keeps its last switch and the hotkeys keep working");
                }
            }
        }
        match woken.recv_timeout(HEARTBEAT) {
            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(HEARTBEAT),
        }
    }
}

fn game_state(target: Option<&Target>, always: bool) -> &'static str {
    if always {
        return "always";
    }
    match target {
        None => "none",
        Some(target) if target.minimized => "minimized",
        Some(target) if target.foreground => "foreground",
        Some(_) => "background",
    }
}

/// Once per poll: make sure the pages are loaded, ask Windows about the game, let the core decide, apply it.
fn poll_loop(
    window: WebviewWindow,
    app_window: Option<WebviewWindow>,
    config: ShellConfig,
    shared: Arc<Shared>,
    licence: Option<Arc<AtomicBool>>,
    woken: Receiver<()>,
) {
    let mut finder = win32::GameFinder::new(&config.title, &config.class);
    let mut tracker = Tracker::new(config.hide_after_polls());
    let mut overlay_loaded = false;
    let mut app_loaded = false;
    let mut told_off_air = false;
    let interval = Duration::from_millis(config.poll_ms);
    loop {
        // Navigation is native: the bundled splash has a different origin and cannot fetch the host API under the
        // browser's CORS rules. The app opens on /app, the dashboard; the control panel is one click away in the
        // same window.
        if !app_loaded {
            if let Some(app_window) = &app_window {
                if let Some((host, port)) = host_port(&config.panel_url) {
                    if http_get(&host, port, "/healthz").map(|body| body.contains("\"ok\":true")).unwrap_or(false) {
                        if let Ok(mut address) = tauri::Url::parse(&config.panel_url) {
                            address.set_path("/app");
                            address.set_query(None);
                            address.set_fragment(None);
                            app_loaded = load_page(app_window, address.as_str(), "SCOUT app");
                        }
                    }
                }
            }
        }
        if !overlay_loaded {
            overlay_loaded = load_page(&window, &config.url, "overlay");
        }
        let allowed = licence.as_ref().map(|state| state.load(Ordering::SeqCst)).unwrap_or(true);
        // A refusal that arrived while the shell was running puts the overlay away, and says so once.
        if !allowed {
            if !told_off_air {
                told_off_air = true;
                log("licence refused: the overlay stays hidden until the installation is linked again");
            }
        } else {
            told_off_air = false;
        }
        let prefs = Prefs { enabled: shared.overlay_enabled() && allowed, always: config.always, fallback: config.rect };
        let target = if config.always { None } else { finder.snapshot() };
        if let Ok(mut game) = shared.game.lock() {
            *game = game_state(target.as_ref(), config.always);
        }
        match tracker.apply(plan(target.as_ref(), &prefs)) {
            Some(Action::Show(rect)) => {
                place(&window, rect);
                // Something else may have pushed the overlay down the z-order while it was hidden.
                if let Err(error) = window.set_always_on_top(true) {
                    log(&format!("set_always_on_top failed: {error}"));
                }
                if let Err(error) = window.show() {
                    log(&format!("show failed: {error}"));
                }
                if let Err(error) = window.set_ignore_cursor_events(true) {
                    log(&format!("click-through failed: {error}"));
                }
            }
            Some(Action::Move(rect)) => place(&window, rect),
            Some(Action::Hide) => {
                if let Err(error) = window.hide() {
                    log(&format!("hide failed: {error}"));
                }
            }
            None => {}
        }
        shared.overlay_visible.store(tracker.is_shown(), Ordering::SeqCst);
        match woken.recv_timeout(interval) {
            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(interval),
        }
    }
}

/// Position and size are physical pixels, the unit Windows reports the game's client area in.
fn place(window: &WebviewWindow, rect: Rect) {
    if let Err(error) = window.set_size(PhysicalSize::new(rect.width, rect.height)) {
        log(&format!("set_size failed: {error}"));
    }
    if let Err(error) = window.set_position(PhysicalPosition::new(rect.x, rect.y)) {
        log(&format!("set_position failed: {error}"));
    }
}

/// Where the installer puts an operator's data, and the files the installed shortcuts read. Kept in step with
/// `installer/launcher/scout-host.cmd` and `installer/scout.iss` (`{#DataDir}`).
fn data_dir() -> Option<std::path::PathBuf> {
    let appdata = std::env::var("APPDATA").ok()?;
    let dir = std::path::Path::new(&appdata).join("SCOUT");
    dir.is_dir().then_some(dir)
}

fn read_trimmed(file: &std::path::Path) -> Option<String> {
    let value = fs::read_to_string(file).ok()?.trim().to_string();
    (!value.is_empty()).then_some(value)
}

/// Percent-encodes a value for a query string: everything but unreserved characters.
fn query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 3);
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The program files root: `app-root.txt` in the data directory (written by the installer, and what the shortcuts
/// use), or this executable's own parent directory as a fallback.
fn program_root(data: &std::path::Path) -> Option<std::path::PathBuf> {
    if let Some(root) = read_trimmed(&data.join("app-root.txt")) {
        let path = std::path::PathBuf::from(root);
        if path.join("host").join("server").join("index.js").is_file() {
            return Some(path);
        }
        // Historic app-root.txt points at {app}/host (the smoke-test layout). Normalize to the program-files root
        // {app} so runtime/node.exe and host/server/index.js resolve, and support a direct layout if it exists.
        if path.join("server").join("index.js").is_file() {
            if let Some(parent) = path.parent() {
                if parent.join("host").join("server").join("index.js").is_file() || parent.join("runtime").join("node.exe").is_file() {
                    return Some(parent.to_path_buf());
                }
            }
            return Some(path);
        }
    }
    let exe = std::env::current_exe().ok()?;
    let host_dir = exe.parent()?;
    // {app}\host\scout-shell.exe -> {app}
    let root = host_dir.parent()?.to_path_buf();
    root.join("host").join("server").join("index.js").is_file().then_some(root)
}

/// Start the host that ships next to the app, unless one is already answering where the overlay is pointed.
fn start_host_if_needed(config: &ShellConfig) -> Option<()> {
    let Some((host, port)) = host_port(&config.url) else { return None };
    // An app pointed at a host on another machine must not start a second one here.
    let local = matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]");
    if !local {
        log(&format!("the host is {host}: the app only starts a host that runs on this machine"));
        return None;
    }
    if reachable(&host, port) {
        log(&format!("a SCOUT host is already answering on port {port}; using it"));
        return None;
    }
    let data = data_dir()?;
    let root = program_root(&data)?;
    let port = port.to_string();
    let node = root.join("runtime").join("node.exe");
    let entry = root.join("host").join("server").join("index.js");
    if !node.is_file() || !entry.is_file() {
        log("no bundled host next to this app; not starting one");
        return None;
    }
    // The host log: the console an operator would have had, in a file they can attach to a message.
    // Trimmed at 1 MB so a long event cannot fill a disk with routing lines.
    let log_path = data.join("scout-host.log");
    if fs::metadata(&log_path).map(|meta| meta.len() > 1_000_000).unwrap_or(false) {
        let _ = fs::write(&log_path, b"");
    }
    let log_file = fs::OpenOptions::new().create(true).append(true).open(&log_path).ok();
    let mut command = Command::new(&node);
    command
        .arg(&entry)
        // The host keeps config/, public/uploads/ and recordings/ in the working directory.
        .current_dir(&data)
        .env("NODE_ENV", "production")
        .env("SCOUT_SURFACE", "host")
        .env("PORT", &port)
        .env("SCOUT_APP_ROOT", &root)
        .env("SCOUT_PID_FILE", data.join("scout.pid"))
        .stdin(Stdio::null());
    for (file, variable) in [
        ("gsi_token.txt", "GSI_TOKEN"),
        ("panel_token.txt", "SCOUT_PANEL_TOKEN"),
        ("remote.txt", "SCOUT_REMOTE"),
        ("beta_api_url.txt", "SCOUT_BETA_API_URL"),
        ("beta_api_key.txt", "SCOUT_BETA_API_KEY"),
        ("platform_url.txt", "SCOUT_PLATFORM_URL"),
        ("require_licence.txt", "SCOUT_REQUIRE_LICENCE"),
    ] {
        if let Some(value) = read_trimmed(&data.join(file)) {
            command.env(variable, value);
        }
    }
    match log_file {
        Some(file) => {
            let clone = file.try_clone();
            command.stdout(Stdio::from(file));
            if let Ok(clone) = clone {
                command.stderr(Stdio::from(clone));
            } else {
                command.stderr(Stdio::null());
            }
        }
        None => {
            command.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    // No console window for a program nobody watches (CreateProcess's CREATE_NO_WINDOW).
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    match command.spawn() {
        Ok(child) => {
            log(&format!("started the SCOUT host on port {port} (log: {})", log_path.display()));
            if let Ok(mut slot) = STARTED_HOST.lock() {
                *slot = Some(child);
            }
            Some(())
        }
        Err(error) => {
            log(&format!("could not start the SCOUT host ({}): {error}", node.display()));
            None
        }
    }
}

/// Stop the host only if this app started it. Called on every way out — the tray, Quit SCOUT in the app, the quit
/// hotkey, closing the window when it quits — and again as the event loop exits, so no stray node.exe is left behind.
fn stop_host_started_here() {
    let child = STARTED_HOST.lock().ok().and_then(|mut slot| slot.take());
    if let Some(mut child) = child {
        log("stopping the SCOUT host this app started");
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Navigates a window to its page once something is listening at the address. Returns true when it has.
fn load_page(window: &WebviewWindow, address: &str, what: &str) -> bool {
    let Some((host, port)) = host_port(address) else { return false };
    if !reachable(&host, port) {
        return false;
    }
    match tauri::Url::parse(address) {
        Ok(url) => match window.navigate(url) {
            Ok(()) => {
                log(&format!("loaded {what} · {address}"));
                true
            }
            Err(error) => {
                log(&format!("could not load {what} {address}: {error}"));
                false
            }
        },
        Err(error) => {
            log(&format!("{address} is not a valid address: {error}"));
            false
        }
    }
}

/// Ask the host what it thinks of this installation. Only a host that is not running (or a body that is not the
/// expected JSON) yields "no answer", which never refuses.
fn check_licence(overlay_url: &str, force: bool) -> Licence {
    let Some((host, port)) = host_port(overlay_url) else { return Licence::none() };
    let path = if force { "/api/beta/license?refresh=1" } else { "/api/beta/license" };
    match http_get(&host, port, path) {
        Some(body) => scout_shell_core::licence::parse(&body),
        None => Licence::none(),
    }
}

/// One HTTP/1.0 exchange and its body, without an HTTP client crate: the shell only ever talks to its own host on
/// this machine, and a dependency that exists to send two small requests would be one more thing to audit.
fn http_exchange(host: &str, port: u16, request: &[u8]) -> Option<String> {
    let addresses = (host, port).to_socket_addrs().ok()?;
    let mut stream = addresses.into_iter().find_map(|address| TcpStream::connect_timeout(&address, Duration::from_millis(400)).ok())?;
    stream.set_read_timeout(Some(Duration::from_millis(800))).ok()?;
    stream.set_write_timeout(Some(Duration::from_millis(800))).ok()?;
    stream.write_all(request).ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    let (head, body) = response.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/") || !head.lines().next()?.contains(" 200") {
        return None;
    }
    Some(body.to_string())
}

fn http_get(host: &str, port: u16, path: &str) -> Option<String> {
    let request = format!("GET {path} HTTP/1.0\r\nHost: {host}:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n");
    http_exchange(host, port, request.as_bytes())
}

/// No Origin header, on purpose: the host accepts a check-in only from a loopback socket *without* one, which is
/// what tells the shell apart from a web page.
fn http_post_json(host: &str, port: u16, path: &str, body: &str) -> Option<String> {
    let request = format!(
        "POST {path} HTTP/1.0\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAccept: text/plain\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    http_exchange(host, port, request.as_bytes())
}

/// Is anything accepting connections at host:port? A short timeout keeps the poller responsive when it is not.
fn reachable(host: &str, port: u16) -> bool {
    match (host, port).to_socket_addrs() {
        Ok(addresses) => addresses.into_iter().any(|address| TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok()),
        Err(_) => false,
    }
}
