//! Local mode: the desktop app runs the server on this computer as a process of its own, so the bots go on when
//! the window closes or the app fails. A server already running on the data folder is joined, never doubled.
//!
//! A running server names itself in `<data>/server.json` (its pid and port). That file is only a hint: the
//! server counts as running when its port answers with the folder's access key.

use crate::{Api, Endpoint};
use anyhow::{Context, bail};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// What the server is told so it marks itself as the desktop's (`server::STARTED_BY_DESKTOP`).
const STARTED_BY_DESKTOP: &str = "OPENRUSTBOT_STARTED_BY_DESKTOP";

/// How long a starting server has to answer.
pub const START_WAIT: Duration = Duration::from_secs(30);

/// The server the app talks to in local mode.
#[derive(Debug)]
pub struct Local {
    pub endpoint: Endpoint,
    /// The server's pid when the desktop app started it, now or before it was last closed; quitting the app
    /// stops it. A server started by hand goes on.
    pub stop_on_quit: Option<u32>,
}

/// What `server.json` says, if it names a process that runs.
fn mark(data_dir: &Path) -> Option<protocol::LocalServer> {
    let mark: protocol::LocalServer = serde_json::from_slice(&std::fs::read(data_dir.join(protocol::LOCAL_SERVER_FILE)).ok()?).ok()?;
    alive(mark.pid).then_some(mark)
}

/// Whether `pid` runs (a zombie, ended but not yet read by its parent, does not).
pub fn alive(pid: u32) -> bool {
    let Ok(out) = Command::new("ps").args(["-o", "stat=", "-p", &pid.to_string()]).output() else { return false };
    let stat = String::from_utf8_lossy(&out.stdout);
    !stat.trim().is_empty() && !stat.trim_start().starts_with('Z')
}

/// The server running on `data_dir`, if one answers there with the folder's key.
pub async fn running(data_dir: &Path) -> Option<Endpoint> {
    joined(data_dir).await.map(|l| l.endpoint)
}

/// The server running on `data_dir`, and whether quitting the app stops it.
pub async fn joined(data_dir: &Path) -> Option<Local> {
    let mark = mark(data_dir)?;
    let key = std::fs::read_to_string(data_dir.join("access-key")).ok()?.trim().to_owned();
    let endpoint = Endpoint { base: format!("http://127.0.0.1:{}", mark.port), key };
    let api = Api::new(endpoint.clone());
    // Another program may have the port by now; it does not know the key.
    match tokio::time::timeout(Duration::from_secs(3), api.state()).await {
        Ok(Ok(_)) => Some(Local { endpoint, stop_on_quit: mark.desktop.then_some(mark.pid) }),
        _ => None,
    }
}

