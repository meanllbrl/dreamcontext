// dreamcontext desktop shell — lib.rs
//
// Architecture (v0.8.0 — multi-vault beta):
//
// 1. Resolve node (absolute path — a Finder-launched .app has NO shell PATH).
// 2. Resolve the dreamcontext CLI (bundled into the app's resources, or via
//    DREAMCONTEXT_CLI for dev).
// 3. Pick a free loopback port; spawn `node <cli> dashboard --port N --no-open
//    --launcher` directly via std::process (NOT the IPC shell API, so an
//    absolute node path isn't blocked by the shell capability scope). The server
//    boots vault-agnostic — each window pins its own vault via ?vault=.
// 4. Poll GET /api/health until ready, then open the LAUNCHER window at the port.
//    The poll runs on a thread while the opening screen (src/splash.rs) plays; the
//    Launcher is built hidden and shown when the splash hands over.
// 5. Each project opens in its OWN window via the built-in WebviewWindow JS API
//    (core:webview:allow-create-webview-window), pinned to ?vault=<name>. Custom
//    Rust commands reach the remote-served (loopback) pages only when a
//    permission in permissions/ names them AND a capability grants it — see
//    `pick_paths` / permissions/pick-paths.toml. Anything ungranted is blocked.
// 6. Kill the Node child on APP EXIT (not per-window) so no orphan survives.
// 7. `dreamcontext://` links arrive as RunEvent::Opened and are parked for a
//    webview to take (src/app_link.rs); the shell never routes them itself.
//
// CRASH-SAFETY: any startup failure shows an explanatory error window instead
// of panicking — a Finder double-click must never silently abort.

mod app_link;
mod browser_import;
// Compiled everywhere: one_app.rs asks it where an install lives, on every platform.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod app_manifest;
#[cfg(target_os = "macos")]
mod move_to_apps;
mod app_menu;
mod applog;
#[cfg(target_os = "macos")]
mod assistant;
// Off macOS the notch's commands answer from a stub (no NSPanel there).
#[cfg(not(target_os = "macos"))]
#[path = "assistant_stub.rs"]
mod assistant;
mod cli_choice;
mod frames;
mod html_snapshot;
mod mic;
mod mic_permission;
mod node_runtime;
mod node_setup;
mod one_app;
#[cfg(target_os = "macos")]
mod open_panel_guard;
mod owner_key;
#[cfg(target_os = "macos")]
mod running_copy;
mod page_focus;
mod splash;
mod telegram_confirm;
mod updater;
#[cfg(windows)]
mod win;

use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Manager, RunEvent,
    WebviewUrl, WebviewWindowBuilder,
};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
#[cfg(target_os = "macos")]
use block2::RcBlock;
#[cfg(target_os = "macos")]
use objc2::rc::Retained;
#[cfg(target_os = "macos")]
use objc2::{msg_send, ClassType};
#[cfg(target_os = "macos")]
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAlertStyle, NSModalResponse, NSModalResponseOK,
    NSOpenPanel, NSWindow,
};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSArray, NSString, NSURL};

// ─── Shared state ────────────────────────────────────────────────────────────

/// The Node child process, kept so it can be killed on app exit.
type ChildHandle = Arc<Mutex<Option<Child>>>;

/// The dashboard server's loopback port, managed once it answers /api/health.
/// Kept because the Launcher is no longer only built at startup: a link that
/// arrives while every window is closed builds it again (src/app_link.rs).
pub(crate) struct DashboardPort(pub(crate) u16);

// ─── Entry point ─────────────────────────────────────────────────────────────

