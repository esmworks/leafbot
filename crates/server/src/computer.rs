//! A computer of a bot's own: a Docker container the server keeps for it and its agent runs commands in through the
//! `computer_*` tools. Docker is driven through its command line, so a remote Docker context works as well as a local
//! daemon. The container is made when the bot first needs it, keeps the bot's files in a named volume, is stopped when
//! nobody used it for a while and when the server stops, and is removed when the owner takes the computer away.
//! Nothing of the server's disk and not the Docker socket is ever given to it.

use crate::App;
use crate::mcp::{Caller, Tool};
use anyhow::{Context, bail};
use i18n::{Key, Locale, Text};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Mutex;

/// The environment variable naming the docker program to run.
pub const ENV: &str = "OPENRUSTBOT_DOCKER";
/// The image a computer is made from unless its bot's owner chose another.
pub const DEFAULT_IMAGE: &str = "debian:stable-slim";
/// A computer nobody used for this long is stopped.
pub const IDLE: Duration = Duration::from_secs(30 * 60);
/// What a command is given by default, and the most it may ask for.
const RUN_DEFAULT: u64 = 120;
const RUN_MAX: u64 = 900;
/// Docker's own housekeeping calls, and making a computer (which may pull an image).
const QUICK: Duration = Duration::from_secs(60);
const CREATE: Duration = Duration::from_secs(600);
/// How much of a command's output, a file read or a file written is kept or taken.
const OUT_MAX: usize = 12_000;
const READ_MAX: usize = 200_000;
const WRITE_MAX: usize = 2 << 20;

// ---- Finding docker -------------------------------------------------------------------------------------------

/// Why docker cannot be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unavailable {
    NotFound,
    /// `OPENRUSTBOT_DOCKER` names a path that is not a file.
    Missing(PathBuf),
    /// Docker is there, but its daemon does not answer.
    Down(String),
}

impl Unavailable {
    pub fn text(&self) -> Text {
        match self {
            Unavailable::NotFound => Key::ComputerNotFound.into(),
            Unavailable::Missing(p) => {
                Text::with(Key::ComputerMissing, [("path", p.display().to_string())])
            }
            Unavailable::Down(why) => Text::with(Key::ComputerDown, [("why", why.clone())]),
        }
    }
}

/// The program to run: the one `OPENRUSTBOT_DOCKER` names, else `docker` on `PATH`.
fn find_docker(
    given: Option<std::ffi::OsString>,
    path: Option<std::ffi::OsString>,
) -> Result<PathBuf, Unavailable> {
    if let Some(given) = given.filter(|g| !g.is_empty()) {
        let p = PathBuf::from(given);
        return if p.is_file() {
            Ok(p)
        } else {
            Err(Unavailable::Missing(p))
        };
    }
    let dirs: Vec<PathBuf> = path
        .as_deref()
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    dirs.iter()
        .map(|d| d.join("docker"))
        .find(|c| runs(c))
        .ok_or(Unavailable::NotFound)
}

fn runs(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// An image name docker takes as a name and not as one of its own options.
pub fn valid_image(image: &str) -> bool {
    let ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | ':' | '@' | '-');
    (1..=200).contains(&image.len()) && image.chars().all(ok) && !image.starts_with(['-', '/'])
}

