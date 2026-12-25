//! In-app updates. A Developer ID release installed from the DMG has no CLI behind it, so
//! the app keeps itself current: it reads `latest.json` from the latest GitHub release,
//! verifies the update's minisign signature against the pubkey in tauri.conf.json, and
//! replaces the bundle on disk. The running app is never restarted under the user; the new
//! version starts the next time they open it, and a banner says so.
//!
//! Windows cannot replace a running exe: tauri's install starts the NSIS installer and ends
//! the process on the spot. So on Windows the update is only downloaded and verified in the
//! background, then parked, and the installer runs when the user quits the app
//! (`install_parked_on_exit`, from lib.rs on `RunEvent::Exit`). It does not reopen the app.
//!
//! Identity is why this is safe for macOS permissions: every release carries the same
//! Developer ID requirement (`anchor apple generic` + the team), so an update is the same
//! app to TCC and keeps its file, microphone and automation grants.
//!
//! Two feeds, one app (plan npmsiz-beta C10). `~/.dreamcontext/update-channel.json` (written
//! by `dreamcontext app channel` / Settings → "Beta programı", src/lib/update-channel.ts) is read
//! every round: exactly `{"channel":"beta"}` → an updater on [`BETA_FEED`]; anything else (no
//! file, stable, malformed, extra keys, a symlink) → `app.updater()` on the compiled-in stable
//! endpoint, exactly as before. Both URLs are compiled in: the record can only pick between
//! them, never name one. Both feeds are checked against the same pubkey, and only a strictly
//! higher version installs, so leaving Beta never downgrades.
//!
//! "Higher" means higher than the running version AND than the bundle on disk: an app left open
//! for days is older than what a local install or `dreamcontext app update` put there meanwhile
//! (2026-12-25: a running 0.50.11 wrote 0.50.22 over an installed 0.50.23). The disk is read when
//! an update is found and again right before the write.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

/// First check after launch: late enough that the server and windows are up first.
const FIRST_CHECK: Duration = Duration::from_secs(60);
/// Then every six hours for an app that stays open for days.
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Only a CI release build updates itself: the workflow compiles with
/// `DREAMCONTEXT_UPDATER=1`. A local build would otherwise replace itself with the published
/// release the first time it checked.
pub(crate) fn compiled_in() -> bool {
    option_env!("DREAMCONTEXT_UPDATER") == Some("1")
}