pub fn run() {
    let builder = tauri::Builder::default();
    // Windows: a second launch focuses the running app instead of booting a second server.
    // The plugin must be registered first.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| win::focus_existing(app)));
    let builder = builder
        .plugin(tauri_plugin_shell::init())
        // The native file/folder picker is OUR command (`pick_paths`), not
        // tauri-plugin-dialog. The plugin's rfd backend aborts the whole app when
        // AppKit returns a nil open panel — see the `pick_paths` doc comment.
        // `confirm_dialog` is here for the same reason: WKWebView has no
        // `window.confirm`, so a native sheet is the only working confirmation.
        .invoke_handler(tauri::generate_handler![
            pick_paths,
            confirm_dialog,
            set_pinned,
            open_external,
            quit_app,
            assistant::assistant_geometry,
            assistant::assistant_haptic,
            mic::mic_take_begin,
            mic::mic_take_end,
            mic::mic_take_cancel,
            mic::mic_take_read,
            mic::mic_take_keep,
            mic::mic_page_loaded,
            mic::mic_input_name,
            mic_permission::mic_permission,
            mic_permission::mic_permission_request,
            mic_permission::mic_open_settings,
            assistant::assistant_apply_hotkey,
            assistant::assistant_set_autostart,
            assistant::assistant_wake,
            assistant::assistant_set_enabled,
            frames::set_frames,
            owner_key::owner_key,
            telegram_confirm::confirm_telegram_binding,
            telegram_confirm::confirm_telegram_forward,
            telegram_confirm::start_telegram_creation,
            telegram_confirm::start_telegram_readopt,
            telegram_confirm::confirm_telegram_group,
            browser_import::browser_import,
            html_snapshot::html_snapshot,
            app_link::take_app_link,
            splash::splash_done,
            splash::splash_play,
            node_setup::node_setup_start,
            node_setup::node_setup_status,
            node_setup::node_setup_cancel,
            node_setup::node_setup_retry,
            node_setup::node_setup_quit,
            node_setup::node_setup_open_download_page,
            page_focus::focus_diag,
            page_focus::page_wants_focus,
        ])
        // Managed before setup runs, so a link macOS hands over on a cold launch has
        // somewhere to wait even if the server never comes up.
        .manage(app_link::PendingLinks::default())
        // Per-label generations for `set_frames` (src/frames.rs): the last requested frame wins.
        .manage(frames::FramesState::default())
        // The opening screen's two-key handoff to the Launcher (src/splash.rs).
        .manage(splash::SplashGate::default())
        // The Node setup screen a first run with no usable Node stops at (src/node_setup.rs).
        .manage(node_setup::NodeSetupState::default());
    // Every web view's `<input type="file">` goes through wry's open-panel delegate, which aborts
    // the app when AppKit hands back a nil panel (crash report 2026-10-28). App-wide, so EVERY web
    // view (main, popouts, any window added later) is guarded on its page load; the class is read
    // from the live web view's own `-UIDelegate`, never by name (src/open_panel_guard.rs).
    #[cfg(target_os = "macos")]
    // Every Tauri web view shares wry's one delegate class, so once it is swapped the hook stops
    // asking (each `with_webview` call keeps a retain on the view it hands out).
    let builder = builder.on_page_load(|webview, _| {
        static GUARDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if GUARDED.load(std::sync::atomic::Ordering::Acquire) {
            return;
        }
        let _ = webview.with_webview(|wv| {
            // SAFETY: `with_webview` runs on the main thread with the live WKWebView (or null).
            if let Some(view) = unsafe { (wv.inner() as *const objc2::runtime::AnyObject).as_ref() } {
                if open_panel_guard::install_on(view) {
                    GUARDED.store(true, std::sync::atomic::Ordering::Release);
                }
            }
        });
    });
    // The dreamcontext Assistant: the notch panel, the Rust-owned hotkey (both edges),
    // and the Login Item. See src/assistant.rs.
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_nspanel::init());
    let app = builder
        .plugin(assistant::shortcut_plugin())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        // Native OS clipboard so the dashboard can write UTF-8 without the WKWebView JS
        // clipboard mangling non-ASCII as Mac Roman (issue #171). Used by the in-app agent
        // terminal's copy path via @tauri-apps/plugin-clipboard-manager on the loopback origin.
        .plugin(tauri_plugin_clipboard_manager::init())
        // Native notification banners. Registering the plugin is what injects the
        // `window.Notification` polyfill into the webview — WKWebView ships none — so
        // the dashboard's "Claude is asking" alarm has something to call. Sent from JS
        // via the permitted API (see the capability), so no custom command is needed.
        .plugin(tauri_plugin_notification::init())
        // In-app updates; active only in a CI release build (src/updater.rs).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            // A debug build asked to prove the sealed snapshot webview renders one probe page
            // and exits, before any server or window (src/html_snapshot.rs, the spike).
            #[cfg(debug_assertions)]
            if html_snapshot::spike_if_asked(&handle) {
                return Ok(());
            }
            // macOS: one app only. A copy at another path that finds one running hands its links
            // over and exits before any server, window or notch; the running one makes
            // LaunchServices forget every other copy (src/one_app.rs).
            #[cfg(target_os = "macos")]
            {
                let id = app.config().identifier.clone();
                if one_app::claim(&id, notch_only_launch() || app_background_launch()) {
                    return Ok(());
                }
            }
            // Windows: tell the CLI the desktop app owns the dashboard (src/win.rs).
            #[cfg(windows)]
            if let Some(home) = node_runtime::home_dir() {
                win::write_app_manifest(&home);
            }
            // macOS: opened from the DMG window, a translocated copy or Downloads, ask once to
            // move to Applications; the moved copy is opened and this run ends before any server
            // starts (src/move_to_apps.rs). A notch or Login Item launch never asks.
            #[cfg(target_os = "macos")]
            if !notch_only_launch() && !background_launch() && !app_background_launch() {
                if let Some(home) = node_runtime::home_dir() {
                    if move_to_apps::offer(&home) {
                        std::process::exit(0);
                    }
                }
            }
            // macOS: the same record, so a DMG install can relaunch after a CLI upgrade
            // (src/app_manifest.rs).
            #[cfg(target_os = "macos")]
            if let Some(home) = node_runtime::home_dir() {
                app_manifest::record_launch(&home);
                running_copy::sweep_on_launch(&home);
            }
            // After app.json names this launch, so "am I the installed copy" reads it fresh.
            #[cfg(target_os = "macos")]
            one_app::forget_strays(app.config().identifier.clone());
            // macOS: "Check for Updates…" under About in the app menu (src/app_menu.rs).
            #[cfg(target_os = "macos")]
            app_menu::install(&handle);
            updater::start(&handle);
            // The opening screen plays while the server boots. A Login Item launch that
            // only seats the notch opens no Launcher, so it gets no splash either.
            if !notch_only_launch() && !background_launch() && !app_background_launch() {
                splash::open(&handle);
            }
            // Boot OFF the main thread: returning from setup is what starts the run loop,
            // and only a running loop lets the splash paint and play during the health poll.
            thread::spawn(move || {
                // Never abort on a startup problem — surface it in a window.
                if let Err(msg) = host_dashboard(handle.clone()) {
                    let h = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        show_error_window(&h, &msg);
                        splash::abort(&h);
                    });
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("dreamcontext desktop failed to start");

    app.run(|app_handle, event| {
        // Reap the dashboard server (and its whole process group) on app exit so no
        // orphan node process survives. ExitRequested fires on a normal quit;
        // Exit is the final backstop. reap_server is idempotent (the child is taken
        // out of the shared handle), so firing on both is safe.
        //
        // NOTE: this only covers exits Tauri actually observes. A force-quit / crash
        // / dev-rebuild can terminate the app WITHOUT either event firing — that path
        // is covered server-side by the parent-death watchdog (src/server/lifecycle.ts),
        // for which we pass DREAMCONTEXT_PARENT_PID at spawn.
        // The LAST window closed (code: None; never quit_app, Cmd-Q or an update restart, which
        // all exit). A dreamcontext App window still open needs this server: keep running
        // windowless, without reaping, until the owner quits (dreamcontext-apps plan r19 W1).
        if let RunEvent::ExitRequested { code: None, api, .. } = &event {
            #[cfg(debug_assertions)]
            if html_snapshot::SPIKE_RUNNING.load(std::sync::atomic::Ordering::SeqCst) {
                api.prevent_exit();
                return;
            }
            if apps_window_count(app_handle) > 0 {
                applog::log("[apps] last window closed with an app window open: staying up");
                api.prevent_exit();
                return;
            }
        }
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if let Some(handle) = app_handle.try_state::<ChildHandle>() {
                reap_server(handle.inner());
            }
        }
        // A recording nobody finished is written out whole, the microphone off (src/mic.rs
        // `let_go`). Needs no server, and comes before `install_parked_on_exit`, which on
        // Windows ends the process.
        if matches!(event, RunEvent::Exit) {
            mic::let_go_on_exit();
        }
        if let RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } = &event {
            mic::let_go_of_window(label);
        }
        // Quitting: the notch is gone, so no banner may wait on it (src/assistant.rs).
        #[cfg(target_os = "macos")]
        if matches!(event, RunEvent::Exit) {
            assistant::clear_notch_state();
        }
        // A Dock click with nothing on screen but the notch brings the Launcher back. Not while
        // the boot is still running (no port yet): the boot opens it itself.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = &event {
            reopen_launcher(app_handle);
        }
        // Windows: a downloaded update installs as the app quits (src/updater.rs), once the
        // server is down. The installer ends this process before tauri's own restart step, so
        // an `AppHandle::restart()` is remembered here and handed to the installer to reopen
        // the app. No-op elsewhere and when nothing is waiting.
        if let RunEvent::ExitRequested { code: Some(tauri::RESTART_EXIT_CODE), .. } = &event {
            updater::note_restart();
        }
        if matches!(event, RunEvent::Exit) {
            updater::install_parked_on_exit();
        }
        // A clicked `dreamcontext://` link (banner, hook, browser). macOS delivers it
        // here whether this click launched the app or it was already running.
        // A window coming forward gives its keyboard to its page (src/page_focus.rs). Not the
        // notch: it is a non-activating panel that manages its own key state.
        // The notch is never closed, only hidden (src/assistant.rs `refuses_close`).
        if let RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } = &event {
            assistant::guard_close(app_handle, label, api);
        }
        if let RunEvent::WindowEvent { label, event: tauri::WindowEvent::Focused(true), .. } = &event {
            if label != assistant::NOTCH_LABEL {
                page_focus::give_keyboard_to_page(app_handle, label);
            }
        }
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = &event {
            // A launch that stepped aside passes its links to the running copy.
            if one_app::forward(urls) {
                return;
            }
            app_link::handle_opened(app_handle, urls);
        }
    });
}