fn valid_bot_id(bot: &str) -> bool {
    !bot.is_empty()
        && bot
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn container_name(bot: &str) -> anyhow::Result<String> {
    if !valid_bot_id(bot) {
        bail!("This bot has no usable id.");
    }
    Ok(format!("openrustbot-{bot}"))
}

fn volume_name(bot: &str) -> String {
    format!("openrustbot-{bot}-home")
}

// ---- Running docker ----------------------------------------------------------------------------------------------

/// How much of a stream to keep: its end, or its beginning.
#[derive(Clone, Copy)]
enum Keep {
    Tail(usize),
    Head(usize),
}

#[derive(Default)]
struct Collected {
    bytes: Vec<u8>,
    /// How many bytes were read and not kept.
    dropped: usize,
}

impl Collected {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}

/// Reads to the end into `into`, keeping only what `keep` says, so a command that prints for ever costs no memory and
/// what was read is there even when the reading is given up.
async fn collect_into(
    mut from: impl AsyncRead + Unpin,
    keep: Keep,
    into: Arc<StdMutex<Collected>>,
) {
    let mut buf = vec![0u8; 16 * 1024];
    while let Ok(n) = from.read(&mut buf).await {
        if n == 0 {
            break;
        }
        let mut got = into.lock().unwrap();
        match keep {
            Keep::Head(max) => {
                let room = max.saturating_sub(got.bytes.len()).min(n);
                got.bytes.extend_from_slice(&buf[..room]);
                got.dropped += n - room;
            }
            Keep::Tail(max) => {
                got.bytes.extend_from_slice(&buf[..n]);
                if got.bytes.len() > max * 2 {
                    let cut = got.bytes.len() - max;
                    got.bytes.drain(..cut);
                    got.dropped += cut;
                }
            }
        }
    }
    if let Keep::Tail(max) = keep {
        let mut got = into.lock().unwrap();
        if got.bytes.len() > max {
            let cut = got.bytes.len() - max;
            got.bytes.drain(..cut);
            got.dropped += cut;
        }
    }
}

fn taken(from: &Arc<StdMutex<Collected>>) -> Collected {
    std::mem::take(&mut *from.lock().unwrap())
}

struct Out {
    /// None when the program was killed.
    code: Option<i32>,
    stdout: Collected,
    stderr: Collected,
    timed_out: bool,
}

impl Out {
    fn ok(&self) -> bool {
        self.code == Some(0) && !self.timed_out
    }
}

struct Run {
    bin: PathBuf,
    args: Vec<String>,
    stdin: Option<Vec<u8>>,
    limit: Duration,
    out: Keep,
    err: Keep,
}

impl Run {
    fn new(bin: &Path, args: &[&str], limit: Duration) -> Self {
        Run {
            bin: bin.to_owned(),
            args: args.iter().map(|a| (*a).to_owned()).collect(),
            stdin: None,
            limit,
            out: Keep::Tail(OUT_MAX),
            err: Keep::Tail(OUT_MAX),
        }
    }

    async fn go(self) -> anyhow::Result<Out> {
        let mut command = Command::new(&self.bin);
        command
            .args(&self.args)
            .kill_on_drop(true)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        command.stdin(if self.stdin.is_some() {
            std::process::Stdio::piped()
        } else {
            std::process::Stdio::null()
        });
        let mut child = command
            .spawn()
            .with_context(|| format!("Cannot start {}", self.bin.display()))?;
        if let (Some(data), Some(mut stdin)) = (self.stdin, child.stdin.take()) {
            // A command that ends before it reads everything closes the pipe; that is its answer, not an error.
            tokio::spawn(async move {
                let _ = stdin.write_all(&data).await;
                let _ = stdin.shutdown().await;
            });
        }
        let (stdout, stderr) = (
            Arc::new(StdMutex::new(Collected::default())),
            Arc::new(StdMutex::new(Collected::default())),
        );
        let out = tokio::spawn(collect_into(
            child.stdout.take().context("no output")?,
            self.out,
            stdout.clone(),
        ));
        let err = tokio::spawn(collect_into(
            child.stderr.take().context("no output")?,
            self.err,
            stderr.clone(),
        ));
        let waited = tokio::time::timeout(self.limit, child.wait()).await;
        let timed_out = waited.is_err();
        let code = match waited {
            Ok(status) => status?.code(),
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                None
            }
        };
        // What was read before the end is kept; a stream something else still holds open is not waited for.
        let end = tokio::time::Instant::now() + Duration::from_secs(1);
        let _ = tokio::time::timeout_at(end, async {
            let _ = tokio::join!(out, err);
        })
        .await;
        Ok(Out {
            code,
            stdout: taken(&stdout),
            stderr: taken(&stderr),
            timed_out,
        })
    }
}

