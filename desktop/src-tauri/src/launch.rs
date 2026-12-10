//! How to start the board: the installed "board-ai" command (npm i -g), else npx on the GitHub release tarball.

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

/// The npx package of the newest GitHub release (release.yml attaches it under this fixed name).
pub const RELEASE_TARBALL: &str =
    "https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz";

/// `name` on this machine's PATH, if any.
fn on_path(name: &str) -> Option<PathBuf> {
    find_on_path(
        name,
        std::env::var("PATH").ok().as_deref(),
        std::env::var("PATHEXT").ok().as_deref(),
        cfg!(windows),
        |p| p.is_file(),
    )
}

/// A command line that starts the board.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BoardCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// How the menu names it.
    pub via: Via,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via {
    /// The installed board-ai command.
    Installed,
    /// npx on the release tarball (downloaded on first use, then from npm's cache).
    Npx,
}

impl Via {
    pub fn label(self) -> &'static str {
        match self {
            Self::Installed => "board-ai",
            Self::Npx => "npx",
        }
    }
}

/// The installed board-ai first; else npx (Node.js) with the release tarball; else nothing can start the board.
pub fn board_command(
    port: u16,
    board_ai: Option<PathBuf>,
    npx: Option<PathBuf>,
) -> Option<BoardCommand> {
    if let Some(program) = board_ai {
        return Some(BoardCommand {
            program,
            args: start_args(port),
            via: Via::Installed,
        });
    }
    npx.map(|program| {
        let mut args = vec!["--yes".to_owned(), RELEASE_TARBALL.to_owned()];
        args.extend(start_args(port));
        BoardCommand {
            program,
            args,
            via: Via::Npx,
        }
    })
}

/// What this machine can run to start the board on `port`.
pub fn find_board_command(port: u16) -> Option<BoardCommand> {
    board_command(port, on_path("board-ai"), on_path("npx"))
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
    fn installed_command_first_then_npx() {
        let installed = board_command(
            3400,
            Some(PathBuf::from("C:/npm/board-ai.cmd")),
            Some(PathBuf::from("C:/node/npx.cmd")),
        )
        .unwrap();
        assert_eq!(installed.via, Via::Installed);
        assert_eq!(installed.program, PathBuf::from("C:/npm/board-ai.cmd"));
        assert_eq!(installed.args, start_args(3400));

        let npx = board_command(3400, None, Some(PathBuf::from("C:/node/npx.cmd"))).unwrap();
        assert_eq!(npx.via, Via::Npx);
        assert_eq!(
            npx.args,
            [
                "--yes",
                RELEASE_TARBALL,
                "start",
                "--no-open",
                "--port",
                "3400"
            ]
        );
        assert!(RELEASE_TARBALL.starts_with("https://github.com/agrica/board-ai/releases/"));
        assert_eq!(board_command(3400, None, None), None);
    }

    #[test]
    fn start_arguments() {
        assert_eq!(start_args(3400), ["start", "--no-open", "--port", "3400"]);
    }
}
