//! "Démarrer avec Windows": a value in the current user's Run key (HKCU), never the machine-wide one.
//!
//! The auto-launch crate is used directly rather than through tauri-plugin-autostart: the plugin cannot
//! choose the Windows enable mode, and its default writes HKLM (all users) whenever the app runs elevated.
//! Nothing here is reachable from a webview.

/// Name of the Run value (and of the matching Task Manager "startup apps" entry).
const APP_NAME: &str = "Board AI";

fn launcher() -> Result<auto_launch::AutoLaunch, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    auto_launch::AutoLaunchBuilder::new()
        .set_app_name(APP_NAME)
        .set_app_path(&exe.to_string_lossy())
        .set_windows_enable_mode(auto_launch::WindowsEnableMode::CurrentUser)
        .build()
        .map_err(|e| e.to_string())
}

pub fn is_enabled() -> bool {
    launcher()
        .and_then(|l| l.is_enabled().map_err(|e| e.to_string()))
        .unwrap_or(false)
}

pub fn set_enabled(enabled: bool) -> Result<(), String> {
    let launcher = launcher()?;
    if enabled {
        launcher.enable().map_err(|e| e.to_string())
    } else {
        launcher.disable().map_err(|e| e.to_string())?;
        forget_task_manager_entry();
        Ok(())
    }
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