/// The last lines docker said, in a few words.
fn brief(text: &str) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let joined = lines[lines.len().saturating_sub(3)..].join(" | ");
    let cut: String = joined.chars().take(400).collect();
    if cut.is_empty() {
        "no message".into()
    } else {
        cut
    }
}

// ---- Computers of the bots ----------------------------------------------------------------------------------------

#[derive(Default)]
struct Slot {
    /// The container is known to be running.
    up: bool,
    last_used: Option<Instant>,
}

/// The computers of the bots, as far as this server knows them.
#[derive(Default)]
pub struct Computers {
    docker: StdMutex<Option<PathBuf>>,
    slots: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
}

impl Computers {
    /// Uses this docker program instead of looking one up (the setting that stands for `OPENRUSTBOT_DOCKER`).
    pub fn use_docker(&self, program: PathBuf) {
        *self.docker.lock().unwrap() = Some(program);
    }

    fn binary(&self) -> Result<PathBuf, Unavailable> {
        let given = self
            .docker
            .lock()
            .unwrap()
            .clone()
            .map(Into::into)
            .or_else(|| std::env::var_os(ENV));
        find_docker(given, std::env::var_os("PATH"))
    }

    fn bin(&self) -> anyhow::Result<PathBuf> {
        self.binary()
            .map_err(|why| anyhow::anyhow!("{}", why.text().render(Locale::En)))
    }

    async fn slot(&self, bot: &str) -> Arc<Mutex<Slot>> {
        self.slots
            .lock()
            .await
            .entry(bot.to_owned())
            .or_default()
            .clone()
    }

    /// Whether docker is there and answers, for the bot page.
    pub async fn status(&self, locale: Locale) -> protocol::ComputerStatus {
        let default_image = DEFAULT_IMAGE.to_owned();
        let bin = match self.binary() {
            Ok(b) => b,
            Err(why) => {
                return protocol::ComputerStatus {
                    available: false,
                    binary: None,
                    reason: Some(why.text().render(locale)),
                    default_image,
                };
            }
        };
        let shown = Some(bin.display().to_string());
        let answered = Run::new(
            &bin,
            &["version", "--format", "{{.Server.Version}}"],
            Duration::from_secs(10),
        )
        .go()
        .await;
        let down = match answered {
            Ok(out) if out.ok() => {
                return protocol::ComputerStatus {
                    available: true,
                    binary: shown,
                    reason: None,
                    default_image,
                };
            }
            Ok(out) if out.timed_out => "no answer in 10 seconds".to_owned(),
            Ok(out) => brief(&out.stderr.text()),
            Err(e) => e.to_string(),
        };
        protocol::ComputerStatus {
            available: false,
            binary: shown,
            reason: Some(Unavailable::Down(down).text().render(locale)),
            default_image,
        }
    }

