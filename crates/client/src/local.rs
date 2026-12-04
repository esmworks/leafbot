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

/// How long a starting server has to answer.
pub const START_WAIT: Duration = Duration::from_secs(30);

/// The server the app talks to in local mode.
#[derive(Debug)]
pub struct Local {
    pub endpoint: Endpoint,
    /// The server's pid when this app started it; only then does quitting the app stop it.
    pub started: Option<u32>,
}

/// The server running on `data_dir`, if one answers there with the folder's key.
pub async fn running(data_dir: &Path) -> Option<Endpoint> {
    let mark: protocol::LocalServer = serde_json::from_slice(&std::fs::read(data_dir.join(protocol::LOCAL_SERVER_FILE)).ok()?).ok()?;
    let key = std::fs::read_to_string(data_dir.join("access-key")).ok()?.trim().to_owned();
    let endpoint = Endpoint { base: format!("http://127.0.0.1:{}", mark.port), key };
    let api = Api::new(endpoint.clone());
    // Another program may have the port by now; it does not know the key.
    match tokio::time::timeout(Duration::from_secs(3), api.state()).await {
        Ok(Ok(_)) => Some(endpoint),
        _ => None,
    }
}

/// Joins the server running on `data_dir`, or starts `server_bin` on it (with `extra` arguments) and waits until
/// it answers. The server runs in a process group of its own, writing to `<data>/server.log`, so it outlives
/// this app.
pub async fn join_or_start(data_dir: &Path, server_bin: &Path, extra: &[&str]) -> anyhow::Result<Local> {
    if let Some(endpoint) = running(data_dir).await {
        return Ok(Local { endpoint, started: None });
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
            bail!("the server stopped as it started ({status}); see {}", log_path.display());
        }
        let mine = std::fs::read(data_dir.join(protocol::LOCAL_SERVER_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice::<protocol::LocalServer>(&b).ok())
            .is_some_and(|m| m.pid == pid);
        if mine && let Some(endpoint) = running(data_dir).await {
            // The child is not waited on from here: it runs on after this app.
            drop(child);
            return Ok(Local { endpoint, started: Some(pid) });
        }
        if Instant::now() > deadline {
            stop(pid);
            bail!("the server did not answer within {} s; see {}", START_WAIT.as_secs(), log_path.display());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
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