/// The beta feed: a `beta.json` on the `channel-beta` prerelease, which the release workflow
/// rewrites on every publish to the newer of beta and stable. A test build may point it at a
/// loopback feed through `DREAMCONTEXT_TEST_BETA_URL` at COMPILE time; the release workflow fails
/// any build that sets it.
const BETA_FEED: &str = match option_env!("DREAMCONTEXT_TEST_BETA_URL") {
    Some(url) => url,
    None => "https://github.com/meanllbrl/dreamcontext/releases/download/channel-beta/beta.json",
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Channel {
    Stable,
    Beta,
}

/// The channel the record names. Only a plain file in a plain `~/.dreamcontext`, holding
/// exactly one key `channel` equal to `"beta"`, is Beta; every other case is Stable (the
/// unchanged path), so a damaged or planted record can never do more than leave the user on
/// stable. Same rule as `readUpdateChannel` in src/lib/update-channel.ts.
fn read_channel(home: &Path) -> Channel {
    let dir = home.join(".dreamcontext");
    match std::fs::symlink_metadata(&dir) {
        Ok(m) if m.is_dir() => {}
        _ => return Channel::Stable,
    }
    let file = dir.join("update-channel.json");
    match std::fs::symlink_metadata(&file) {
        Ok(m) if m.is_file() => {}
        _ => return Channel::Stable,
    }
    let Ok(raw) = std::fs::read_to_string(&file) else { return Channel::Stable };
    match serde_json::from_str::<serde_json::Value>(&raw) {
        Ok(serde_json::Value::Object(map)) if map.len() == 1 && map.get("channel").and_then(|c| c.as_str()) == Some("beta") => Channel::Beta,
        _ => Channel::Stable,
    }
}

/// True when the owner wrote a channel record (a plain file in a plain `~/.dreamcontext`). With
/// none, an app ahead of stable follows beta (see [`check_and_install`]); same rule as
/// `effectiveUpdateChannel` in src/lib/update-channel.ts.
fn has_channel_record(home: &Path) -> bool {
    let dir = home.join(".dreamcontext");
    matches!(std::fs::symlink_metadata(&dir), Ok(m) if m.is_dir())
        && matches!(std::fs::symlink_metadata(dir.join("update-channel.json")), Ok(m) if m.is_file())
}

fn home_dir() -> Option<PathBuf> {
    // Windows names the home folder USERPROFILE; HOME is only set by shells like Git Bash.
    #[cfg(windows)]
    return crate::node_runtime::home_dir();
    #[cfg(not(windows))]
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Mac mode (src/lib/handsfree/mac/session.ts `MacState`) keeps
/// `~/.dreamcontext/handsfree-mac/state.json` with `on: true` and the desktop server's
/// `serverPid` while a phone drives this Mac through the tunnel, and removes it on Return. No
/// update lands under a live session. A crash leaves `on: true` behind until the next server
/// boot repairs it, so a state whose server is provably gone (`kill(pid, 0)` says ESRCH) does
/// not hold the update: no phone drives a Mac through a server that is dead. Everything else
/// fails CLOSED and blocks it: a state file that exists but cannot be read or is not a JSON
/// object, `on: true` without a positive integer `serverPid` (nothing proves it stale), and a
/// pid that answers, even one reused by another process since (the next boot clears that).
fn mac_mode_allows_update(home: &Path) -> bool {
    let file = home.join(".dreamcontext").join("handsfree-mac").join("state.json");
    let raw = match std::fs::read_to_string(&file) {
        Ok(raw) => raw,
        Err(_) => return !file.exists(),
    };
    let state = match serde_json::from_str::<serde_json::Value>(&raw) {
        Ok(serde_json::Value::Object(state)) => state,
        _ => return false,
    };
    if state.get("on").and_then(|on| on.as_bool()) != Some(true) {
        return true;
    }
    // 0 and negatives are never asked: kill(0, …) is our process group, kill(-1, …) every process.
    let server_pid = state
        .get("serverPid")
        .and_then(|p| p.as_u64())
        .and_then(|p| i32::try_from(p).ok())
        .filter(|p| *p > 0);
    match server_pid {
        Some(pid) => !pid_alive(pid),
        None => false,
    }
}

/// True unless the process is provably gone. Signal 0 sends nothing, it only checks; EPERM
/// means the process exists under another user, so only ESRCH means dead.
#[cfg(unix)]
fn pid_alive(pid: i32) -> bool {
    if pid <= 0 {
        return true;
    }
    // SAFETY: kill with signal 0 delivers no signal; it reads no memory of ours.
    if unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

/// No liveness probe off unix: assume the server is alive, so the update stays held.
#[cfg(not(unix))]
fn pid_alive(_pid: i32) -> bool {
    true
}

/// The marker `dreamcontext app auto-update off` writes (src/cli/commands/app.ts). A
/// Finder-launched app never sees the variables a shell exports, so this file is the opt-out
/// it can honour.
const AUTO_UPDATE_OFF_MARKER: &str = "app-auto-update-off";

fn persisted_opt_out(home: &Path) -> bool {
    home.join(".dreamcontext").join(AUTO_UPDATE_OFF_MARKER).exists()
}

/// The same opt-outs the CLI's background app update honours: the persisted one, and the
/// variables for an app started from a shell.
fn opted_out(home: Option<&Path>) -> bool {
    let off = |k: &str| std::env::var(k).map(|v| v == "0").unwrap_or(false);
    off("DREAMCONTEXT_APP_AUTO_UPDATE") || off("DREAMCONTEXT_VERSION_CHECK") || home.is_some_and(persisted_opt_out)
}

/// The version of the installed app this process would replace. None when it cannot be read (the
/// app is missing or broken): the update then goes on, so a broken install can repair itself.
fn version_on_disk() -> Option<String> {
    #[cfg(target_os = "macos")]
    return bundle_version(&crate::app_manifest::bundle_of(&std::env::current_exe().ok()?)?);
    #[cfg(windows)]
    return crate::win::installed_version();
    #[cfg(not(any(target_os = "macos", windows)))]
    None
}

/// `CFBundleShortVersionString` of a bundle that still has the executable it names.
#[cfg(target_os = "macos")]
fn bundle_version(app: &Path) -> Option<String> {
    let contents = app.join("Contents");
    let info = plist::Value::from_file(contents.join("Info.plist")).ok()?;
    let text = |key: &str| info.as_dictionary()?.get(key)?.as_string();
    if !contents.join("MacOS").join(text("CFBundleExecutable")?).is_file() {
        return None;
    }
    text("CFBundleShortVersionString").filter(|v| crate::node_runtime::is_version_name(v)).map(str::to_string)
}

/// The version on disk when it is the published one or newer, so nothing may be written over it.
fn kept_on_disk(on_disk: Option<String>, published: &str) -> Option<String> {
    on_disk.filter(|v| crate::node_runtime::version_at_least(v, published))
}

#[derive(Debug, PartialEq, Eq)]
enum Install {
    Written,
    /// The disk already holds this version, the published one or newer: nothing was written.
    Kept(String),
    Failed(String),
}

/// Run `write` unless the disk, read at this moment, already holds `published` or newer: a local
/// install can land while the update downloads, or while it waits for the app to quit.
fn install_over_older(
    published: &str,
    on_disk: impl FnOnce() -> Option<String>,
    write: impl FnOnce() -> Result<(), String>,
) -> Install {
    if let Some(v) = kept_on_disk(on_disk(), published) {
        return Install::Kept(v);
    }
    match write() {
        Ok(()) => Install::Written,
        Err(e) => Install::Failed(e),
    }
}

fn log_kept(on_disk: &str, published: &str) {
    crate::applog::log(&format!("[updater] {published} not installed: {on_disk} is already on disk; it starts on the next launch"));
}

fn notify_ready<R: Runtime>(app: &AppHandle<R>, version: &str) {
    let _ = app
        .notification()
        .builder()
        .title(format!("dreamcontext-beta {version} is ready"))
        .body("Quit and reopen the app to start the new version.")
        .show();
}

/// The disk is ahead of this process, so only a restart is missing. Said once per version: the
/// check comes back every six hours.
fn notify_kept<R: Runtime>(app: &AppHandle<R>, on_disk: String) {
    static TOLD: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    let Ok(mut told) = TOLD.lock() else { return };
    if told.as_deref() != Some(on_disk.as_str()) {
        notify_ready(app, &on_disk);
        *told = Some(on_disk);
    }
}

/// Start the background check loop. A no-op in any build CI did not mark.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    if !compiled_in() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            // Asked every round: the opt-out and Mac mode both change while the app stays open.
            let home = home_dir();
            let opted = opted_out(home.as_deref());
            let mac_mode_ok = home.as_deref().map_or(true, mac_mode_allows_update);
            let allowed = !opted && mac_mode_ok;
            if opted {
                crate::applog::log("[updater] skipped: app auto-update is turned off");
            } else if !mac_mode_ok {
                crate::applog::log("[updater] held: Mac mode is on");
            }
            // Once a new bundle is on disk, checking again would fetch it a second time:
            // this process still reports the old version until it is reopened.
            let channel = home.as_deref().map_or(Channel::Stable, read_channel);
            let recorded = home.as_deref().is_some_and(has_channel_record);
            if allowed && check_and_install(&app, channel, recorded).await {
                return;
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// The updater for this round. Stable is `app.updater()` exactly as before this channel existed;
/// Beta is the same builder (same pubkey, same version rule) with only the endpoint swapped.
fn updater_for<R: Runtime>(app: &AppHandle<R>, channel: Channel) -> Result<tauri_plugin_updater::Updater, String> {
    match channel {
        Channel::Stable => app.updater().map_err(|e| e.to_string()),
        Channel::Beta => {
            let url = tauri::Url::parse(BETA_FEED).map_err(|e| e.to_string())?;
            app.updater_builder()
                .endpoints(vec![url])
                .map_err(|e| e.to_string())?
                .build()
                .map_err(|e| e.to_string())
        }
    }
}

/// Stable's feed with the plugin's own rule (strictly higher installs), noting whether the running
/// app is AHEAD of stable: with no channel record that makes it a beta app (see below).
fn stable_probe<R: Runtime>(
    app: &AppHandle<R>,
    ahead: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<tauri_plugin_updater::Updater, String> {
    app.updater_builder()
        .version_comparator(move |current, remote| {
            ahead.store(current > remote.version, std::sync::atomic::Ordering::SeqCst);
            remote.version > current
        })
        .build()
        .map_err(|e| e.to_string())
}

/// One feed's answer: Some(update) when a strictly higher version is published there.
async fn check_feed(updater: Result<tauri_plugin_updater::Updater, String>) -> Result<Option<tauri_plugin_updater::Update>, String> {
    updater?.check().await.map_err(|e| e.to_string())
}

/// True when a newer version was downloaded and installed over the bundle on disk.
///
/// `recorded`: the owner chose a channel. With no record, an app ahead of stable (a beta from the
/// DMG) used to read only stable's feed and wait for stable to pass it, so a newer beta never came
/// (2026-12-15, beta 0.50.3 on a Mac with no record). Now such an app reads the beta feed too.
async fn check_and_install<R: Runtime>(app: &AppHandle<R>, channel: Channel, recorded: bool) -> bool {
    let current = app.package_info().version.to_string();
    let found = if channel == Channel::Beta {
        crate::applog::log("[updater] channel: beta");
        check_feed(updater_for(app, Channel::Beta)).await
    } else if recorded {
        check_feed(updater_for(app, Channel::Stable)).await
    } else {
        let ahead = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        match check_feed(stable_probe(app, ahead.clone())).await {
            Ok(None) if ahead.load(std::sync::atomic::Ordering::SeqCst) => {
                crate::applog::log(&format!("[updater] channel: beta ({current} is ahead of stable and no channel was chosen)"));
                check_feed(updater_for(app, Channel::Beta)).await
            }
            other => other,
        }
    };
    let update = match found {
        Ok(Some(update)) => update,
        Ok(None) => {
            crate::applog::log(&format!("[updater] checked: {current} is the latest"));
            return false;
        }
        Err(e) => {
            crate::applog::log(&format!("[updater] check failed: {e}"));
            return false;
        }
    };
    let version = update.version.clone();
    if let Some(on_disk) = kept_on_disk(version_on_disk(), &version) {
        log_kept(&on_disk, &version);
        notify_kept(app, on_disk);
        return false;
    }
    crate::applog::log(&format!("[updater] {version} is available; downloading"));
    #[cfg(not(windows))]
    {
        let bytes = match update.download(|_, _| {}, || {}).await {
            Ok(bytes) => bytes,
            Err(e) => {
                crate::applog::log(&format!("[updater] {version} failed to download: {e}"));
                return false;
            }
        };
        // The app stays open on the old version: its bundle must outlive the swap. Before the
        // last look at the disk, so nothing slow stands between that look and the write.
        #[cfg(target_os = "macos")]
        crate::running_copy::keep_before_update();
        match install_over_older(&version, version_on_disk, || update.install(bytes).map_err(|e| e.to_string())) {
            Install::Written => {}
            Install::Kept(on_disk) => {
                log_kept(&on_disk, &version);
                notify_kept(app, on_disk);
                return false;
            }
            Install::Failed(e) => {
                crate::applog::log(&format!("[updater] {version} failed to install: {e}"));
                return false;
            }
        }
        crate::applog::log(&format!("[updater] {version} installed; it starts on the next launch"));
        notify_ready(app, &version);
    }
    #[cfg(windows)]
    {
        // `download` verifies the minisign signature; only a verified installer is parked.
        let bytes = match update.download(|_, _| {}, || {}).await {
            Ok(bytes) => bytes,
            Err(e) => {
                crate::applog::log(&format!("[updater] {version} failed to download: {e}"));
                return false;
            }
        };
        match PARKED.lock() {
            Ok(mut parked) => *parked = Some((update, bytes)),
            Err(_) => return false,
        }
        crate::applog::log(&format!("[updater] {version} downloaded; it installs when the app quits"));
        let _ = app
            .notification()
            .builder()
            .title(format!("dreamcontext-beta {version} is ready"))
            .body("It installs when you quit the app; reopen it to start the new version.")
            .show();
    }
    true
}

/// Windows: the verified installer `check_and_install` downloaded, waiting for the user to quit.
#[cfg(windows)]
static PARKED: std::sync::Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>> = std::sync::Mutex::new(None);

/// Windows: this exit is an `AppHandle::restart()` (lib.rs sees its ExitRequested first).
#[cfg(windows)]
static RESTARTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Remember that the app is restarting, not quitting, so a parked install reopens it.
pub fn note_restart() {
    #[cfg(windows)]
    RESTARTING.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Windows: run the parked installer now that the app is quitting. tauri starts it (passive:
/// a progress bar, no wizard; per-user, so no UAC) and ends this process before tauri's own
/// restart step. A quit stays a quit (`restart_after_install(false)`: the installer does not
/// reopen the app the user just closed); a restart is carried out by the installer instead.
/// Called after the dashboard server is reaped. A no-op when nothing is parked, and off Windows.
pub fn install_parked_on_exit() {
    #[cfg(windows)]
    {
        let parked = PARKED.lock().ok().and_then(|mut parked| parked.take());
        if let Some((update, bytes)) = parked {
            let version = update.version.clone();
            let reopen = RESTARTING.load(std::sync::atomic::Ordering::Relaxed);
            match install_over_older(&version, version_on_disk, || {
                update.restart_after_install(reopen).install(bytes).map_err(|e| e.to_string())
            }) {
                Install::Written => {}
                Install::Kept(on_disk) => log_kept(&on_disk, &version),
                Install::Failed(e) => crate::applog::log(&format!("[updater] {version} failed to start its installer: {e}")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dc-updater-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".dreamcontext").join("handsfree-mac")).unwrap();
        dir
    }

    fn mac_state(home: &Path, raw: &str) {
        std::fs::write(home.join(".dreamcontext").join("handsfree-mac").join("state.json"), raw).unwrap();
    }

    #[test]
    fn the_published_or_a_newer_version_on_disk_is_kept() {
        let disk = |v: &str| Some(v.to_string());
        assert_eq!(kept_on_disk(disk("0.50.23"), "0.50.22"), disk("0.50.23"));
        assert_eq!(kept_on_disk(disk("0.50.22"), "0.50.22"), disk("0.50.22"));
        assert_eq!(kept_on_disk(disk("0.50.9"), "0.50.22"), None, "numbers, not text");
        assert_eq!(kept_on_disk(None, "0.50.22"), None, "an unreadable app is replaced");
    }

    #[test]
    fn the_write_runs_only_over_an_older_or_unreadable_app() {
        let run = |on_disk: Option<&str>| {
            let mut wrote = false;
            let out = install_over_older("0.50.22", || on_disk.map(str::to_string), || {
                wrote = true;
                Ok(())
            });
            (out, wrote)
        };
        assert_eq!(run(Some("0.50.23")), (Install::Kept("0.50.23".into()), false));
        assert_eq!(run(Some("0.50.22")), (Install::Kept("0.50.22".into()), false));
        assert_eq!(run(Some("0.50.11")), (Install::Written, true));
        assert_eq!(run(None), (Install::Written, true));
        assert_eq!(install_over_older("0.50.22", || None, || Err("x".into())), Install::Failed("x".into()));
    }

    #[cfg(target_os = "macos")]
    fn fake_app(root: &Path, version: &str) -> PathBuf {
        let app = root.join("X.app");
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::write(app.join("Contents/MacOS/x"), "code").unwrap();
        std::fs::write(
            app.join("Contents/Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>x</string><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"#
            ),
        )
        .unwrap();
        app
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_local_install_that_lands_during_the_download_is_not_overwritten() {
        let h = home("race");
        let app = fake_app(&h, "0.50.11");
        assert_eq!(kept_on_disk(bundle_version(&app), "0.50.22"), None, "the check starts: the update is newer");
        fake_app(&h, "0.50.23");
        let out = install_over_older("0.50.22", || bundle_version(&app), || panic!("wrote over a newer app"));
        assert_eq!(out, Install::Kept("0.50.23".into()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_missing_or_broken_app_has_no_version() {
        let h = home("broken");
        assert_eq!(bundle_version(&h.join("Gone.app")), None);
        let app = fake_app(&h, "0.50.23");
        assert_eq!(bundle_version(&app).as_deref(), Some("0.50.23"));
        std::fs::remove_file(app.join("Contents/MacOS/x")).unwrap();
        assert_eq!(bundle_version(&app), None, "no executable");
        let app = fake_app(&h, "not a version");
        assert_eq!(bundle_version(&app), None);
        std::fs::write(app.join("Contents/Info.plist"), "<plist").unwrap();
        assert_eq!(bundle_version(&app), None);
    }

    #[test]
    fn mac_mode_on_blocks_the_update() {
        let h = home("on");
        // A live server: this test process.
        let me = std::process::id();
        mac_state(&h, &format!(r#"{{"on":true,"serverPid":{me},"url":"https://orbit.example"}}"#));
        assert!(!mac_mode_allows_update(&h));
        // A process of another user (launchd as root): EPERM still means alive.
        mac_state(&h, r#"{"on":true,"serverPid":1}"#);
        assert!(!mac_mode_allows_update(&h));
    }

    #[cfg(unix)]
    #[test]
    fn mac_mode_left_on_by_a_dead_server_allows_it() {
        let h = home("dead");
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let pid = child.id();
        child.wait().unwrap(); // reaped: kill(pid, 0) now says ESRCH
        mac_state(&h, &format!(r#"{{"on":true,"serverPid":{pid},"url":"https://orbit.example"}}"#));
        assert!(mac_mode_allows_update(&h));
    }

    #[test]
    fn mac_mode_on_without_a_provable_server_pid_fails_closed() {
        let h = home("nopid");
        for raw in [
            r#"{"on":true}"#,
            r#"{"on":true,"serverPid":null}"#,
            r#"{"on":true,"serverPid":"4242"}"#,
            r#"{"on":true,"serverPid":0}"#,
            r#"{"on":true,"serverPid":-1}"#,
            r#"{"on":true,"serverPid":4242.5}"#,
            r#"{"on":true,"serverPid":4294967296}"#,
        ] {
            mac_state(&h, raw);
            assert!(!mac_mode_allows_update(&h), "{raw} must block the update");
        }
    }

    #[test]
    fn no_mac_state_or_mac_mode_off_allows_it() {
        let h = home("off");
        assert!(mac_mode_allows_update(&h));
        mac_state(&h, r#"{"on":false,"serverPid":4242}"#);
        assert!(mac_mode_allows_update(&h));
    }

    #[test]
    fn an_unreadable_mac_state_fails_closed() {
        let h = home("bad");
        mac_state(&h, "{\"on\": tr");
        assert!(!mac_mode_allows_update(&h));
        mac_state(&h, "[]");
        assert!(!mac_mode_allows_update(&h));
        std::fs::remove_file(h.join(".dreamcontext").join("handsfree-mac").join("state.json")).unwrap();
        std::fs::create_dir(h.join(".dreamcontext").join("handsfree-mac").join("state.json")).unwrap();
        assert!(!mac_mode_allows_update(&h));
    }

    #[test]
    fn the_retired_cloud_trip_state_no_longer_decides() {
        let h = home("cloud");
        std::fs::create_dir_all(h.join(".dreamcontext").join("handsfree")).unwrap();
        std::fs::write(h.join(".dreamcontext").join("handsfree").join("state.json"), r#"{"phase":"away"}"#).unwrap();
        assert!(mac_mode_allows_update(&h));
    }

    fn channel_file(home: &Path, raw: &str) {
        std::fs::write(home.join(".dreamcontext").join("update-channel.json"), raw).unwrap();
    }

    #[test]
    fn only_an_exact_beta_record_is_beta() {
        let h = home("chan-beta");
        assert_eq!(read_channel(&h), Channel::Stable, "no record = stable");
        channel_file(&h, r#"{"channel":"beta"}"#);
        assert_eq!(read_channel(&h), Channel::Beta);
        channel_file(&h, "{\"channel\": \"beta\"}\n");
        assert_eq!(read_channel(&h), Channel::Beta);
    }

    #[test]
    fn stable_malformed_and_url_bearing_records_stay_stable() {
        let h = home("chan-other");
        for raw in [
            r#"{"channel":"stable"}"#,
            r#"{"channel":"BETA"}"#,
            r#"{"channel":true}"#,
            r#"{"channel":"beta","url":"https://evil.example/feed.json"}"#,
            r#"{"url":"https://evil.example/feed.json"}"#,
            r#"["beta"]"#,
            r#""beta""#,
            "{\"channel\": \"be",
            "",
        ] {
            channel_file(&h, raw);
            assert_eq!(read_channel(&h), Channel::Stable, "{raw} must stay stable");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_record_or_folder_stays_stable() {
        let h = home("chan-link");
        let elsewhere = h.join("elsewhere.json");
        std::fs::write(&elsewhere, r#"{"channel":"beta"}"#).unwrap();
        std::os::unix::fs::symlink(&elsewhere, h.join(".dreamcontext").join("update-channel.json")).unwrap();
        assert_eq!(read_channel(&h), Channel::Stable, "a symlinked record");

        let h2 = std::env::temp_dir().join(format!("dc-updater-chan-dirlink-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&h2);
        std::fs::create_dir_all(&h2).unwrap();
        let real = h2.join("real-dc");
        std::fs::create_dir_all(&real).unwrap();
        std::fs::write(real.join("update-channel.json"), r#"{"channel":"beta"}"#).unwrap();
        std::os::unix::fs::symlink(&real, h2.join(".dreamcontext")).unwrap();
        assert_eq!(read_channel(&h2), Channel::Stable, "a symlinked ~/.dreamcontext");
    }

    #[test]
    fn only_a_plain_record_file_counts_as_a_chosen_channel() {
        let h = home("record");
        assert!(!has_channel_record(&h));
        channel_file(&h, r#"{"channel":"stable"}"#);
        assert!(has_channel_record(&h));
        let h = home("record-dir");
        std::fs::create_dir_all(h.join(".dreamcontext").join("update-channel.json")).unwrap();
        assert!(!has_channel_record(&h));
    }

    #[test]
    fn a_directory_at_the_record_path_stays_stable() {
        let h = home("chan-dir");
        std::fs::create_dir(h.join(".dreamcontext").join("update-channel.json")).unwrap();
        assert_eq!(read_channel(&h), Channel::Stable);
    }

    #[test]
    fn the_beta_feed_is_the_channel_beta_release_in_a_release_build() {
        if option_env!("DREAMCONTEXT_TEST_BETA_URL").is_none() {
            assert_eq!(BETA_FEED, "https://github.com/meanllbrl/dreamcontext/releases/download/channel-beta/beta.json");
        }
        assert!(tauri::Url::parse(BETA_FEED).is_ok());
    }

    #[test]
    fn the_cli_marker_opts_out() {
        let h = home("optout");
        assert!(!persisted_opt_out(&h));
        std::fs::write(h.join(".dreamcontext").join(AUTO_UPDATE_OFF_MARKER), "").unwrap();
        assert!(persisted_opt_out(&h));
    }
}