    /// Makes sure the bot's container exists and runs, and gives its name.
    async fn ensure(&self, app: &App, bot: &str) -> anyhow::Result<String> {
        let name = container_name(bot)?;
        let slot = self.slot(bot).await;
        let mut slot = slot.lock().await;
        slot.last_used = Some(Instant::now());
        if slot.up {
            return Ok(name);
        }
        let bin = self.bin()?;
        let image = match app.hub.bot(bot).await? {
            Some((_, b)) => b.computer_image.unwrap_or_else(|| DEFAULT_IMAGE.into()),
            None => bail!("This bot is gone."),
        };
        if !valid_image(&image) {
            bail!("{image:?} is not an image name.");
        }
        let seen = Run::new(
            &bin,
            &[
                "inspect",
                "--type",
                "container",
                "--format",
                "{{.State.Running}} {{.Config.Image}}",
                &name,
            ],
            QUICK,
        )
        .go()
        .await?;
        let stderr = seen.stderr.text();
        if seen.ok() {
            let text = seen.stdout.text();
            let (running, current) = text.trim().split_once(' ').unwrap_or((text.trim(), ""));
            if current != image {
                // The owner chose another image; the files are in the volume and stay.
                self.docker_ok(
                    &bin,
                    &["rm", "-f", &name],
                    QUICK,
                    "The old computer could not be removed",
                )
                .await?;
                self.create(&bin, bot, &name, &image).await?;
            } else if running != "true" {
                self.docker_ok(
                    &bin,
                    &["start", &name],
                    QUICK,
                    "The computer could not be started again",
                )
                .await?;
            }
        } else if !seen.timed_out && stderr.contains("No such") {
            self.create(&bin, bot, &name, &image).await?;
        } else if seen.timed_out {
            bail!(
                "{}",
                Unavailable::Down("no answer in 60 seconds".into())
                    .text()
                    .render(Locale::En)
            );
        } else {
            bail!(
                "{}",
                Unavailable::Down(brief(&stderr)).text().render(Locale::En)
            );
        }
        slot.up = true;
        Ok(name)
    }

    async fn docker_ok(
        &self,
        bin: &Path,
        args: &[&str],
        limit: Duration,
        said: &str,
    ) -> anyhow::Result<Out> {
        let out = Run::new(bin, args, limit).go().await?;
        if out.timed_out {
            bail!(
                "{said}: docker did not answer in {} seconds.",
                limit.as_secs()
            );
        }
        if !out.ok() {
            bail!("{said}: {}", brief(&out.stderr.text()));
        }
        Ok(out)
    }

    /// A new container with the limits and nothing of the host in it: no mounts but the bot's own volume, no
    /// privileges, and not the Docker socket.
    async fn create(&self, bin: &Path, bot: &str, name: &str, image: &str) -> anyhow::Result<()> {
        let label = format!("openrustbot.bot={bot}");
        let volume = format!("{}:/root", volume_name(bot));
        let args = [
            "run",
            "-d",
            "--name",
            name,
            "--label",
            &label,
            "--init",
            "--memory",
            "1g",
            "--cpus",
            "1",
            "--pids-limit",
            "256",
            "--network",
            "bridge",
            "-v",
            &volume,
            image,
            "sleep",
            "infinity",
        ];
        let out = Run::new(bin, &args, CREATE).go().await?;
        if out.timed_out {
            // A half-made container (or a pull still running) is no use to anybody.
            let _ = Run::new(bin, &["rm", "-f", name], QUICK).go().await;
            bail!(
                "The computer was not ready in {} seconds; is {image} being downloaded very slowly?",
                CREATE.as_secs()
            );
        }
        if !out.ok() {
            bail!(
                "The computer could not be made from {image}: {}",
                brief(&out.stderr.text())
            );
        }
        Ok(())
    }

    /// Stops the bot's container, keeping it and its files.
    pub async fn stop(&self, bot: &str) {
        let slot = self.slots.lock().await.get(bot).cloned();
        if let Some(slot) = slot {
            self.stop_slot(bot, &mut *slot.lock().await).await;
        }
    }

    async fn stop_slot(&self, bot: &str, slot: &mut Slot) {
        if !std::mem::take(&mut slot.up) {
            return;
        }
        if let (Ok(bin), Ok(name)) = (self.bin(), container_name(bot)) {
            let _ = Run::new(&bin, &["stop", "--time", "3", &name], QUICK)
                .go()
                .await;
        }
    }

    /// Stops the computers nobody has used for `idle`.
    pub async fn stop_idle(&self, idle: Duration) {
        let slots: Vec<_> = self
            .slots
            .lock()
            .await
            .iter()
            .map(|(b, s)| (b.clone(), s.clone()))
            .collect();
        for (bot, slot) in slots {
            // One in use now is not idle.
            let Ok(mut slot) = slot.try_lock() else {
                continue;
            };
            if slot.up && slot.last_used.is_some_and(|t| t.elapsed() >= idle) {
                self.stop_slot(&bot, &mut slot).await;
            }
        }
    }

