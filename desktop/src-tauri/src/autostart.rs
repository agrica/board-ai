//! "Démarrer avec Windows": a value in the current user's Run key (HKCU), never the machine-wide one.
//!
//! The auto-launch crate is used directly rather than through tauri-plugin-autostart: the plugin cannot
//! choose the Windows enable mode, and its default writes HKLM (all users) whenever the app runs elevated.
//! Nothing here is reachable from a webview.

use std::path::{Component, Path, PathBuf};

/// Name of the Run value (and of the matching Task Manager "startup apps" entry). The installer's uninstall
/// hook (windows/hooks.nsh) removes the same value.
const APP_NAME: &str = "Board AI";

/// A build from the source tree (cargo run): its path is `...\target\debug\board-ai-desktop.exe`, which a
/// rebuild replaces and `cargo clean` removes. Registering it would start a stale or missing program at logon.
pub fn is_dev_build(exe: &Path) -> bool {
    let parts: Vec<String> = exe
        .components()
        .filter_map(|c| match c {
            Component::Normal(p) => Some(p.to_string_lossy().to_ascii_lowercase()),
            _ => None,
        })
        .collect();
    parts
        .windows(2)
        .any(|w| w[0] == "target" && w[1] == "debug")
}

/// Why the option cannot be turned on from this executable, if it cannot: a debug build (wherever it was built
/// to) or anything under target\debug.
pub fn unavailable_reason() -> Option<&'static str> {
    match std::env::current_exe() {
        Ok(exe) if cfg!(debug_assertions) || is_dev_build(&exe) => {
            Some("build de développement (target\\debug) : installez l'application")
        }
        Ok(_) => None,
        Err(_) => Some("chemin de l'application introuvable"),
    }
}

fn launcher(exe: &Path) -> Result<auto_launch::AutoLaunch, String> {
    auto_launch::AutoLaunchBuilder::new()
        .set_app_name(APP_NAME)
        .set_app_path(&exe.to_string_lossy())
        .set_windows_enable_mode(auto_launch::WindowsEnableMode::CurrentUser)
        .build()
        .map_err(|e| e.to_string())
}

fn current_exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| e.to_string())
}

pub fn is_enabled() -> bool {
    current_exe()
        .and_then(|exe| launcher(&exe))
        .and_then(|l| l.is_enabled().map_err(|e| e.to_string()))
        .unwrap_or(false)
}

pub fn set_enabled(enabled: bool) -> Result<(), String> {
    let exe = current_exe()?;
    let launcher = launcher(&exe)?;
    if enabled {
        if unavailable_reason().is_some() {
            return Err(format!(
                "refusing to register a development build: {}",
                exe.display()
            ));
        }
        launcher.enable().map_err(|e| e.to_string())
    } else {
        launcher.disable().map_err(|e| e.to_string())?;
        forget_task_manager_entry();
        Ok(())
    }
}

/// The program a Run value starts: its command line's first token, quoted or not.
pub fn program_of(command_line: &str) -> PathBuf {
    let line = command_line.trim();
    let program = match line.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(rest),
        None => line.split(' ').next().unwrap_or(line),
    };
    PathBuf::from(program)
}

/// The installed app was moved or reinstalled elsewhere, or the option was turned on by another copy (an older
/// build): when the Run value names another program, point it at this one. Never from a development build.
pub fn sync_registered_path() {
    let Ok(exe) = current_exe() else { return };
    if unavailable_reason().is_some() {
        return;
    }
    let Some(registered) = registered_command() else {
        return;
    };
    let same = program_of(&registered)
        .to_string_lossy()
        .eq_ignore_ascii_case(&exe.to_string_lossy());
    if !same {
        match launcher(&exe).and_then(|l| l.enable().map_err(|e| e.to_string())) {
            Ok(()) => eprintln!("[board-ai-desktop] autostart now starts {}", exe.display()),
            Err(e) => eprintln!("[board-ai-desktop] autostart: {e}"),
        }
    }
}

#[cfg(windows)]
fn registered_command() -> Option<String> {
    windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Run")
        .and_then(|key| key.get_string(APP_NAME))
        .ok()
}

#[cfg(not(windows))]
fn registered_command() -> Option<String> {
    None
}

/// enable() also writes an "approved" flag under Explorer\StartupApproved\Run (what Task Manager's
/// startup page toggles) and disable() leaves it behind: remove it so turning the option off leaves the
/// registry as it was.
#[cfg(windows)]
fn forget_task_manager_entry() {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    if let Ok(key) = windows_registry::CURRENT_USER.options().write().open(KEY) {
        let _ = key.remove_value(APP_NAME);
    }
}

#[cfg(not(windows))]
fn forget_task_manager_entry() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_builds_are_development_builds() {
        assert!(is_dev_build(Path::new(
            r"C:\src\board-ai\desktop\src-tauri\target\debug\board-ai-desktop.exe"
        )));
        assert!(is_dev_build(Path::new(r"C:\x\Target\Debug\app.exe")));
        assert!(!is_dev_build(Path::new(
            r"C:\Users\me\AppData\Local\Board AI\board-ai-desktop.exe"
        )));
        assert!(!is_dev_build(Path::new(
            r"C:\target\release\board-ai-desktop.exe"
        )));
        assert!(!is_dev_build(Path::new(r"C:\debug\target\app.exe")));
    }

    #[test]
    fn reads_the_program_of_a_run_value() {
        assert_eq!(
            program_of(r#""C:\Program Files\Board AI\app.exe" --flag"#),
            PathBuf::from(r"C:\Program Files\Board AI\app.exe")
        );
        assert_eq!(
            program_of(r"C:\apps\app.exe --x"),
            PathBuf::from(r"C:\apps\app.exe")
        );
        assert_eq!(
            program_of(r#" "C:\a b\app.exe""#),
            PathBuf::from(r"C:\a b\app.exe")
        );
    }
}