/// Whether the last server on `data_dir` crashed: its `server.json` is still there but names a process that is
/// gone. A server stopped on request takes the file away, so it is not taken for a crash.
pub fn crashed(data_dir: &Path) -> bool {
    std::fs::read(data_dir.join(protocol::LOCAL_SERVER_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice::<protocol::LocalServer>(&b).ok())
        .is_some_and(|mark| !alive(mark.pid))
}

/// How the server on a data folder is doing, for an app that watches it.
#[derive(Debug, PartialEq, Eq)]
pub enum Health {
    /// It answered, an error included: it serves.
    Answers,
    /// Its process runs but did not answer in time, or does not take connections: it hangs, or is too busy.
    Silent(u32),
    /// No server process runs there.
    Gone,
}

/// Asks the server on `data_dir` for its state and waits `within` for an answer.
pub async fn health(data_dir: &Path, within: Duration) -> Health {
    let Some(mark) = mark(data_dir) else { return Health::Gone };
    // A pid named in an old file may belong to another program by now; that one is never taken for the server.
    if !is_server(mark.pid) {
        return Health::Gone;
    }
    // Without the key it cannot be asked; that is no sign of a hang, so it is not ended for it.
    let Ok(key) = std::fs::read_to_string(data_dir.join("access-key")) else { return Health::Answers };
    let api = Api::new(Endpoint { base: format!("http://127.0.0.1:{}", mark.port), key: key.trim().to_owned() });
    match tokio::time::timeout(within, api.state()).await {
        Ok(Ok(_)) => Health::Answers,
        // An answer with an error status still comes from a server that serves.
        Ok(Err(e)) if e.downcast_ref::<reqwest::Error>().is_none() => Health::Answers,
        _ => Health::Silent(mark.pid),
    }
}

/// Whether `pid` runs the server program.
fn is_server(pid: u32) -> bool {
    program_name(pid).is_some_and(|n| n == "openrustbot-server")
}

/// The file name of the program `pid` runs. Linux cuts the command name `ps` shows to 15 characters, too short for
/// the server's, so there it is read from the program file the process runs.
#[cfg(target_os = "linux")]
fn program_name(pid: u32) -> Option<String> {
    let exe = std::fs::read_link(format!("/proc/{pid}/exe")).ok()?;
    let name = exe.file_name()?.to_str()?;
    // A program file replaced while it runs, as by an update, is shown with this suffix; the process still runs it.
    Some(name.strip_suffix(" (deleted)").unwrap_or(name).to_owned())
}

#[cfg(not(target_os = "linux"))]
fn program_name(pid: u32) -> Option<String> {
    let out = Command::new("ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().ok()?;
    let name = String::from_utf8_lossy(&out.stdout);
    Some(Path::new(name.trim()).file_name()?.to_string_lossy().into_owned())
}

/// Ends the server `pid` that stopped answering and starts `server_bin` in its place. It is asked to stop first,
/// so a server that only answers slowly still saves its running turns; one that does not stop is killed.
pub async fn replace(data_dir: &Path, pid: u32, server_bin: &Path, extra: &[&str]) -> anyhow::Result<Local> {
    if is_server(pid) {
        stop(pid);
        if !ended_within(pid, Duration::from_secs(10)).await {
            let _ = Command::new("kill").arg("-KILL").arg(pid.to_string()).status();
            if !ended_within(pid, Duration::from_secs(5)).await {
                bail!("the server ({pid}) does not stop");
            }
        }
    }
    join_or_start(data_dir, server_bin, extra).await
}

async fn ended_within(pid: u32, wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    while alive(pid) {
        if Instant::now() > deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    true
}

/// Where the server on `data_dir` is, for an app whose connection dropped.
#[derive(Debug)]
pub enum Found {
    Running(Local),
    /// The last one crashed and this one was started in its place.
    Restarted(Local),
    /// None runs, and the last one was stopped on request (or never ran): starting one now would undo the stop.
    Stopped,
}

/// The server running on `data_dir`; when the last one crashed, `server_bin` is started in its place (with
/// `extra` arguments), as the app does when it opens.
pub async fn find_or_restart(data_dir: &Path, server_bin: &Path, extra: &[&str]) -> anyhow::Result<Found> {
    if let Some(local) = joined(data_dir).await {
        return Ok(Found::Running(local));
    }
    if !crashed(data_dir) {
        return Ok(Found::Stopped);
    }
    join_or_start(data_dir, server_bin, extra).await.map(Found::Restarted)
}

/// Joins the server running on `data_dir`, or starts `server_bin` on it (with `extra` arguments) and waits until
/// it answers. The server runs in a process group of its own, writing to `<data>/server.log`, so it outlives
/// this app.
pub async fn join_or_start(data_dir: &Path, server_bin: &Path, extra: &[&str]) -> anyhow::Result<Local> {
    if let Some(local) = joined(data_dir).await {
        return Ok(local);
    }
    std::fs::create_dir_all(data_dir).with_context(|| format!("cannot make {}", data_dir.display()))?;
    let log_path = data_dir.join("server.log");
    let log = std::fs::OpenOptions::new().create(true).append(true).open(&log_path)?;
    let mut command = Command::new(server_bin);
    command
        .arg("--data-dir")
        .arg(data_dir)
        .args(["--listen", "127.0.0.1:0"])
        .args(extra)
        .env(STARTED_BY_DESKTOP, "1")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn().with_context(|| format!("cannot start {}", server_bin.display()))?;
    let pid = child.id();
    let deadline = Instant::now() + START_WAIT;
    loop {
        if let Some(status) = child.try_wait()? {
            // Another app may have started one on the folder at the same moment; that one is joined.
            if let Some(local) = joined(data_dir).await {
                return Ok(local);
            }
            bail!("the server stopped as it started ({status}); see {}", log_path.display());
        }
        let mine = std::fs::read(data_dir.join(protocol::LOCAL_SERVER_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice::<protocol::LocalServer>(&b).ok())
            .is_some_and(|m| m.pid == pid);
        if mine && let Some(local) = joined(data_dir).await {
            // It runs on after this app; while the app runs, its end is collected so it does not stay a zombie.
            reap(child);
            return Ok(local);
        }
        if Instant::now() > deadline {
            stop(pid);
            reap(child);
            bail!("the server did not answer within {} s; see {}", START_WAIT.as_secs(), log_path.display());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// Waits for the end of a server this app started, on a thread of its own, so its exit is read and it does not
/// stay in the process table as a zombie until the app quits. Waiting does not end it.
fn reap(mut child: std::process::Child) {
    std::thread::spawn(move || {
        let _ = child.wait();
    });
}

/// Asks a server this app started to stop, as Ctrl-C would: it closes its agents and saves running turns.
pub fn stop(pid: u32) {
    let _ = Command::new("kill").arg("-TERM").arg(pid.to_string()).status();
}

/// Where the desktop keeps its local server's data when not told: the platform's place for app data.
pub fn default_data_dir() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/openrustbot")
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".local/share")).join("openrustbot")
    }
}

/// The server executable: `OPENRUSTBOT_SERVER_BIN`, else `openrustbot-server` next to this program.
pub fn server_bin() -> PathBuf {
    if let Some(bin) = std::env::var_os("OPENRUSTBOT_SERVER_BIN") {
        return bin.into();
    }
    let me = std::env::current_exe().unwrap_or_default();
    me.with_file_name("openrustbot-server")
}