    /// Stops every computer, when the server stops.
    pub async fn stop_all(&self) {
        let slots: Vec<_> = self
            .slots
            .lock()
            .await
            .iter()
            .map(|(b, s)| (b.clone(), s.clone()))
            .collect();
        for (bot, slot) in slots {
            self.stop_slot(&bot, &mut *slot.lock().await).await;
        }
    }

    /// Removes the bot's container, and its files too when `files` is set. Nothing to remove is no failure.
    pub async fn remove(&self, bot: &str, files: bool) -> anyhow::Result<()> {
        let name = container_name(bot)?;
        let slot = self.slot(bot).await;
        let mut slot = slot.lock().await;
        slot.up = false;
        let bin = self.bin()?;
        let out = Run::new(&bin, &["rm", "--force", &name], QUICK)
            .go()
            .await?;
        if !out.ok() && !out.stderr.text().contains("No such") {
            bail!(
                "The computer could not be removed: {}",
                brief(&out.stderr.text())
            );
        }
        if files {
            let volume = volume_name(bot);
            let out = Run::new(&bin, &["volume", "rm", "--force", &volume], QUICK)
                .go()
                .await?;
            if !out.ok() && !out.stderr.text().contains("No such") {
                bail!(
                    "The computer's files could not be removed: {}",
                    brief(&out.stderr.text())
                );
            }
        }
        Ok(())
    }

    /// The container is gone or stopped behind our back: docker says so and the command never ran.
    async fn forget_if_gone(&self, bot: &str, out: &Out) -> bool {
        let said = out.stderr.text();
        let gone = !out.ok()
            && said.contains("Error response from daemon")
            && (said.contains("No such container")
                || said.contains("is not running")
                || said.contains("is paused"));
        if gone {
            self.slot(bot).await.lock().await.up = false;
        }
        gone
    }

    /// Runs docker in the bot's container, making or restarting the container first and once more if it was gone.
    async fn in_container(
        &self,
        app: &App,
        bot: &str,
        mut build: impl FnMut(&Path, &str) -> Run,
    ) -> anyhow::Result<Out> {
        for attempt in 0..2 {
            let name = self.ensure(app, bot).await?;
            let bin = self.bin()?;
            let out = build(&bin, &name).go().await?;
            if attempt == 0 && self.forget_if_gone(bot, &out).await {
                continue;
            }
            if let Some(slot) = self.slots.lock().await.get(bot).cloned() {
                slot.lock().await.last_used = Some(Instant::now());
            }
            return Ok(out);
        }
        unreachable!("the second attempt returns")
    }

    async fn run_command(
        &self,
        app: &App,
        bot: &str,
        command: &str,
        seconds: u64,
    ) -> anyhow::Result<String> {
        let marker = format!("ORB_RUN={}", crate::new_id());
        let limit = Duration::from_secs(seconds);
        let out = self
            .in_container(app, bot, |bin, name| {
                Run::new(
                    bin,
                    &[
                        "exec", "-w", "/root", "-e", &marker, name, "sh", "-lc", command,
                    ],
                    limit,
                )
            })
            .await?;
        if out.timed_out {
            // Killing docker's client leaves the command running in the container: find it by the mark it carries.
            let name = container_name(bot)?;
            let id = marker.trim_start_matches("ORB_RUN=");
            let script = r#"for p in /proc/[0-9]*; do if tr '\0' '\n' < "$p/environ" 2>/dev/null | grep -qx "ORB_RUN=$1"; then kill -KILL "${p#/proc/}" 2>/dev/null; fi; done"#;
            let bin = self.bin()?;
            let _ = Run::new(&bin, &["exec", &name, "sh", "-c", script, "sh", id], QUICK)
                .go()
                .await;
        }
        Ok(describe(&out, seconds))
    }
}

