//! The macOS app menu: Tauri's default menu (About with the version, Settings, Hide, Quit, Edit,
//! Window…) plus "Check for Updates…" right under About, where Mac apps put it (2026-12-15: the
//! owner could not find a version or an update button; he chose this beside the Settings card).
//!
//! The item does not update by itself: it asks the focused window to open Settings › General,
//! whose Software update card runs the same check as its button (POST /api/launcher/app-update-check),
//! so the menu and the button can never disagree. The page listens for
//! [`CHECK_UPDATES_EVENT`] (dashboard/src/lib/updateCheckRequest.ts `MENU_CHECK_UPDATES_EVENT`).

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub(crate) const CHECK_UPDATES_ID: &str = "dreamcontext-check-updates";
pub(crate) const CHECK_UPDATES_EVENT: &str = "dreamcontext://check-updates";

/// Install the menu. A failure keeps the platform's own menu: the item is a convenience, and the
/// Settings card offers the same check.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    if let Err(e) = try_install(app) {
        crate::applog::log(&format!("[menu] the app menu keeps its default: {e}"));
    }
}

fn try_install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    // macOS: the first submenu is the app menu, About at the top.
    if let Some(app_menu) = menu.items()?.first().and_then(|k| k.as_submenu().cloned()) {
        let item = MenuItem::with_id(app, CHECK_UPDATES_ID, "Check for Updates…", true, None::<&str>)?;
        app_menu.insert(&item, 1)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == CHECK_UPDATES_ID {
            ask_focused_window(app);
        }
    });
    Ok(())
}

/// Windows that show no project (the notch, the splash, the snapshot and setup windows) never
/// take the ask: they have no Settings.
fn is_project_window(label: &str) -> bool {
    !matches!(label, "assistant" | "splash" | "html-snapshot" | "node-setup")
}

/// The focused project window opens its Settings; with none focused, the main one does.
fn ask_focused_window<R: Runtime>(app: &AppHandle<R>) {
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| is_project_window(w.label()) && w.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().find(|w| is_project_window(w.label())));
    match target {
        Some(w) => {
            let _ = w.show();
            let _ = w.set_focus();
            if let Err(e) = app.emit_to(w.label(), CHECK_UPDATES_EVENT, ()) {
                crate::applog::log(&format!("[menu] check for updates could not reach {}: {e}", w.label()));
            }
        }
        None => crate::applog::log("[menu] check for updates: no window is open"),
    }
}
