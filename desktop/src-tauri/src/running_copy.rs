// macOS: the bundle this process runs from stays on disk until the app is opened again.
//
// An update replaces the bundle while the app is open, and both updaters (the in-app one and
// `dreamcontext app install`) then deleted the old one. From that moment macOS cannot check the
// running process against its own code any more: `codesign -v <pid>` answers "No such file or
// directory" (measured 2026-12-23 with a dummy app; the same swap with the old bundle kept
// passes). The microphone permission is granted to a signature, so an app left open across an
// update can lose its microphone until it is reopened. Chromium keeps a copy for the same reason
// (chrome/browser/mac/code_sign_clone_manager.h).
//
// Made only when an update is about to be installed: a copy-on-write clone (no disk space until
// the original goes), whose main executable is a HARD LINK to the running one, because the check
// follows the running file itself. `src/lib/running-app-copy.ts` is the CLI's half and uses the
// same folder. Best-effort: without a copy the update goes on as it always did.

use std::io;
use std::path::{Path, PathBuf};

fn dir(home: &Path) -> PathBuf {
    home.join(".dreamcontext").join("running-app")
}

/// Keep `app` (whose running executable is `exe`) under `home` for as long as this run lasts.
fn keep(home: &Path, app: &Path, exe: &Path) -> io::Result<PathBuf> {
    let inside = exe.strip_prefix(app).map_err(io::Error::other)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let root = dir(home);
    std::fs::create_dir_all(&root)?;
    // Never a `.app`: LaunchServices must not take it for an installed copy.
    let copy = root.join(format!("{}-{stamp}.bundle", std::process::id()));
    let made = (|| {
        let out = std::process::Command::new("/bin/cp").arg("-c").arg("-R").arg(app).arg(&copy).output()?;
        if !out.status.success() {
            return Err(io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_string()));
        }
        let linked = copy.join(inside);
        std::fs::remove_file(&linked)?;
        std::fs::hard_link(exe, &linked)
    })();
    if let Err(e) = made {
        let _ = std::fs::remove_dir_all(&copy);
        return Err(e);
    }
    Ok(copy)
}

/// Called right before the in-app updater replaces the bundle.
pub(crate) fn keep_before_update() {
    let (Some(home), Ok(exe)) = (crate::node_runtime::home_dir(), std::env::current_exe()) else { return };
    let Some(app) = crate::app_manifest::bundle_of(&exe) else { return };
    match keep(&home, &app, &exe) {
        Ok(_) => crate::applog::log("[updater] the running version is kept until the app is reopened"),
        Err(e) => crate::applog::log(&format!("[updater] the running version could not be kept: {e}")),
    }
}

/// A fresh launch of the installed app: the copies of earlier runs are no longer needed.
/// Not from a build folder, whose launch says nothing about the installed app.
pub(crate) fn sweep_on_launch(home: &Path) {
    let installed = std::env::current_exe()
        .ok()
        .and_then(|exe| crate::app_manifest::bundle_of(&exe))
        .is_some_and(|app| crate::app_manifest::is_install_location(&app, home));
    if installed {
        let old = dir(home);
        std::thread::spawn(move || {
            let _ = std::fs::remove_dir_all(old);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    #[test]
    fn the_running_executable_outlives_its_bundle() {
        let root = std::env::temp_dir().join(format!("dc-running-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = root.join("X.app");
        let exe = app.join("Contents/MacOS/x");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "code").unwrap();
        std::fs::write(app.join("Contents/Info.plist"), "plist").unwrap();
        let ino = std::fs::metadata(&exe).unwrap().ino();

        let copy = keep(&root, &app, &exe).unwrap();
        std::fs::remove_dir_all(&app).unwrap();
        assert_eq!(std::fs::metadata(copy.join("Contents/MacOS/x")).unwrap().ino(), ino);
        assert_eq!(std::fs::read_to_string(copy.join("Contents/Info.plist")).unwrap(), "plist");

        // Nothing half-made is left when it fails.
        assert!(keep(&root, &app, &exe).is_err());
        assert_eq!(std::fs::read_dir(dir(&root)).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }
}