/// What a command did, as the agent reads it.
fn describe(out: &Out, seconds: u64) -> String {
    let mut text = if out.timed_out {
        format!("The command did not finish in {seconds} seconds and was killed.")
    } else {
        format!(
            "exit code: {}",
            out.code
                .map(|c| c.to_string())
                .unwrap_or_else(|| "none (stopped by a signal)".into())
        )
    };
    for (label, stream) in [("stdout", &out.stdout), ("stderr", &out.stderr)] {
        let shown = stream.text();
        text.push_str(&format!(
            "\n{label}:\n{}",
            if shown.trim().is_empty() {
                "(empty)"
            } else {
                shown.trim_end()
            }
        ));
        if stream.dropped > 0 {
            text.push_str(&format!(
                "\n[{label}: the first {} bytes are not shown, only the last {}]",
                stream.dropped,
                stream.bytes.len()
            ));
        }
    }
    text
}

/// Where the agent means a path: one without a folder is in the bot's home, which is the volume.
fn absolute(path: &str) -> anyhow::Result<String> {
    let path = path.trim();
    if path.is_empty() {
        bail!("path is needed");
    }
    if path.contains('\0') {
        bail!("A path cannot hold a NUL character.");
    }
    Ok(if path.starts_with('/') {
        path.to_owned()
    } else if let Some(rest) = path.strip_prefix("~/") {
        format!("/root/{rest}")
    } else if path == "~" {
        "/root".to_owned()
    } else {
        format!("/root/{path}")
    })
}

/// Closes computers that sat unused, once in a while, until the server stops.
pub fn spawn_reaper(app: Arc<App>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut stopping = app.stopping.subscribe();
        loop {
            let stop = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(60)) => false,
                _ = stopping.wait_for(|s| *s) => true,
            };
            if stop {
                return;
            }
            app.computers.stop_idle(IDLE).await;
        }
    })
}

// ---- The tools ----------------------------------------------------------------------------------------------------

pub fn tools() -> Vec<Tool> {
    let path = |what: &str| json!({ "type": "string", "description": format!("{what} A path without a folder is in your home folder, /root, whose files stay between uses.") });
    vec![
        Tool {
            name: "computer_run",
            description: "Run a shell command on your computer, a Linux container of your own with a network connection. Returns the \
                          exit code, the output and the error output (only the last part when long). Your home folder /root keeps \
                          its files between uses; everything else may be lost. A command still running after timeout_s seconds is killed.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Run by sh -lc." },
                    "timeout_s": { "type": "integer", "minimum": 1, "maximum": RUN_MAX, "description": format!("Seconds to wait ({RUN_DEFAULT}).") }
                },
                "required": ["command"]
            }),
        },
        Tool {
            name: "computer_write_file",
            description: "Write a text file on your computer, replacing it and making its folders.",
            input_schema: json!({
                "type": "object",
                "properties": { "path": path("Where to write it."), "content": { "type": "string" } },
                "required": ["path", "content"]
            }),
        },
        Tool {
            name: "computer_read_file",
            description: "Read a text file on your computer (the first 200000 bytes).",
            input_schema: json!({ "type": "object", "properties": { "path": path("The file to read.") }, "required": ["path"] }),
        },
        Tool {
            name: "computer_send_file",
            description: "Send a file from your computer to the person in this chat (up to 25 MB), shown as a file in the chat.",
            input_schema: json!({ "type": "object", "properties": { "path": path("The file to send.") }, "required": ["path"] }),
        },
    ]
}

pub fn is_tool(name: &str) -> bool {
    name.starts_with("computer_") && tools().iter().any(|t| t.name == name)
}

/// Whether the bot has a computer.
pub async fn enabled(app: &App, bot: &str) -> bool {
    app.hub
        .bot(bot)
        .await
        .ok()
        .flatten()
        .is_some_and(|(_, b)| b.computer == Some(true))
}

