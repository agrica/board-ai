//! User settings (settings.json in the app config folder) and the port they resolve to.
//!
//! The port is written by hand; the other settings are tray options the app writes itself. Keys this
//! version does not know (a newer version's, a note the user added) are kept when the app writes the file.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::board::DEFAULT_PORT;

fn yes() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// settings.json. Missing keys take their defaults, so a hand-written `{ "port": 3334 }` is a whole file.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// The board's port when it is not 3333 (the launcher's --port).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    /// "Démarrer le board automatiquement": start the board when nothing answers (default on).
    #[serde(default = "yes", skip_serializing_if = "is_true")]
    pub auto_start_board: bool,
    /// "Verrouiller les widgets": no drag, no resize, drag strip hidden.
    #[serde(default, skip_serializing_if = "is_false")]
    pub locked: bool,
    /// "Rester sous les fenêtres" for every widget that has no choice of its own.
    #[serde(default, skip_serializing_if = "is_false")]
    pub below_windows: bool,
    /// Keys this version does not know, written back as they were.
    #[serde(flatten)]
    pub other: serde_json::Map<String, serde_json::Value>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            port: None,
            auto_start_board: true,
            locked: false,
            below_windows: false,
            other: serde_json::Map::new(),
        }
    }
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

    /// Writes a temporary file then renames it over the old one. A file that exists but does not parse is left
    /// alone (the user is probably editing it): the change then lasts until the app quits.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Ok(text) = std::fs::read_to_string(path)
            && serde_json::from_str::<Settings>(&text).is_err()
        {
            return Err(std::io::Error::other(
                "settings.json does not parse; not overwriting it",
            ));
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(self)? + "\n")?;
        std::fs::rename(&tmp, path)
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

    fn with_port(port: u16) -> Settings {
        Settings {
            port: Some(port),
            ..Settings::default()
        }
    }

    #[test]
    fn env_then_settings_then_default() {
        let none = Settings::default();
        let custom = with_port(3400);
        assert_eq!(resolve_port(None, &none), 3333);
        assert_eq!(resolve_port(None, &custom), 3400);
        assert_eq!(resolve_port(Some("3500"), &custom), 3500);
        assert_eq!(resolve_port(Some(" 3500 "), &none), 3500);
        assert_eq!(resolve_port(Some("abc"), &custom), 3400);
        assert_eq!(resolve_port(Some("70000"), &none), 3333);
        assert_eq!(resolve_port(Some("0"), &with_port(0)), 3333);
    }

    #[test]
    fn reads_settings_and_survives_a_bad_file() {
        let dir =
            std::env::temp_dir().join(format!("board-ai-desktop-settings-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        assert_eq!(Settings::load(&path), Settings::default());
        std::fs::write(&path, r#"{"port": 3401}"#).unwrap();
        assert_eq!(Settings::load(&path), with_port(3401));
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(Settings::load(&path), Settings::default());
        assert!(
            Settings::default().save(&path).is_err(),
            "a file being edited is not overwritten"
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{not json");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn defaults_and_round_trip_keep_unknown_keys() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert!(s.auto_start_board && !s.locked && !s.below_windows);

        let dir = std::env::temp_dir().join(format!(
            "board-ai-desktop-settings-rt-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("settings.json");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&path, r#"{"port": 3402, "note": "mine"}"#).unwrap();
        let mut s = Settings::load(&path);
        s.locked = true;
        s.auto_start_board = false;
        s.save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"note\": \"mine\""), "{text}");
        assert!(text.contains("\"autoStartBoard\": false"), "{text}");
        assert!(
            !text.contains("belowWindows"),
            "defaults are not written: {text}"
        );
        let back = Settings::load(&path);
        assert_eq!(back, s);
        assert_eq!(back.port, Some(3402));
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