/// Gracefully tear down the dashboard-server child: SIGTERM the whole process group
/// (so the node server runs its own shutdown — closing the HTTP server and killing
/// the PTYs it spawned — rather than being hard-killed mid-flight), wait briefly for
/// a clean exit, then SIGKILL the group as a fallback so a hung server can't linger.
/// Idempotent: takes the child out of the shared handle, so a second call is a no-op.
fn reap_server(handle: &ChildHandle) {
    let mut child = match handle.lock() {
        Ok(mut guard) => match guard.take() {
            Some(c) => c,
            None => return, // already reaped
        },
        Err(_) => return,
    };

    #[cfg(unix)]
    {
        // The child is its own process-group leader (process_group(0) at spawn), so
        // pgid == its pid; the negative pid signals the whole group.
        let pgid = child.id() as i32;
        unsafe {
            libc::kill(-pgid, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_millis(1500);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return, // exited cleanly on SIGTERM
                Ok(None) => {}
                Err(_) => break,
            }
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        unsafe {
            libc::kill(-pgid, libc::SIGKILL);
        }
        let _ = child.wait(); // reap the zombie
    }

    // Windows: no process groups. The server's tree is in a Job Object (src/win.rs); end
    // the job, then the child itself in case it never made it in.
    #[cfg(windows)]
    {
        win::terminate_tree();
        let _ = child.kill();
        let _ = child.wait();
    }
}

// ─── Native file / folder picker ──────────────────────────────────────────────

/// Shown when AppKit refuses to hand us an open panel. Deliberately actionable:
/// the picker is retryable, so the user's next click usually works.
#[cfg(target_os = "macos")]
const PANEL_UNAVAILABLE: &str =
    "macOS did not return a file picker. Try again — if it keeps failing, restart dreamcontext.";

/// `+[NSOpenPanel openPanel]`, WITHOUT objc2's non-null assertion.
///
/// objc2-app-kit types this as `-> Retained<NSOpenPanel>` (non-null), so its
/// generated binding panics on nil. AppKit *does* return nil in the wild — the
/// open/save panel is backed by a helper service, and a long-lived process
/// (ours survives days of sleep/wake) can find it unavailable. Because the
/// release profile builds with `panic = "abort"`, and the panic fires deep
/// inside a CFRunLoop observer callback where nothing could catch it anyway,
/// that nil used to abort the whole app the moment the user picked a file.
/// Typing the return as `Option` turns it back into an ordinary failure.
#[cfg(target_os = "macos")]
fn open_panel() -> Option<Retained<NSOpenPanel>> {
    unsafe { msg_send![NSOpenPanel::class(), openPanel] }
}

/// A fresh `NSAlert`, typed as `Option` for the same reason `open_panel` is:
/// AppKit constructors are bound as non-null, and a nil here would abort the
/// whole app under `panic = "abort"` rather than fail the one dialog.
#[cfg(target_os = "macos")]
fn new_alert() -> Option<Retained<NSAlert>> {
    unsafe { msg_send![NSAlert::class(), new] }
}

/// The panel's selected URLs as absolute paths. `-URLs` carries the same non-null
/// typing as `openPanel`, so it gets the same guard rather than a second abort.
#[cfg(target_os = "macos")]
fn panel_paths(panel: &NSOpenPanel) -> Vec<String> {
    let urls: Option<Retained<NSArray<NSURL>>> = unsafe { msg_send![panel, URLs] };
    let Some(urls) = urls else {
        return Vec::new();
    };
    urls.iter()
        .filter_map(|url| url.path().map(|p| p.to_string()))
        .collect()
}

/// Open the native macOS picker and resolve to the chosen absolute paths.
///
/// `directory` picks folders instead of files; `multiple` allows a multi-select.
/// Cancelling resolves to an empty list — only a genuine failure to present the
/// panel is an `Err`, so callers can tell "user said no" from "picker broke".
///
/// Presented as a SHEET on the window that asked for it, which is both what the
/// dialog plugin did (rfd attaches to `mainWindow`) and more precise: with
/// several vault windows open, "the main window" is a
/// guess, whereas the invoking window is not. Sheets keep the rest of the app
/// live, so this never blocks the main thread the way `runModal` would.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn pick_paths(
    window: tauri::WebviewWindow,
    directory: bool,
    multiple: bool,
) -> Result<Vec<String>, String> {
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<Vec<String>, String>>(1);

    // All AppKit work — building the panel AND the completion block that reads it
    // back — happens on the main thread; nothing here crosses a thread boundary.
    let app = window.app_handle().clone();
    app.run_on_main_thread(move || {
        let Some(panel) = open_panel() else {
            let _ = tx.try_send(Err(PANEL_UNAVAILABLE.to_string()));
            return;
        };
        panel.setCanChooseFiles(!directory);
        panel.setCanChooseDirectories(directory);
        panel.setAllowsMultipleSelection(multiple);
        panel.setResolvesAliases(true);

        let finished = panel.clone();
        let handler = RcBlock::new(move |response: NSModalResponse| {
            let paths = if response == NSModalResponseOK {
                panel_paths(&finished)
            } else {
                Vec::new() // cancelled, or the panel failed to display
            };
            // Capacity-1 channel with exactly one send — `try_send` so a wedged
            // receiver can never block the main thread.
            let _ = tx.try_send(Ok(paths));
        });

        // SAFETY: `ns_window` hands back this window's live NSWindow, and we
        // are on the main thread, so borrowing it for the call is sound.
        match window.ns_window() {
            Ok(ptr) if !ptr.is_null() => {
                let parent: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
                panel.beginSheetModalForWindow_completionHandler(parent, &handler);
            }
            // No host window to hang a sheet on (shouldn't happen, but a
            // free-floating panel beats swallowing the user's click).
            _ => panel.beginWithCompletionHandler(&handler),
        }
    })
    .map_err(|e| format!("Could not reach the main thread to open the picker: {e}"))?;

    rx.recv()
        .await
        .unwrap_or_else(|| Err("The file picker closed without an answer.".to_string()))
}

/// Quit the whole app. The update relaunch needs a real quit, and closing every window no
/// longer gives one: the notch refuses to close (src/assistant.rs `refuses_close`), so the
/// app would stay up and the relauncher's `open` would only bring the OLD build forward.
/// `exit` ends the process without tearing any window down, so the notch's webview is never
/// detached; ExitRequested still fires, so the dashboard server is reaped as on any quit.
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Pin or unpin the calling window above EVERY app, on every Space.
///
/// WHY THIS EXISTS: Tauri's `setAlwaysOnTop` only raises the window level to
/// `NSFloatingWindowLevel`. The window still belongs to the Space it was opened
/// on, so the moment the user switches desktop or goes into a full-screen app —
/// exactly the "tick this while you work in App Store Connect" case the pinned
/// checklist is for — it is left behind with the dreamcontext window. A pinned
/// window also has to join all Spaces (`CanJoinAllSpaces`) and be allowed next to
/// a full-screen window (`FullScreenAuxiliary`); unpinning clears both again.
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_pinned(window: tauri::WebviewWindow, pinned: bool) -> Result<(), String> {
    use objc2_app_kit::NSWindowCollectionBehavior as B;
    window.set_always_on_top(pinned).map_err(|e| e.to_string())?;
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            // SAFETY: on the main thread, and `ns_window` is this window's live NSWindow.
            let Ok(ptr) = target.ns_window() else { return };
            if ptr.is_null() {
                return;
            }
            let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            let everywhere = B::CanJoinAllSpaces | B::FullScreenAuxiliary;
            let current = ns.collectionBehavior();
            ns.setCollectionBehavior(if pinned { current | everywhere } else { current & !everywhere });
        })
        .map_err(|e| e.to_string())
}

