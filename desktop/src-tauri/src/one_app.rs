#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

// macOS: exactly one dreamcontext app runs, and every link reaches it.
//
// The owner saw two notches drawn over each other, a question's Answer opening a SECOND
// window, and a laggy Mac (2026-11-28). The one root under all three: an old copy of the app
// (a backup folder a local cut left behind) was running beside the installed one. Nothing had
// launched it on purpose. A banner click ran `open dreamcontext://…`, and LaunchServices hands
// a scheme (or an `open -b <id>`) to ANY registered bundle with that id; about forty copies
// were registered (backups, rollbacks, worktree builds, the Trash) and it picked the backup.
// That copy drew its own notch, opened its own window for Answer and ran a second dashboard
// server with its own file watchers.
//
// Two guards, both here, both on every Mac:
// 1. At launch, a copy at ANOTHER path that finds one already running steps aside: the
//    installed copy (the one `~/.dreamcontext/app.json` names, else one in an Applications
//    folder) wins. A loser forwards its links to the winner, brings it forward and exits
//    before any server, window or notch exists. When the newcomer is the installed copy, the
//    stray one is asked to quit instead. The same path twice is an update restart, never a
//    second app.
// 2. The running copy unregisters every OTHER registered bundle with its id from
//    LaunchServices, so the next `open dreamcontext://…` or `open -b` can only resolve to it.
//    The bundles stay on disk; launching one by hand registers it again, and guard 1 catches it.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// What this launch does about another running copy.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Role {
    /// Nobody else runs (or only this bundle, restarting): boot normally.
    Primary,
    /// Another copy owns the Mac: hand it the links and exit.
    DeferTo(PathBuf),
    /// This is the installed copy and stray ones run: ask them to quit, then boot.
    TakeOver(Vec<PathBuf>),
}

/// Decide from this bundle's path, the OTHER running copies (path, finished launching), and the
/// installed one.
pub(crate) fn decide(me: &Path, running: &[(PathBuf, bool)], installed: Option<&Path>) -> Role {
    let running: Vec<&(PathBuf, bool)> = running.iter().filter(|(p, _)| p.as_path() != me).collect();
    let others: Vec<PathBuf> = running.iter().map(|(p, _)| p.clone()).collect();
    if others.is_empty() {
        return Role::Primary;
    }
    if installed == Some(me) {
        return Role::TakeOver(others);
    }
    if let Some(inst) = installed {
        if let Some(winner) = others.iter().find(|p| p.as_path() == inst) {
            return Role::DeferTo(winner.clone());
        }
    }
    // Neither is the installed copy. One that has finished launching owns the Mac: a newcomer
    // never boots beside it.
    if let Some((up, _)) = running.iter().find(|(_, finished)| *finished) {
        return Role::DeferTo(up.clone());
    }
    // Only copies starting at this same moment: the first path wins, a rule both sides agree
    // on, so they never both step aside.
    let first = others.iter().min().expect("others is not empty");
    if me < first.as_path() {
        Role::Primary
    } else {
        Role::DeferTo(first.clone())
    }
}

/// The bundles LaunchServices should forget: every registered copy except this one, and only
/// when this one IS the installed copy. A build, DMG or backup copy that runs while the installed
/// one is closed forgets nothing: it must never take the links away from the installed app.
pub(crate) fn strays(me: &Path, registered: &[PathBuf], installed: Option<&Path>) -> Vec<PathBuf> {
    if installed != Some(me) {
        return Vec::new();
    }
    let mut out: Vec<PathBuf> = registered.iter().filter(|p| p.as_path() != me).cloned().collect();
    out.sort();
    out.dedup();
    out
}

/// The installed copy: app.json's `path`, else this bundle when it sits in an Applications folder.
pub(crate) fn installed_bundle(home: &Path, me: &Path) -> Option<PathBuf> {
    let raw = std::fs::read_to_string(home.join(".dreamcontext").join("app.json")).ok();
    let recorded = raw
        .and_then(|r| serde_json::from_str::<serde_json::Value>(&r).ok())
        .and_then(|v| v.get("path").and_then(|p| p.as_str()).map(PathBuf::from))
        .filter(|p| p.is_dir());
    match recorded {
        Some(p) => Some(p),
        None if crate::app_manifest::is_install_location(me, home) => Some(me.to_path_buf()),
        None => None,
    }
}

/// Set when this launch stepped aside: the running copy its links go to.
static FORWARD_TO: OnceLock<PathBuf> = OnceLock::new();

