//! Finding the "board-ai" command (installed with npm i -g) to start the board from the tray.

use std::path::{Path, PathBuf};

/// The first `name` on PATH that the system can run: on Windows, with one of the PATHEXT extensions
/// (npm installs board-ai.cmd there; the extensionless sh script next to it cannot run without a shell).
pub fn find_on_path(
    name: &str,
    path: Option<&str>,
    pathext: Option<&str>,
    windows: bool,
    exists: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let path = path?;
    let separator = if windows { ';' } else { ':' };
    let extensions: Vec<String> = if windows {
        pathext
            .unwrap_or(".COM;.EXE;.BAT;.CMD")
            .split(';')
            .map(|e| e.trim().to_ascii_lowercase())
            .filter(|e| e.starts_with('.') && e != ".ps1")
            .collect()
    } else {
        vec![String::new()]
    };
    path.split(separator)
        .map(|dir| dir.trim().trim_matches('"'))
        .filter(|dir| !dir.is_empty())
        .flat_map(|dir| {
            extensions
                .iter()
                .map(move |ext| Path::new(dir).join(format!("{name}{ext}")))
        })
        .find(|candidate| exists(candidate))
}

/// The board-ai command of this machine, if any.
pub fn board_ai() -> Option<PathBuf> {
    find_on_path(
        "board-ai",
        std::env::var("PATH").ok().as_deref(),
        std::env::var("PATHEXT").ok().as_deref(),
        cfg!(windows),
        |p| p.is_file(),
    )
}

/// The arguments that start the board in the background on `port`, without opening a browser (the
/// launcher reuses a board already running there instead of starting a second one).
pub fn start_args(port: u16) -> Vec<String> {
    vec![
        "start".into(),
        "--no-open".into(),
        "--port".into(),
        port.to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_cmd_shim_on_windows() {
        let have = |p: &Path| {
            p == Path::new("C:/npm").join("board-ai.cmd")
                || p == Path::new("C:/npm").join("board-ai")
        };
        let found = find_on_path(
            "board-ai",
            Some("C:/Windows;\"C:/npm\";"),
            Some(".COM;.EXE;.BAT;.CMD;.PS1"),
            true,
            have,
        );
        assert_eq!(found, Some(Path::new("C:/npm").join("board-ai.cmd")));
    }

    #[test]
    fn never_picks_a_powershell_script_or_a_bare_shim_on_windows() {
        let have = |p: &Path| p.ends_with("board-ai.ps1") || p.ends_with("board-ai");
        assert_eq!(
            find_on_path("board-ai", Some("C:/npm"), Some(".PS1;.CMD"), true, have),
            None
        );
    }

    #[test]
    fn bare_name_elsewhere_and_no_path() {
        let have = |p: &Path| p == Path::new("/usr/local/bin/board-ai");
        assert_eq!(
            find_on_path(
                "board-ai",
                Some("/usr/bin:/usr/local/bin"),
                None,
                false,
                have
            ),
            Some(PathBuf::from("/usr/local/bin/board-ai"))
        );
        assert_eq!(find_on_path("board-ai", None, None, false, |_| true), None);
    }

    #[test]
    fn start_arguments() {
        assert_eq!(start_args(3400), ["start", "--no-open", "--port", "3400"]);
    }
}