/// Present a native confirmation sheet and resolve to what the user chose.
///
/// WHY THIS EXISTS: `window.confirm()` does not work in this app AT ALL, and it
/// fails silently. wry's `WKUIDelegate` implements exactly three methods — the
/// file-upload panel, the media-capture prompt, and `window.open` — and none of
/// the JavaScript panel methods. WebKit's contract is that a delegate without
/// `runJavaScriptConfirmPanelWithMessage:` shows NO dialog and returns `false`,
/// so every `if (!window.confirm(…)) return;` in the dashboard is a dead button
/// in the desktop app while working perfectly in a browser tab. Tauri injects no
/// shim either. Same class as the missing `Notification` (polyfilled by the
/// notification plugin) and the clipboard that re-decodes UTF-8 as Mac Roman: a
/// web API this webview simply does not have, which has to be supplied natively.
///
/// Presented as a SHEET on the invoking window, like `pick_paths`, so it never
/// blocks the main thread the way `runModal` would, and so it hangs off the
/// window that actually asked rather than a guessed "main" one.
///
/// The first button added is the default and returns `NSAlertFirstButtonReturn`,
/// so `confirm` is added before `cancel`. Cancelling — by button, by Escape, or
/// because the sheet could not be presented — is `false`: a confirmation that
/// cannot be shown must never read as consent.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn confirm_dialog(
    window: tauri::WebviewWindow,
    title: String,
    body: Option<String>,
    confirm_label: Option<String>,
    cancel_label: Option<String>,
    destructive: Option<bool>,
) -> Result<bool, String> {
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<bool, String>>(1);

    let app = window.app_handle().clone();
    app.run_on_main_thread(move || {
        let Some(alert) = new_alert() else {
            let _ = tx.try_send(Err("Could not present the confirmation.".to_string()));
            return;
        };
        alert.setMessageText(&NSString::from_str(&title));
        if let Some(text) = body.as_deref().filter(|t| !t.is_empty()) {
            alert.setInformativeText(&NSString::from_str(text));
        }
        alert.setAlertStyle(if destructive.unwrap_or(false) {
            NSAlertStyle::Critical
        } else {
            NSAlertStyle::Warning
        });
        alert.addButtonWithTitle(&NSString::from_str(
            confirm_label.as_deref().unwrap_or("OK"),
        ));
        alert.addButtonWithTitle(&NSString::from_str(
            cancel_label.as_deref().unwrap_or("Cancel"),
        ));

        // Cloned because the no-window fallback below answers on the same
        // channel, and the block has to own its sender.
        let block_tx = tx.clone();
        let handler = RcBlock::new(move |response: NSModalResponse| {
            let _ = block_tx.try_send(Ok(response == NSAlertFirstButtonReturn));
        });

        // SAFETY: `ns_window` hands back this window's live NSWindow, and we are
        // on the main thread, so borrowing it for the call is sound.
        match window.ns_window() {
            Ok(ptr) if !ptr.is_null() => {
                let parent: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
                alert.beginSheetModalForWindow_completionHandler(parent, Some(&handler));
            }
            // No host window to hang a sheet on. `runModal` is app-modal and
            // blocking, but we are already on the main thread with nothing to
            // return to, and a swallowed click is worse than a modal one.
            _ => {
                let _ = tx.try_send(Ok(alert.runModal() == NSAlertFirstButtonReturn));
            }
        }
    })
    .map_err(|e| format!("Could not reach the main thread to confirm: {e}"))?;

    rx.recv()
        .await
        .unwrap_or_else(|| Err("The confirmation closed without an answer.".to_string()))
}

// ─── The same three commands off macOS ───────────────────────────────────────
//
// Same names and arguments, so `generate_handler!` and the dashboard's calls are unchanged.

/// The native picker (IFileDialog via rfd), parented to the invoking window. Same contract
/// as the macOS one: cancelling is an empty list.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn pick_paths(
    window: tauri::WebviewWindow,
    directory: bool,
    multiple: bool,
) -> Result<Vec<String>, String> {
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    let picked = match (directory, multiple) {
        (true, true) => dialog.pick_folders().await,
        (true, false) => dialog.pick_folder().await.map(|f| vec![f]),
        (false, true) => dialog.pick_files().await,
        (false, false) => dialog.pick_file().await.map(|f| vec![f]),
    };
    Ok(picked
        .unwrap_or_default()
        .iter()
        .map(|f| f.path().to_string_lossy().into_owned())
        .collect())
}

/// No native sheet here: the error makes the dashboard draw its own dialog
/// (`confirmAction` in dashboard/src/lib/desktop.ts), which fails closed like this one.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn confirm_dialog(
    _title: String,
    _body: Option<String>,
    _confirm_label: Option<String>,
    _cancel_label: Option<String>,
    _destructive: Option<bool>,
) -> Result<bool, String> {
    Err("Native confirmation is macOS-only; the in-app dialog is used.".into())
}

/// Is this URL one the owner may be sent to from agent-authored text: `https://…`, or
/// `http://` on loopback only. Anything else (`file:`, `javascript:`, `mailto:`, plain
/// `http://example.com`) is refused here, whatever the page asked for.
fn is_openable_url(url: &str) -> bool {
    let url = url.trim();
    if url.len() > 4096 || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    if let Some(rest) = url.strip_prefix("https://") {
        return !rest.is_empty();
    }
    if let Some(rest) = url.strip_prefix("http://") {
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        if host.contains('@') {
            return false;
        }
        let name = host.rsplit_once(':').map_or(host, |(h, _)| h);
        return name == "localhost" || name == "127.0.0.1";
    }
    false
}

/// Open a URL in the default browser for a window that has no `shell:allow-open` (the
/// pinned checklist). The scheme and host are checked here, not trusted from the page.
#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    if !is_openable_url(&url) {
        return Err("Only https and localhost links can be opened.".into());
    }
    #[allow(deprecated)]
    app.shell().open(url.trim(), None).map_err(|e| e.to_string())
}

#[cfg(test)]
mod open_external_tests {
    use super::is_openable_url;

    #[test]
    fn only_https_and_loopback_http_open() {
        assert!(is_openable_url("https://dash.cloudflare.com/profile/api-tokens?a=b"));
        assert!(is_openable_url("http://localhost:5173/x"));
        assert!(is_openable_url("http://127.0.0.1:3000"));
        assert!(!is_openable_url("http://example.com"));
        assert!(!is_openable_url("http://localhost@evil.com/"));
        assert!(!is_openable_url("file:///etc/passwd"));
        assert!(!is_openable_url("javascript:alert(1)"));
        assert!(!is_openable_url("mailto:a@b.c"));
        assert!(!is_openable_url("https://a.com/ b"));
    }
}

/// Off macOS there are no Spaces to join: pinning is plain always-on-top.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_pinned(window: tauri::WebviewWindow, pinned: bool) -> Result<(), String> {
    window.set_always_on_top(pinned).map_err(|e| e.to_string())
}

// ─── Resolution helpers ────────────────────────────────────────────────────

// `node` itself is resolved, and version-checked, in src/node_runtime.rs.