pub async fn call(app: &App, caller: &Caller, name: &str, args: &Value) -> anyhow::Result<String> {
    if !enabled(app, &caller.bot).await {
        bail!("This bot has no computer; its owner can turn one on in the bot's page.");
    }
    let bot = caller.bot.as_str();
    let computers = &app.computers;
    match name {
        "computer_run" => {
            let command = args["command"].as_str().context("command is needed")?;
            if command.contains('\0') {
                bail!("A command cannot hold a NUL character.");
            }
            let seconds = args["timeout_s"]
                .as_u64()
                .unwrap_or(RUN_DEFAULT)
                .clamp(1, RUN_MAX);
            computers.run_command(app, bot, command, seconds).await
        }
        "computer_write_file" => {
            let path = absolute(args["path"].as_str().context("path is needed")?)?;
            let content = args["content"]
                .as_str()
                .context("content is needed")?
                .to_owned();
            if content.len() > WRITE_MAX {
                bail!(
                    "The file is {} bytes; at most {WRITE_MAX} can be written at once. Write it in parts with computer_run.",
                    content.len()
                );
            }
            let size = content.len();
            let out = computers
                .in_container(app, bot, |bin, container| {
                    let mut run = Run::new(
                        bin,
                        &[
                            "exec",
                            "-i",
                            "-w",
                            "/root",
                            container,
                            "sh",
                            "-c",
                            r#"mkdir -p "$(dirname "$1")" && cat > "$1""#,
                            "sh",
                            &path,
                        ],
                        QUICK,
                    );
                    run.stdin = Some(content.clone().into_bytes());
                    run
                })
                .await?;
            if !out.ok() {
                bail!(
                    "The file could not be written: {}",
                    brief(&out.stderr.text())
                );
            }
            Ok(format!("Wrote {size} bytes to {path}."))
        }
        "computer_read_file" => {
            let path = absolute(args["path"].as_str().context("path is needed")?)?;
            let out = computers
                .in_container(app, bot, |bin, container| {
                    let mut run = Run::new(
                        bin,
                        &["exec", "-w", "/root", container, "cat", "--", &path],
                        QUICK,
                    );
                    run.out = Keep::Head(READ_MAX);
                    run
                })
                .await?;
            if !out.ok() {
                bail!("The file could not be read: {}", brief(&out.stderr.text()));
            }
            let mut text = out.stdout.text();
            if out.stdout.dropped > 0 {
                text.push_str(&format!(
                    "\n[cut: only the first {READ_MAX} bytes are shown]"
                ));
            }
            Ok(text)
        }
        "computer_send_file" => {
            let path = absolute(args["path"].as_str().context("path is needed")?)?;
            send_file(app, caller, &path).await
        }
        other => bail!("unknown tool {other}"),
    }
}

