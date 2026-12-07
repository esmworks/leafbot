//! The local server's process as the desktop app sees it: whether it runs, which program it runs, and asking it to
//! stop or ending it. Unix answers through `ps` and `kill`. Windows answers through its process calls, as a program
//! run from a windowed app would open a console window for each look.

use std::process::Command;

/// Whether `pid` runs (a zombie, ended but not yet read by its parent, does not).
#[cfg(unix)]
pub fn alive(pid: u32) -> bool {
    let Ok(out) = Command::new("ps").args(["-o", "stat=", "-p", &pid.to_string()]).output() else { return false };
    let stat = String::from_utf8_lossy(&out.stdout);
    !stat.trim().is_empty() && !stat.trim_start().starts_with('Z')
}

/// The file name of the program `pid` runs, without `.exe`. Linux cuts the command name `ps` shows to 15
/// characters, too short for the server's, so there it is read from the program file the process runs.
#[cfg(target_os = "linux")]
pub fn program_name(pid: u32) -> Option<String> {
    let exe = std::fs::read_link(format!("/proc/{pid}/exe")).ok()?;
    let name = exe.file_name()?.to_str()?;
    // A program file replaced while it runs, as by an update, is shown with this suffix; the process still runs it.
    Some(name.strip_suffix(" (deleted)").unwrap_or(name).to_owned())
}

#[cfg(all(unix, not(target_os = "linux")))]
pub fn program_name(pid: u32) -> Option<String> {
    let out = Command::new("ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().ok()?;
    let name = String::from_utf8_lossy(&out.stdout);
    Some(std::path::Path::new(name.trim()).file_name()?.to_string_lossy().into_owned())
}

/// Asks the server `pid` to stop, as Ctrl-C would: it closes its agents and saves running turns.
#[cfg(unix)]
pub fn stop(pid: u32) {
    let _ = Command::new("kill").arg("-TERM").arg(pid.to_string()).status();
}

/// Ends `pid` at once.
#[cfg(unix)]
pub fn kill(pid: u32) {
    let _ = Command::new("kill").arg("-KILL").arg(pid.to_string()).status();
}

/// Lets `command` run on after this app, and on Windows without a console window of its own.
pub fn detach(command: &mut Command) {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW};
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
        QueryFullProcessImageNameW, TerminateProcess,
    };

    /// A process opened with some rights, closed when dropped.
    struct Process(HANDLE);

    impl Process {
        fn open(pid: u32, rights: u32) -> Option<Process> {
            let handle = unsafe { OpenProcess(rights, 0, pid) };
            (!handle.is_null()).then_some(Process(handle))
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    pub fn alive(pid: u32) -> bool {
        let Some(process) = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION) else { return false };
        let mut code = 0u32;
        unsafe { GetExitCodeProcess(process.0, &mut code) != 0 && code == STILL_ACTIVE as u32 }
    }

    pub fn program_name(pid: u32) -> Option<String> {
        let process = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        if unsafe { QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) } == 0 {
            return None;
        }
        let path = std::path::PathBuf::from(String::from_utf16_lossy(&buf[..len as usize]));
        Some(path.file_stem()?.to_string_lossy().into_owned())
    }

    pub fn stop(pid: u32) {
        let _ = std::fs::write(protocol::stop_request_file(pid), b"");
    }

    pub fn kill(pid: u32) {
        if let Some(process) = Process::open(pid, PROCESS_TERMINATE) {
            unsafe { TerminateProcess(process.0, 1) };
        }
    }
}

#[cfg(windows)]
pub use windows::{alive, kill, program_name, stop};