/// The copy this launch hands its links to, when it stepped aside.
pub(crate) fn forward_target() -> Option<&'static PathBuf> {
    FORWARD_TO.get()
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2_app_kit::{NSRunningApplication, NSWorkspace};
    use objc2_foundation::NSString;

    const LSREGISTER: &str =
        "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

    fn path_of(url: Option<objc2::rc::Retained<objc2_foundation::NSURL>>) -> Option<PathBuf> {
        url.and_then(|u| u.path()).map(|p| PathBuf::from(p.to_string()))
    }

    /// Running copies with this bundle id, as (app, bundle path). This process is among them;
    /// `decide` and `strays` drop this bundle's own path (an update restart is the same path).
    fn running_others(bundle_id: &str) -> Vec<(objc2::rc::Retained<NSRunningApplication>, PathBuf)> {
        let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(bundle_id));
        apps.iter()
            .filter_map(|a| path_of(a.bundleURL()).map(|p| (a, p)))
            .collect()
    }

    /// Guard 1. Called first thing in setup. True = this launch must not boot (it stepped aside).
    pub(crate) fn claim(bundle_id: &str, background: bool) -> bool {
        let Ok(exe) = std::env::current_exe() else { return false };
        let Some(me) = crate::app_manifest::bundle_of(&exe) else { return false }; // `tauri dev`
        let Some(home) = crate::node_runtime::home_dir() else { return false };
        let others = running_others(bundle_id);
        let paths: Vec<(PathBuf, bool)> = others.iter().map(|(a, p)| (p.clone(), a.isFinishedLaunching())).collect();
        match decide(&me, &paths, installed_bundle(&home, &me).as_deref()) {
            Role::Primary => false,
            Role::TakeOver(stray) => {
                for (app, p) in &others {
                    if stray.contains(p) && p != &me {
                        crate::applog::log(&format!("[one-app] asking the stray copy {} to quit", p.display()));
                        if !app.terminate() {
                            let _ = app.forceTerminate();
                        }
                    }
                }
                false
            }
            Role::DeferTo(winner) => {
                crate::applog::log(&format!(
                    "[one-app] {} is already running; {} hands over and exits",
                    winner.display(),
                    me.display()
                ));
                let _ = FORWARD_TO.set(winner.clone());
                let not_installed = installed_bundle(&home, &me).as_deref() != Some(me.as_path());
                // Bring the running copy forward (its Reopen shows its Launcher), unless this
                // launch was a background one that nobody is looking at.
                if !background {
                    let _ = std::process::Command::new("/usr/bin/open").arg("-a").arg(&winner).status();
                }
                // A copy that is not the installed one also takes itself out of LaunchServices
                // (launching it registered it), so the next link cannot pick it again.
                if not_installed {
                    unregister(&me);
                }
                // Links macOS hands this launch arrive as RunEvent::Opened just after setup;
                // `forward` leaves right after passing them on. This is the fallback for a launch
                // that brought no link (a slow cold launch still has 4 s).
                exit_soon(4000);
                true
            }
        }
    }

    /// Hand links that reached a copy which stepped aside to the running one.
    pub(crate) fn forward(urls: &[tauri::Url]) -> bool {
        let Some(target) = forward_target() else { return false };
        for u in urls {
            let _ = std::process::Command::new("/usr/bin/open").arg("-a").arg(target).arg(u.as_str()).status();
        }
        exit_soon(300);
        true
    }

    fn exit_soon(ms: u64) {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(ms));
            std::process::exit(0);
        });
    }

    fn unregister(p: &Path) -> bool {
        let ok = std::process::Command::new(LSREGISTER)
            .arg("-u")
            .arg(p)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        crate::applog::log(&format!(
            "[one-app] {} {} from LaunchServices",
            if ok { "unregistered" } else { "could not unregister" },
            p.display()
        ));
        ok
    }

    /// Guard 2. Off the main thread, after boot: LaunchServices forgets every other copy.
    pub(crate) fn forget_strays(bundle_id: String) {
        std::thread::spawn(move || {
            let Ok(exe) = std::env::current_exe() else { return };
            let Some(me) = crate::app_manifest::bundle_of(&exe) else { return };
            let Some(home) = crate::node_runtime::home_dir() else { return };
            let installed = installed_bundle(&home, &me);
            if installed.as_deref() != Some(me.as_path()) {
                return; // only the installed copy decides which copies LaunchServices knows
            }
            let registered: Vec<PathBuf> = NSWorkspace::sharedWorkspace()
                .URLsForApplicationsWithBundleIdentifier(&NSString::from_str(&bundle_id))
                .iter()
                .filter_map(|u| u.path().map(|p| PathBuf::from(p.to_string())))
                .collect();
            // A stray that is still quitting (TakeOver) is unregistered too: being registered is
            // what lets the next link launch it again, running or not.
            for p in strays(&me, &registered, installed.as_deref()) {
                unregister(&p);
            }
            // And this copy is registered, so links resolve to it.
            let _ = std::process::Command::new(LSREGISTER)
                .arg("-f")
                .arg(&me)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        });
    }
}