async fn send_file(app: &App, caller: &Caller, path: &str) -> anyhow::Result<String> {
    let computers = &app.computers;
    let measured = computers
        .in_container(app, &caller.bot, |bin, container| {
            Run::new(
                bin,
                &[
                    "exec",
                    "-w",
                    "/root",
                    container,
                    "sh",
                    "-c",
                    r#"if [ -f "$1" ]; then wc -c < "$1"; else exit 3; fi"#,
                    "sh",
                    path,
                ],
                QUICK,
            )
        })
        .await?;
    if measured.code == Some(3) {
        bail!("{path} is not a file on your computer.");
    }
    if !measured.ok() {
        bail!(
            "The file could not be looked at: {}",
            brief(&measured.stderr.text())
        );
    }
    let size: u64 = measured
        .stdout
        .text()
        .trim()
        .parse()
        .context("the file's size is not known")?;
    if size > crate::files::MAX_BYTES {
        bail!(
            "The file is {size} bytes; at most {} can be sent.",
            crate::files::MAX_BYTES
        );
    }
    let name = Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .context("The path names no file.")?;
    // Streamed out by the container's own `cat`, so a link in the container resolves inside it. `docker cp` would
    // bring a link out as a link, and reading that here would follow it onto the server's own disk.
    let read = computers
        .in_container(app, &caller.bot, |bin, container| {
            let mut run = Run::new(bin, &["exec", "-w", "/root", container, "cat", "--", path], CREATE);
            run.out = Keep::Head(crate::files::MAX_BYTES as usize + 1);
            run
        })
        .await?;
    if !read.ok() {
        bail!("The file could not be copied out: {}", brief(&read.stderr.text()));
    }
    if read.stdout.dropped > 0 || read.stdout.bytes.len() as u64 > crate::files::MAX_BYTES {
        bail!("The file is too large to send.");
    }
    let bytes = read.stdout.bytes;
    let info = match crate::files::save(
        app,
        &caller.person,
        &name,
        None,
        axum::body::Body::from(bytes),
    )
    .await
    {
        Ok(i) => i,
        Err(crate::files::Refused::TooLarge) => bail!("The file is too large to send."),
        Err(crate::files::Refused::BadName) => bail!("The file's name cannot be used."),
        Err(crate::files::Refused::Other(e)) => return Err(e),
    };
    let (_, bot) = app
        .hub
        .bot(&caller.bot)
        .await?
        .context("this bot is gone")?;
    app.hub.add_bot_file(&caller.chat, &bot, &info).await?;
    Ok(format!(
        "Sent {} ({} bytes) to the chat.",
        info.name, info.size
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_names_cannot_pass_for_docker_options() {
        for ok in [
            "debian:stable-slim",
            "ghcr.io/org/img:1.2",
            "python@sha256:abc",
            "ubuntu",
        ] {
            assert!(valid_image(ok), "{ok}");
        }
        for bad in [
            "",
            "--privileged",
            "-v",
            "a b",
            "x;y",
            "$(id)",
            "/abs",
            &"a".repeat(201),
        ] {
            assert!(!valid_image(bad), "{bad:?}");
        }
    }

    #[test]
    fn paths_are_in_the_home_folder_unless_absolute_and_never_hold_nul() {
        assert_eq!(absolute("a/b.txt").unwrap(), "/root/a/b.txt");
        assert_eq!(absolute("~/x").unwrap(), "/root/x");
        assert_eq!(absolute("/tmp/x").unwrap(), "/tmp/x");
        assert!(absolute("a\0b").is_err() && absolute("  ").is_err());
    }

    #[test]
    fn docker_is_the_named_program_or_the_one_on_path() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let docker = dir.path().join("docker");
        std::fs::write(&docker, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&docker, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            find_docker(Some(docker.clone().into()), None),
            Ok(docker.clone())
        );
        assert_eq!(find_docker(None, Some(dir.path().into())), Ok(docker));
        assert!(matches!(
            find_docker(Some("/nonexistent/docker".into()), None),
            Err(Unavailable::Missing(_))
        ));
        assert_eq!(
            find_docker(None, Some("/nonexistent".into())),
            Err(Unavailable::NotFound)
        );
    }

    #[tokio::test]
    async fn only_the_end_of_long_output_is_kept() {
        let data: Vec<u8> = (0..100_000u32).map(|i| b'a' + (i % 26) as u8).collect();
        let into = Arc::new(StdMutex::new(Collected::default()));
        collect_into(&data[..], Keep::Tail(1000), into.clone()).await;
        let tail = taken(&into);
        assert_eq!(tail.bytes, data[data.len() - 1000..]);
        assert_eq!(tail.dropped, 99_000);
        let into = Arc::new(StdMutex::new(Collected::default()));
        collect_into(&data[..], Keep::Head(1000), into.clone()).await;
        let head = taken(&into);
        assert_eq!(head.bytes, data[..1000]);
        assert_eq!(head.dropped, 99_000);
    }
}
