//! User settings (settings.json in the app config folder) and the port they resolve to.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::board::DEFAULT_PORT;

/// Settings the user may write by hand. Only the port for now.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Settings {
    /// The board's port when it is not 3333 (the launcher's --port).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

impl Settings {
    /// A missing or unreadable file gives the defaults: the app still starts.
    pub fn load(path: &Path) -> Self {
        match std::fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                eprintln!("[board-ai-desktop] ignoring {}: {e}", path.display());
                Self::default()
            }),
            Err(_) => Self::default(),
        }
    }
}

/// BOARD_PORT wins over settings.json, which wins over 3333. A value that is not a port is ignored.
pub fn resolve_port(env: Option<&str>, settings: &Settings) -> u16 {
    env.and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|p| *p != 0)
        .or(settings.port.filter(|p| *p != 0))
        .unwrap_or(DEFAULT_PORT)
}

/// BOARD_DESKTOP_CONFIG_DIR (tests, a portable setup) or the app config folder Tauri gives.
pub fn config_dir(env: Option<&str>, default: PathBuf) -> PathBuf {
    env.filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or(default)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_then_settings_then_default() {
        let none = Settings::default();
        let custom = Settings { port: Some(3400) };
        assert_eq!(resolve_port(None, &none), 3333);
        assert_eq!(resolve_port(None, &custom), 3400);
        assert_eq!(resolve_port(Some("3500"), &custom), 3500);
        assert_eq!(resolve_port(Some(" 3500 "), &none), 3500);
        assert_eq!(resolve_port(Some("abc"), &custom), 3400);
        assert_eq!(resolve_port(Some("70000"), &none), 3333);
        assert_eq!(resolve_port(Some("0"), &Settings { port: Some(0) }), 3333);
    }

    #[test]
    fn reads_settings_and_survives_a_bad_file() {
        let dir =
            std::env::temp_dir().join(format!("board-ai-desktop-settings-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        assert_eq!(Settings::load(&path), Settings::default());
        std::fs::write(&path, r#"{"port": 3401}"#).unwrap();
        assert_eq!(Settings::load(&path), Settings { port: Some(3401) });
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(Settings::load(&path), Settings::default());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn config_dir_override() {
        let default = PathBuf::from("C:/default");
        assert_eq!(config_dir(None, default.clone()), default);
        assert_eq!(config_dir(Some("  "), default.clone()), default);
        assert_eq!(config_dir(Some("D:/x"), default), PathBuf::from("D:/x"));
    }
}
