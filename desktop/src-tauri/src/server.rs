//! The board server this app started (auto-start or "Démarrer le board"): a hidden child process whose output goes
//! to board-ai-server.log, stopped on "Quitter". A board the app did not start is never stopped.

use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::launch::BoardCommand;

/// How long a clean stop (Ctrl+Break, the launcher's SIGBREAK path) may take before the process tree is killed.
/// The launcher itself forces its exit after 5 s.
const STOP_WITHIN: Duration = Duration::from_secs(7);

pub struct Server {
    child: Child,
}

impl Server {
    /// Starts `command` with no console window, in its own process group (so a Ctrl+Break reaches it and its
    /// children only), stdin closed and stdout/stderr appended to `log`.
    pub fn start(command: &BoardCommand, log: &Path) -> std::io::Result<Self> {
        if let Some(dir) = log.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let out = std::fs::File::create(log)?;
        let err = out.try_clone()?;
        let mut cmd = Command::new(&command.program);
        cmd.args(&command.args)
            .stdin(Stdio::null())
            .stdout(out)
            .stderr(err)
            // The board's own launcher must not open a browser, whatever the arguments say.
            .env("BOARD_NO_OPEN", "1");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
        }
        Ok(Self {
            child: cmd.spawn()?,
        })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// False once the process (the board-ai or npx command) has exited.
    pub fn is_running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Asks for a clean shutdown (Ctrl+Break to its process group: the launcher's SIGBREAK path releases its lock
    /// and closes the history database), then kills the whole process tree if it is still there.
    pub fn stop(mut self) {
        if !self.is_running() {
            return;
        }
        let pid = self.pid();
        if send_ctrl_break(pid) {
            let deadline = Instant::now() + STOP_WITHIN;
            while Instant::now() < deadline {
                if !self.is_running() {
                    eprintln!("[board-ai-desktop] board server (pid {pid}) stopped");
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        eprintln!(
            "[board-ai-desktop] board server (pid {pid}) did not stop: killing its process tree"
        );
        kill_tree(pid);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Ctrl+Break to the console process group `pid` leads. The child has a console of its own (hidden: created
/// with CREATE_NO_WINDOW) and this app none it could share, so it attaches to the child's console for the
/// time of the call. Only done while quitting: a debug build loses its own console here.
#[cfg(windows)]
fn send_ctrl_break(pid: u32) -> bool {
    use windows_sys::Win32::System::Console::{
        AttachConsole, CTRL_BREAK_EVENT, FreeConsole, GenerateConsoleCtrlEvent,
        SetConsoleCtrlHandler,
    };
    // SAFETY: plain Win32 calls with no pointers; the handler change only makes this process ignore the
    // Ctrl+Break while attached to the child's console.
    unsafe {
        FreeConsole();
        if AttachConsole(pid) == 0 {
            return false;
        }
        SetConsoleCtrlHandler(None, 1);
        let sent = GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid) != 0;
        FreeConsole();
        sent
    }
}

#[cfg(not(windows))]
fn send_ctrl_break(pid: u32) -> bool {
    Command::new("kill")
        .args(["-INT", &pid.to_string()])
        .status()
        .is_ok_and(|s| s.success())
}

/// The process and every process it started (cmd.exe, npx, node): Child::kill would only end the first one.
#[cfg(windows)]
fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(windows))]
fn kill_tree(_pid: u32) {}