#[cfg(target_os = "macos")]
pub(crate) use mac::{claim, forget_strays, forward};

#[cfg(test)]
mod tests {
    use super::*;

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    #[test]
    fn alone_or_restarting_boots() {
        assert_eq!(decide(&p("/Applications/d.app"), &[], None), Role::Primary);
        // An update restart: the old process of the SAME bundle is still exiting.
        assert_eq!(decide(&p("/Applications/d.app"), &[(p("/Applications/d.app"), true)], Some(&p("/Applications/d.app"))), Role::Primary);
    }

    #[test]
    fn a_backup_steps_aside_for_the_installed_copy() {
        let installed = p("/Applications/d.app");
        let role = decide(&p("/Users/x/yedek/d.app"), &[(installed.clone(), true)], Some(&installed));
        assert_eq!(role, Role::DeferTo(installed));
    }

    #[test]
    fn the_installed_copy_takes_over_from_a_running_backup() {
        let installed = p("/Applications/d.app");
        let role = decide(&installed, &[(p("/Users/x/yedek/d.app"), true)], Some(&installed));
        assert_eq!(role, Role::TakeOver(vec![p("/Users/x/yedek/d.app")]));
    }

    #[test]
    fn with_no_installed_copy_the_first_path_wins_on_both_sides() {
        // Two copies started together (neither finished launching): exactly one steps aside.
        assert_eq!(decide(&p("/b/d.app"), &[(p("/a/d.app"), false)], None), Role::DeferTo(p("/a/d.app")));
        assert_eq!(decide(&p("/a/d.app"), &[(p("/b/d.app"), false)], None), Role::Primary);
    }

    #[test]
    fn a_newcomer_never_boots_beside_a_copy_already_up() {
        // A /Users build opened while a /Volumes DMG copy runs: the build sorts first, still defers.
        let dmg = p("/Volumes/d/d.app");
        assert_eq!(decide(&p("/Users/w/d.app"), &[(dmg.clone(), true)], None), Role::DeferTo(dmg));
    }

    #[test]
    fn the_installed_copy_is_preferred_among_several() {
        let installed = p("/Applications/d.app");
        let role = decide(&p("/c/d.app"), &[(p("/a/d.app"), true), (installed.clone(), true)], Some(&installed));
        assert_eq!(role, Role::DeferTo(installed));
    }

    #[test]
    fn every_other_registered_copy_is_a_stray_for_the_installed_copy() {
        let me = p("/Applications/d.app");
        let reg = vec![p("/x/d.app"), me.clone(), p("/a/d.app"), p("/x/d.app")];
        assert_eq!(strays(&me, &reg, Some(&me)), vec![p("/a/d.app"), p("/x/d.app")]);
    }

    #[test]
    fn a_copy_that_is_not_installed_forgets_nothing() {
        // A worktree build run while the installed app is closed must not unregister it.
        let installed = p("/Applications/d.app");
        let build = p("/w/target/release/bundle/macos/d.app");
        assert!(strays(&build, &[installed.clone(), build.clone()], Some(&installed)).is_empty());
        assert!(strays(&build, &[installed, build.clone()], None).is_empty());
    }

    #[test]
    fn the_installed_copy_comes_from_app_json_else_the_applications_folder() {
        let home = std::env::temp_dir().join(format!("one-app-{}", std::process::id()));
        let app = home.join("Applications").join("d.app");
        std::fs::create_dir_all(&app).unwrap();
        // No app.json: a bundle in ~/Applications is the installed one; elsewhere none is.
        assert_eq!(installed_bundle(&home, &app), Some(app.clone()));
        assert_eq!(installed_bundle(&home, &p("/tmp/elsewhere/d.app")), None);
        // app.json names an existing bundle: that one, wherever this one runs from.
        std::fs::create_dir_all(home.join(".dreamcontext")).unwrap();
        std::fs::write(home.join(".dreamcontext/app.json"), format!("{{\"path\":\"{}\"}}", app.display())).unwrap();
        assert_eq!(installed_bundle(&home, &p("/tmp/elsewhere/d.app")), Some(app.clone()));
        let _ = std::fs::remove_dir_all(&home);
    }
}