/// Resolve the GLOBALLY-installed dreamcontext CLI entry via the user's login
/// shell (`command -v dreamcontext`), the same way src/node_runtime.rs finds node — a
/// Finder-launched app has no interactive PATH, so we must ask the login shell
/// which loads nvm/brew/volta. Returns the resolved JS entry path (the bin is a
/// shebang script that `node` can run directly, symlink or not).
///
/// Uses an INTERACTIVE login shell (`-ilc`), not a plain login shell (`-lc`):
/// nvm (and similar) are sourced from `~/.zshrc`, which a non-interactive shell
/// does NOT read. With `-lc` an nvm-installed `dreamcontext` is invisible, so the
/// app silently falls back to its STALE bundled dist (the dashboard never updates).
/// `-ilc` mirrors a real terminal — same fix the capture/chat pipelines already use.
#[cfg(not(windows))]
fn find_global_cli() -> Option<String> {
    // Fast path: the path resolved on a previous launch. The interactive login shell
    // below costs ~1s of a cold zshrc (nvm etc.) BEFORE any window exists, and the
    // answer is stable across launches (npm upgrades keep the same bin symlink). A
    // cached path that no longer exists (node version switch, uninstall) falls
    // through to the shell and is rewritten.
    // The app's own launcher (~/.dreamcontext/bin/**) is never the global CLI: it is a shell
    // script for this app's node, and `command -v` finds it once its folder is on the rc PATH.
    let home = node_runtime::home_dir();
    let not_launcher = |p: &str| home.as_ref().map_or(true, |h| !cli_choice::is_app_launcher(Path::new(p), h));
    if let Some(cached) = read_cli_path_cache() {
        if Path::new(&cached).exists() && not_launcher(&cached) {
            return Some(cached);
        }
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    // Every match in PATH order (`which -a`, with the login shell's PATH), the first that is not
    // the app's own launcher (cli_choice::pick_global_cli): `command -v` gives only the first.
    let found = Command::new(&shell)
        .args(["-ilc", "/usr/bin/which -a dreamcontext 2>/dev/null || command -v dreamcontext"])
        .output()
        .ok()
        .and_then(|out| cli_choice::pick_global_cli(&String::from_utf8_lossy(&out.stdout), home.as_deref()));
    if let Some(path) = found {
        write_cli_path_cache(&path);
        return Some(path);
    }
    // The private Node's global packages (src/node_runtime.rs) live here; a first run installs
    // the CLI there before any shell profile has been taught where it is.
    let managed = node_runtime::npm_global_dir(&node_runtime::home_dir()?).join("bin").join("dreamcontext");
    managed.exists().then(|| managed.to_string_lossy().into_owned())
}

/// Windows: no login shell to ask. npm's global prefix is `%APPDATA%\npm`, and the entry is
/// the package's own `dist\index.js` (the `.cmd` shim is not something node can run).
#[cfg(windows)]
fn find_global_cli() -> Option<String> {
    win::global_cli_entry().map(|p| p.to_string_lossy().into_owned())
}

/// `~/.dreamcontext/desktop-cli-path` — one line, the last shell-resolved CLI path.
#[cfg(not(windows))]
fn cli_path_cache_file() -> Option<std::path::PathBuf> {
    let home = std::env::var("HOME").ok()?;
    if home.is_empty() {
        return None;
    }
    Some(Path::new(&home).join(".dreamcontext").join("desktop-cli-path"))
}

#[cfg(not(windows))]
fn read_cli_path_cache() -> Option<String> {
    let file = cli_path_cache_file()?;
    let raw = std::fs::read_to_string(file).ok()?;
    let line = raw.lines().next()?.trim();
    if line.is_empty() {
        return None;
    }
    Some(line.to_string())
}

#[cfg(not(windows))]
fn write_cli_path_cache(path: &str) {
    if let Some(file) = cli_path_cache_file() {
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(file, format!("{path}\n"));
    }
}

/// Resolve the dreamcontext CLI entry to run, and the global CLI when one was found (the
/// server's self-update upgrades THAT install, even while the bundled copy runs).
///
/// THIN-SHELL MODEL: the globally-installed CLI auto-upgrades (npm, and the server's own
/// self-update job), so the dashboard server / routes / all `dist/` logic stay fresh with NO
/// app rebuild. The bundled copy runs when there is no global CLI yet, and when it is strictly
/// NEWER than the global one: the in-app updater replaces only the bundle, and deferring to an
/// older global CLI hid every in-app update (src/cli_choice.rs). Order:
///   1. DREAMCONTEXT_CLI env (explicit dev/test override).
///   2. Windows: the bundled CLI unless the global one is strictly newer.
///      Elsewhere: the global CLI unless the bundled one is strictly newer.
///   3. Bundled `dist/index.js` resource (no global CLI installed yet).
///   4. Dev `<cwd>/dist/index.js` (running `npm run tauri dev` from the repo).
fn resolve_cli(app: &AppHandle) -> Result<(String, Option<String>), String> {
    let global = find_global_cli();
    if let Ok(p) = std::env::var("DREAMCONTEXT_CLI") {
        if Path::new(&p).exists() {
            return Ok((p, global));
        }
    }
    let bundled = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("dist").join("index.js"))
        .filter(|p| p.exists());
    let bundled_version = env!("CARGO_PKG_VERSION");
    let global_version = global.as_deref().and_then(|g| cli_choice::cli_version(Path::new(g)));
    // Windows: the bundled CLI wins unless the global one is STRICTLY newer. The bundled copy
    // carries this build's Windows fixes; an older global (an npm install from before them)
    // would start a server whose chat cannot spawn claude.
    #[cfg(windows)]
    {
        let global_newer = cli_choice::prefer_global(global_version.as_deref(), bundled_version);
        if let Some(bundled) = bundled.as_ref().filter(|_| !global_newer) {
            return Ok((win::plain_path(&bundled.to_string_lossy()), global));
        }
        if let Some(g) = global.as_ref() {
            return Ok((win::plain_path(g), global.clone()));
        }
    }
    #[cfg(not(windows))]
    if let Some(g) = global.as_ref() {
        if let Some(b) = bundled.as_ref().filter(|_| cli_choice::bundled_beats_global(global_version.as_deref(), bundled_version)) {
            applog::log(&format!(
                "[cli] the bundled CLI {bundled_version} is newer than the global {} at {g}: running the bundled copy",
                global_version.as_deref().unwrap_or("?")
            ));
            return Ok((b.to_string_lossy().into_owned(), global.clone()));
        }
        return Ok((g.clone(), global.clone()));
    }
    if let Some(b) = bundled {
        return Ok((b.to_string_lossy().into_owned(), global));
    }
    // Dev fallback: <cwd>/dist/index.js (when running `npm run tauri dev` from the repo).
    if let Ok(cwd) = std::env::current_dir() {
        let cli = cwd.join("dist").join("index.js");
        if cli.exists() {
            return Ok((cli.to_string_lossy().into_owned(), global));
        }
    }
    Err("The dreamcontext CLI was not found in the app bundle.\nRebuild the desktop app after `npm run build`.".to_string())
}

// ─── Server lifecycle ─────────────────────────────────────────────────────────

fn pick_free_port() -> Result<u16, String> {
    TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not bind a free port: {e}"))?
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| format!("Could not read assigned port: {e}"))
}

/// How long a server that is still ALIVE may take to answer before boot gives up. A Mac under
/// heavy disk or CPU load (a simulator booting, test suites, many agent sessions) can push a
/// healthy server's start well past the usual few seconds; killing it at the usual budget turned
/// "slow" into "couldn't start". A server that dies is reported at once, whatever the budget.
const SERVER_ALIVE_CAP: Duration = Duration::from_secs(120);
/// One health request may take this long: a server that accepted the connection but is
/// stalled must not hold the loop (and so the cap and the exit check) hostage.
const HEALTH_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// The boot's slow-server lines go to the desktop log; the tests keep them off the real one.
#[cfg(not(test))]
fn boot_log(line: &str) {
    applog::log(line);
}
#[cfg(test)]
fn boot_log(line: &str) {
    eprintln!("{line}");
}

/// One GET /api/health. True only for an HTTP 200 status line.
fn health_ok(port: u16, budget: Duration) -> bool {
    use std::io::{Read, Write};
    let budget = budget.clamp(Duration::from_millis(100), HEALTH_REQUEST_TIMEOUT);
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&addr, budget) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(budget));
    let _ = stream.set_write_timeout(Some(budget));
    let req = format!("GET /api/health HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    let status = resp.lines().next().unwrap_or("");
    status.starts_with("HTTP/1") && status.split_whitespace().nth(1) == Some("200")
}

/// Wait for the server's /api/health. `expected` is the normal budget: past it `on_slow` runs
/// once (the splash says the Mac is busy, the applog records it) and boot keeps waiting while
/// the child process lives, up to `cap`. A child that exits fails at once with its status.
fn poll_health(
    port: u16,
    child: &ChildHandle,
    expected: Duration,
    cap: Duration,
    on_slow: impl FnOnce(),
) -> Result<(), String> {
    let started = Instant::now();
    let cap = cap.max(expected);
    let mut on_slow = Some(on_slow);
    loop {
        let left = cap.saturating_sub(started.elapsed());
        if health_ok(port, left) {
            if on_slow.is_none() {
                boot_log(&format!(
                    "[boot] the dashboard server answered after {}s",
                    started.elapsed().as_secs()
                ));
            }
            return Ok(());
        }
        let exited = child
            .lock()
            .ok()
            .and_then(|mut g| g.as_mut().and_then(|c| c.try_wait().ok().flatten()));
        if let Some(status) = exited {
            return Err(format!("The dashboard server stopped while starting ({status})."));
        }
        let waited = started.elapsed();
        if waited >= expected {
            if let Some(f) = on_slow.take() {
                boot_log(&format!(
                    "[boot] the dashboard server has not answered in {}s but is still running: waiting up to {}s",
                    expected.as_secs(),
                    cap.as_secs()
                ));
                f();
            }
        }
        if waited >= cap {
            return Err(format!(
                "The dashboard server did not become ready within {}s.",
                waited.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn host_dashboard(app: AppHandle) -> Result<(), String> {
    // No usable Node (none, or older than 22.16): the setup screen installs a private one and
    // boot continues on it. `fresh_install` marks that path for the longer first-boot wait
    // and the setup screen's own hand-over to the Launcher.
    let (cli, global_cli) = resolve_cli(&app)?;
    // The Node this app ships runs ONLY the bundle's own CLI (plan npmsiz-beta C1): it is signed
    // with the hardened runtime and library validation, so it loads only native code the bundle
    // signed (its node-pty). A global or DREAMCONTEXT_CLI entry keeps today's Node resolution:
    // its npm prebuilds are ad-hoc signed and the shipped node would refuse them. A fresh Mac
    // (no global CLI) runs the bundle's CLI on the shipped node and never sees the setup screen.
    let resources = app.path().resource_dir().ok();
    let runs_bundled_cli = resources
        .as_ref()
        .is_some_and(|d| Path::new(&cli) == d.join("dist").join("index.js"));
    let shipped = if runs_bundled_cli { resources.as_deref().and_then(node_runtime::bundled_node) } else { None };
    let (node, node_version, fresh_install) = match shipped.map(Ok).unwrap_or_else(node_runtime::resolve_usable_node) {
        Ok(choice) => (choice.path, Some(choice.version), false),
        Err(problem) => {
            let path = node_setup::run_blocking(&app, problem)?;
            let pinned = node_runtime::node_pins().ok().and_then(|p| node_runtime::parse_node_version(&p.version));
            (path, pinned, true)
        }
    };
    let port = pick_free_port()?;

    // Boot the server in LAUNCHER mode — vault-agnostic. Each window pins its
    // own vault via ?vault=<name> → X-Dreamcontext-Vault header.
    let mut cmd = Command::new(&node);
    // No inspector on a signal, so no window at all before the CLI's own guard runs.
    if node_version.is_some_and(owner_key::node_can_disable_sigusr1) {
        cmd.arg("--disable-sigusr1");
    }
    cmd.args([
        cli.as_str(),
        "dashboard",
        "--port",
        &port.to_string(),
        "--no-open",
        "--launcher",
    ])
        // App-context guard: lets server-side code know it runs INSIDE the
        // desktop app (not a terminal). The dashboard uses this to suppress the
        // "run dreamcontext upgrade" nudge — in-app, updates are the app's job
        // (self-update), not a CLI instruction.
        .env("DREAMCONTEXT_DESKTOP", "1")
        // Our PID so the server can watch our liveness and exit if we die without
        // running the exit handler below (force-quit / crash / dev-rebuild). This
        // is the orphaned-dashboard-server safety net; see `startParentDeathWatch`
        // in src/server/lifecycle.ts.
        .env("DREAMCONTEXT_PARENT_PID", std::process::id().to_string())
        // The owner key comes down stdin, never the environment: every agent inherits that
        // (src/owner_key.rs).
        .env("DREAMCONTEXT_OWNER_KEY_STDIN", "1")
        // dreamcontext Apps (src/lib/apps/bundle.ts): the runner each app bundle copies, and
        // this shell's bundle id, stamped into every app bundle and desktop-server.json.
        .envs(app_runner_path().map(|p| ("DREAMCONTEXT_APP_RUNNER".to_string(), p)))
        .env("DREAMCONTEXT_APP_BUNDLE_ID", &app.config().identifier)
        // The running app's own version: Settings → "Beta programı" says the build in place
        // stays until stable passes it (src/server/routes/launcher.ts `updateChannelView`).
        .env("DREAMCONTEXT_APP_VERSION", app.package_info().version.to_string())
        .stdin(Stdio::piped())
        // The global CLI install the server's self-update upgrades (src/lib/self-update.ts),
        // also when the bundled copy is the one running. Absent = no global CLI found.
        .envs(global_cli.map(|g| ("DREAMCONTEXT_GLOBAL_CLI".to_string(), g)))
        // Where the bundled Sleepy mascot clips live (Resources/sleepy/*.mp4), so
        // the dashboard can serve them for the Sleep page and the debt tracker.
        // Desktop-only (never shipped to npm). Absent → those surfaces draw no mascot.
        .envs(
            app.path()
                .resource_dir()
                .ok()
                .map(|d| ("DREAMCONTEXT_SLEEPY_DIR".to_string(), d.join("sleepy").to_string_lossy().into_owned())),
        );
    // Put the server in its OWN process group (it becomes the group leader, so
    // pgid == its pid). On exit we signal the whole group (`kill(-pgid, …)`) so any
    // helper the server itself spawned in-group dies with it, not just the node
    // process. See `reap_server` for the SIGTERM→SIGKILL teardown.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    // Windows: no console window for node (the app is a GUI process, so one would be
    // created). The hidden console node gets is also what its own children (git, claude,
    // hooks) inherit. Every platform: the server's output goes to a log file instead of
    // nowhere (macOS included, 7 Dec: a Finder-started app's stdout is /dev/null).
    node_runtime::no_console(&mut cmd);
    if let Some(log) = node_runtime::home_dir().and_then(|h| applog::server_log(&h)) {
        if let Ok(err) = log.try_clone() {
            cmd.stdout(log).stderr(err);
        }
    }
    use std::io::Write;
    let mut child: Child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start the dashboard server with node:\n  {node}\n\n{e}"))?;
    let key = owner_key::mint()?;
    // A server that died before reading this is reported by the health poll below.
    if let Some(mut stdin) = child.stdin.take() {
        let _ = writeln!(stdin, "{key}");
    }
    app.manage(owner_key::OwnerKey(key));

    // Windows: the server's whole tree dies with the app, even on a crash (src/win.rs).
    #[cfg(windows)]
    win::contain(&child);
    let child_handle: ChildHandle = Arc::new(Mutex::new(Some(child)));
    // Manage the child so the app-exit hook can kill it (no orphan process).
    app.manage(Arc::clone(&child_handle));

    // A just-installed Node starts cold (nothing cached yet), so it gets longer to answer.
    // Windows gets longer still: the first launch after an install waits on Defender scanning
    // the whole bundled CLI before node can even load it.
    #[cfg(windows)]
    let health_timeout = Duration::from_secs(45);
    #[cfg(not(windows))]
    let health_timeout = Duration::from_secs(if fresh_install { 30 } else { 15 });
    // Past the normal budget a living server is waited for (a busy Mac), never killed; the
    // opening screen says so instead of looking frozen.
    let slow_app = app.clone();
    let on_slow = move || splash::still_starting(&slow_app);
    if let Err(e) = poll_health(port, &child_handle, health_timeout, SERVER_ALIVE_CAP, on_slow) {
        // Tear down the (possibly half-started) child before surfacing the error.
        if let Ok(mut g) = child_handle.lock() {
            if let Some(mut c) = g.take() {
                let _ = c.kill();
            }
        }
        return Err(format!("{e}\n\nNode: {node}"));
    }
    app.manage(DashboardPort(port));
    // The owner key is asked for only from frames on this very port (src/owner_key.rs).
    // No static capability holds the key, so an Err here leaves owner decisions refused. Tauri
    // unwraps a permission it cannot resolve (an abort, not an Err); the inputs are fixed and the
    // scope test in owner_key.rs pins them.
    if let Err(e) = owner_key::grant(&app, port) {
        eprintln!("[owner-key] {e}");
    }

    // Window and AppKit work belongs on the main thread; this one runs there and hands
    // its result back so a failure still reaches the error window.
    let (tx, rx) = std::sync::mpsc::channel();
    let h = app.clone();
    app.run_on_main_thread(move || {
        // The Assistant: register its hotkey and seat the notch (no-op until it exists).
        assistant::setup(&h, port);

        // An autostart (Login Item) launch opens ONLY the notch — the owner did not ask for
        // the Launcher, and the notch can open project windows itself.
        let result = if notch_only_launch() || app_background_launch() {
            // A Login Item notch launch, or an app window that opened dreamcontext behind
            // itself (`--background`): no Launcher. A Dock click brings it later (Reopen).
            Ok(())
        } else if fresh_install {
            // The setup screen is up: it hands over to the Launcher the way the splash does.
            node_setup::hand_over(&h, port)
        } else if splash::is_open(&h) {
            // First window: the Launcher (no vault pinned), behind the opening screen.
            splash::open_launcher_behind(&h, port)
        } else {
            open_launcher_window(&h, port)
        };
        let _ = tx.send(result);
    })
    .map_err(|e| format!("Could not reach the main thread: {e}"))?;
    rx.recv().unwrap_or(Ok(()))
}

/// A Login Item launch with the notch enabled: no Launcher, no splash.
fn notch_only_launch() -> bool {
    std::env::args().any(|a| a == "--autostart") && assistant::assistant_enabled()
}

/// A Login Item launch off macOS (no notch to seat): the Launcher boots straight to the
/// taskbar, minimized and without the splash, so signing in to Windows starts the app
/// quietly in the background.
fn background_launch() -> bool {
    cfg!(not(target_os = "macos")) && std::env::args().any(|a| a == "--autostart")
}

/// A dreamcontext App window started dreamcontext behind itself (`open -g -b <id> --args
/// --background`, desktop/app-runner): the server boots, the notch seats, and no splash or
/// Launcher shows. Distinct from `background_launch`, which is the Windows login start.
fn app_background_launch() -> bool {
    cfg!(target_os = "macos") && std::env::args().any(|a| a == "--background")
}

/// `Contents/MacOS/app-runner`, next to this executable (bundle.externalBin). Absent in a
/// build without the runner: app windows then report the shell needs updating.
fn app_runner_path() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?;
        let runner = exe.parent()?.join("app-runner");
        if runner.is_file() {
            return Some(runner.to_string_lossy().into_owned());
        }
    }
    None
}

/// How many dreamcontext App windows are heartbeating (GET /api/apps/running). 300 ms in
/// all: a timeout, a refusal or a 404 (a server from before Apps) count as none.
fn apps_window_count(app: &AppHandle) -> u64 {
    let Some(port) = app.try_state::<DashboardPort>().map(|p| p.0) else {
        return 0;
    };
    apps_running_count(port, Duration::from_millis(300)).unwrap_or(0)
}

fn apps_running_count(port: u16, budget: Duration) -> Option<u64> {
    use std::io::{Read, Write};
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = std::net::TcpStream::connect_timeout(&addr, budget).ok()?;
    stream.set_read_timeout(Some(budget)).ok()?;
    stream.set_write_timeout(Some(budget)).ok()?;
    let req = format!("GET /api/apps/running HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut resp = Vec::new();
    stream.take(64 * 1024).read_to_end(&mut resp).ok()?;
    parse_running_count(&resp)
}

/// The `count` of a `200` answer; anything else is None.
fn parse_running_count(resp: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(resp).ok()?;
    let (head, body) = text.split_once("\r\n\r\n")?;
    let status = head.lines().next()?.split_whitespace().nth(1)?;
    if status != "200" {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(body.trim()).ok()?.get("count")?.as_u64()
}

/// Reopen (a Dock click): when nothing but the notch is on screen and the boot is done,
/// show the Launcher, building it again if it was closed.
#[cfg(target_os = "macos")]
fn reopen_launcher(app: &AppHandle) {
    let Some(port) = app.try_state::<DashboardPort>().map(|p| p.0) else {
        return; // still booting: the boot opens the Launcher itself
    };
    let something_visible = app
        .webview_windows()
        .iter()
        .any(|(label, w)| label != assistant::NOTCH_LABEL && w.is_visible().unwrap_or(false));
    if something_visible {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        return;
    }
    if let Err(e) = open_launcher_window(app, port) {
        applog::log(&format!("[reopen] could not open the Launcher: {e}"));
    }
}

/// Build the Launcher window (label `main`, no vault pinned) at the dashboard port.
///
/// Idempotent: a `main` that already exists is left as it is. Startup and a link
/// arriving with every window closed can both ask for it, and a second builder
/// under the same label would fail and surface as the startup error window.
pub(crate) fn open_launcher_window(app: &AppHandle, port: u16) -> Result<(), String> {
    if app.get_webview_window("main").is_some() {
        return Ok(());
    }
    let background = background_launch();
    let w = launcher_builder(app, port)?
        .visible(!background)
        .build()
        .map_err(|e| format!("Could not create the window: {e}"))?;
    if background {
        // Minimize while still hidden, THEN show: tao re-hides a minimized window that has no
        // visible flag, and showing first would flash it on screen. `SW_SHOW` keeps the
        // minimized state (an unfocused builder would use SW_SHOWNOACTIVATE, which restores
        // it), and the last minimize re-asserts it if anything restored the window anyway.
        let _ = w.minimize();
        let _ = w.show();
        let _ = w.minimize();
    }

    Ok(())
}

/// The Launcher window, configured but not built: shared by the plain path above and the
/// hidden-behind-the-splash path in src/splash.rs.
pub(crate) fn launcher_builder(
    app: &AppHandle,
    port: u16,
) -> Result<WebviewWindowBuilder<'_, tauri::Wry, AppHandle>, String> {
    // C7 (plan ilk-acilis): on the app's first run (no registered project yet) the Launcher is
    // onboarding, and a folder dragged from Finder must arrive with its real path, which only
    // the OS drop handler gives. So that one window keeps the handler on and says so in its URL
    // (`nativeDrop=1`); the first project then lands in a fresh window of the same frame, built
    // with the handler off, so Kanban drag works there. Every other launch is unchanged.
    let native_drop = first_run_no_projects();
    let query = if native_drop { "?nativeDrop=1" } else { "" };
    let builder = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::External(
            format!("http://127.0.0.1:{port}/{query}")
                .parse()
                .map_err(|e| format!("Bad URL: {e}"))?,
        ),
    )
    .title("dreamcontext")
    .inner_size(1280.0, 800.0);
    // macOS: transparent title bar so the app's own header IS the title bar and
    // the traffic-light buttons float over it (no stacked double bar). Elsewhere the
    // native title bar stays (the dashboard drops the traffic-light inset there).
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(TitleBarStyle::Overlay).hidden_title(true);
    // macOS 14+: a HIDDEN window's page is never suspended. The server's chat sockets ask this
    // page to open a delegated child, close an ended one, answer a card; WebKit's default
    // suspends a hidden page, so each of those frames sat 36 s to 284 s until it woke (field
    // 2026-11-30, window-open.log: every late answer `hidden: true`, `gotAt` = the answer's own
    // second, at load 0.6 too). Animation frames still stop while hidden.
    #[cfg(target_os = "macos")]
    let builder = builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    if native_drop {
        return Ok(builder);
    }
    Ok(builder
    // Disable Tauri's OS-level drag/drop handler so the webview's own HTML5
    // drag-and-drop (Kanban / Eisenhower task cards) fires. With this left on
    // (the default), the native handler swallows dragover/drop events.
    .disable_drag_drop_handler())
}

/// No project registered on this machine yet: `~/.dreamcontext/vaults.json` is missing or its
/// `vaults` list is empty. An unreadable or malformed file, or no HOME, reads as "has projects"
/// (the handler stays off, today's behaviour).
fn first_run_no_projects() -> bool {
    let Some(home) = std::env::var_os("HOME") else { return false };
    let file = std::path::Path::new(&home).join(".dreamcontext").join("vaults.json");
    match std::fs::read_to_string(&file) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(text) => match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(v) => v.get("vaults").and_then(|a| a.as_array()).map_or(false, |a| a.is_empty()),
            Err(_) => false,
        },
    }
}

// ─── Error window (instead of crashing) ───────────────────────────────────────

/// A failed startup opens the setup window in its error mode (src/node_setup.rs), which
/// offers "Try again" and "Quit" instead of a read-only message.
fn show_error_window(app: &AppHandle, msg: &str) {
    node_setup::show_error(app, msg);
}

#[cfg(test)]
mod apps_running_tests {
    use super::parse_running_count;

    #[test]
    fn counts_only_a_200_with_a_number() {
        assert_eq!(parse_running_count(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"count\":2}"), Some(2));
        assert_eq!(parse_running_count(b"HTTP/1.1 200 OK\r\n\r\n{\"count\":0}"), Some(0));
        // A server from before Apps answers 404: no app windows.
        assert_eq!(parse_running_count(b"HTTP/1.1 404 Not Found\r\n\r\n{\"error\":\"No route\"}"), None);
        assert_eq!(parse_running_count(b"HTTP/1.1 200 OK\r\n\r\n{\"count\":\"2\"}"), None);
        assert_eq!(parse_running_count(b"garbage"), None);
    }
}

/// Boot waits for a slow server that is alive, fails at once on one that died, and is never
/// held by a server that accepts and then stalls (owner, 2026-11-29: a busy Mac turned "slow"
/// into "couldn't start" and the server was killed).
#[cfg(all(test, unix))]
mod poll_health_tests {
    use super::{poll_health, ChildHandle};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    fn child(cmd: &str) -> ChildHandle {
        Arc::new(Mutex::new(Some(Command::new("/bin/sh").args(["-c", cmd]).spawn().unwrap())))
    }

    fn reap(h: &ChildHandle) {
        if let Some(mut c) = h.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    #[test]
    fn a_server_that_exits_fails_at_once_with_its_status() {
        let h = child("exit 3");
        let t = Instant::now();
        let err = poll_health(free_port(), &h, Duration::from_secs(15), Duration::from_secs(120), || {}).unwrap_err();
        assert!(t.elapsed() < Duration::from_secs(3), "waited {:?}", t.elapsed());
        assert!(err.contains("stopped while starting"), "{err}");
        assert!(err.contains('3'), "{err}");
        reap(&h);
    }

    #[test]
    fn a_living_server_past_the_normal_budget_is_waited_for_and_the_notice_runs_once() {
        let h = child("sleep 30");
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        // A stalled start on a busy Mac: for 1.5s every request is dropped unanswered, then 200.
        let server = thread::spawn(move || {
            let ready_at = Instant::now() + Duration::from_millis(1500);
            for s in l.incoming() {
                let Ok(mut s) = s else { continue };
                if Instant::now() < ready_at {
                    drop(s);
                    continue;
                }
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
                return;
            }
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let c = Arc::clone(&calls);
        let res = poll_health(port, &h, Duration::from_millis(400), Duration::from_secs(20), move || {
            c.fetch_add(1, Ordering::SeqCst);
        });
        server.join().unwrap();
        assert!(res.is_ok(), "{res:?}");
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        reap(&h);
    }

    #[test]
    fn a_server_that_accepts_and_stalls_cannot_hold_the_loop_past_the_cap() {
        let h = child("sleep 30");
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        // Accept every connection and never answer.
        thread::spawn(move || {
            let mut held = Vec::new();
            for s in l.incoming() {
                held.push(s);
            }
        });
        let t = Instant::now();
        let err = poll_health(port, &h, Duration::from_millis(300), Duration::from_secs(2), || {}).unwrap_err();
        assert!(t.elapsed() < Duration::from_secs(4), "waited {:?}", t.elapsed());
        assert!(err.contains("did not become ready"), "{err}");
        reap(&h);
    }

    #[test]
    fn a_non_200_answer_is_not_ready() {
        let h = child("sleep 30");
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        thread::spawn(move || {
            for s in l.incoming() {
                if let Ok(mut s) = s {
                    let mut buf = [0u8; 512];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(b"HTTP/1.1 503 Service Unavailable\r\nX-Code: 200\r\n\r\n");
                }
            }
        });
        let err = poll_health(port, &h, Duration::from_millis(200), Duration::from_secs(1), || {}).unwrap_err();
        assert!(err.contains("did not become ready"), "{err}");
        reap(&h);
    }
}
