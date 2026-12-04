//! The `pi` CLI in RPC mode (`pi --mode rpc`), one process per chat, for models reached with an API key.
//!
//! Keys never go on the command line, into the environment or into a file: a small extension, written next to
//! the process's other private files, registers a `/orb-setup` command; the driver sends the setup (the
//! provider's key and the server's MCP key) as the process's first prompt, and the extension keeps it in memory.
//! The extension takes the setup once, so a person's message that starts with `/orb-setup` changes nothing.
//!
//! A process starts with `--no-approve`, so extensions in the bot's workspace (`.pi/`) are not loaded and cannot
//! read the keys. The tools of Pi itself run without asking (full access).

use crate::{ChatSetup, End, Event, PASSED_ENV, write_private};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;
use tokio::time::Instant;

/// How the server starts `pi`. Shared by every chat.
#[derive(Debug, Clone)]
pub struct PiConfig {
    pub bin: PathBuf,
    /// When set, every line read from the CLI, and the lines written to it apart from the setup, are
    /// appended here as JSON (`{"dir":"in"|"out","line":…}`), for recording fixtures.
    pub transcript: Option<PathBuf>,
}

impl Default for PiConfig {
    fn default() -> Self {
        PiConfig { bin: "pi".into(), transcript: None }
    }
}

/// The model providers a person can give a key for. `custom` is the person's own OpenAI-compatible endpoint
/// (Ollama, a gateway); the others are providers Pi knows, with their own model lists.
pub const PROVIDERS: &[(&str, &str)] = &[
    ("anthropic", "Anthropic"),
    ("openai", "OpenAI"),
    ("openrouter", "OpenRouter"),
    ("xai", "xAI"),
    ("deepseek", "DeepSeek"),
    // A subscription, not pay-per-use. Pi's own provider sends the per-conversation session header OpenCode Go
    // requires and picks each model's protocol; the OpenAI-compatible `custom` provider does neither.
    ("opencode-go", "OpenCode Go"),
    ("custom", "Own endpoint (OpenAI-compatible)"),
];

/// The id Pi knows the person's own endpoint by.
const CUSTOM_ID: &str = "orb-custom";

/// A bot's model for Pi, `provider/model` (`openrouter/moonshotai/kimi-k2`): the provider and the model id.
pub fn split_model(model: &str) -> Option<(&str, &str)> {
    let (provider, id) = model.split_once('/')?;
    (PROVIDERS.iter().any(|(p, _)| *p == provider) && !id.is_empty()).then_some((provider, id))
}

/// Why `model` is not one a Pi bot can use, in words for the person; `None` when it is.
pub fn model_problem(model: &str) -> Option<String> {
    let providers = PROVIDERS.iter().map(|(p, _)| *p).collect::<Vec<_>>().join(", ");
    match model.split_once('/') {
        _ if split_model(model).is_some() => None,
        Some((provider, id)) if !provider.is_empty() && !id.is_empty() => {
            Some(format!("This server has no provider {provider}; a Pi bot's model starts with one of: {providers}."))
        }
        _ => Some(format!("Choose this bot's model as provider/model, for example openrouter/moonshotai/kimi-k2 (providers: {providers}).")),
    }
}

/// The provider a Pi process uses, with the key the bot's owner gave for it.
#[derive(Clone)]
pub struct Provider {
    pub id: String,
    pub api_key: String,
    /// The endpoint: required for `custom`, otherwise Pi's own address for the provider is used.
    pub base_url: Option<String>,
}

impl std::fmt::Debug for Provider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Provider").field("id", &self.id).field("base_url", &self.base_url).finish_non_exhaustive()
    }
}

/// Pi reads `$NAME` in a key as an environment variable and a leading `!` as a command to run; `$$` and `$!`
/// stand for the characters themselves. A key is taken as written.
pub fn escape_key(key: &str) -> String {
    let escaped = key.replace('$', "$$");
    if escaped.starts_with('!') { format!("${escaped}") } else { escaped }
}

/// The extension the driver loads with `-e`.
const EXTENSION: &str = r#"// openrustbot: the server sends this process its setup over stdin, once, so the keys are never in argv,
// the environment or a file.
export default function (pi) {
  let done = false;
  pi.registerCommand("orb-setup", {
    description: "openrustbot: connect the server's tools and the model provider",
    handler: async (args, ctx) => {
      if (done) return;
      done = true;
      const cfg = JSON.parse(String(args ?? "{}"));
      if (cfg.mcp) {
        pi.registerMcpServer(cfg.mcp.name, {
          url: cfg.mcp.url,
          headers: { Authorization: `Bearer ${cfg.mcp.key}` },
          exposure: "direct",
          // Seconds; a bot asking another bot waits for the answer.
          timeout: cfg.mcp.timeout,
        });
      }
      const p = cfg.provider;
      if (p.custom) {
        pi.registerProvider(p.id, {
          name: "Own endpoint",
          baseUrl: p.baseUrl,
          apiKey: p.apiKey,
          api: "openai-completions",
          models: [{ id: p.model, name: p.model, input: ["text"], reasoning: false, contextWindow: 128000,
                     maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        });
      } else if (p.baseUrl) {
        pi.registerProvider(p.id, { apiKey: p.apiKey, baseUrl: p.baseUrl });
      } else {
        pi.registerProvider(p.id, { apiKey: p.apiKey });
      }
      ctx.ui.notify("orb:ready", "info");
    },
  });
}
"#;

/// How long a new process may take to load the extension and choose the model.
const SETUP_TIMEOUT: Duration = Duration::from_secs(60);

/// Where a process is on its way to the first turn.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    /// The setup prompt is sent; its answer and the extension's "ready" are awaited.
    Setup { answered: bool, ready: bool },
    /// `set_model` is sent.
    Model,
    /// Turns can be sent.
    Ready,
}

pub struct Pi {
    config: PiConfig,
    setup: ChatSetup,
    provider: Provider,
    process: Option<Process>,
    phase: Phase,
    deadline: Option<Instant>,
    parser: Parser,
    queue: VecDeque<Event>,
    running: bool,
    /// The turn's text while the process gets ready for it.
    waiting: Option<String>,
    turns: u64,
}

struct Process {
    child: Child,
    to_cli: mpsc::UnboundedSender<String>,
    lines: mpsc::Receiver<String>,
    stderr: Arc<Mutex<VecDeque<String>>>,
}

impl Pi {
    pub fn new(config: PiConfig, setup: ChatSetup, provider: Provider) -> Self {
        Pi {
            config,
            setup,
            provider,
            process: None,
            phase: Phase::Ready,
            deadline: None,
            parser: Parser::default(),
            queue: VecDeque::new(),
            running: false,
            waiting: None,
            turns: 0,
        }
    }

    pub fn is_open(&self) -> bool {
        self.process.is_some()
    }

    pub fn pid(&self) -> Option<u32> {
        self.process.as_ref().and_then(|p| p.child.id())
    }

    pub async fn start_turn(&mut self, text: &str) -> anyhow::Result<()> {
        anyhow::ensure!(!self.running, "a turn is already running");
        let model = self.setup.model.clone().unwrap_or_default();
        if let Some(why) = model_problem(&model) {
            anyhow::bail!("{why}");
        }
        let (provider, _) = split_model(&model).expect("checked");
        anyhow::ensure!(provider == self.provider.id, "The model's provider is {provider}, but the key given is for {}.", self.provider.id);
        self.turns += 1;
        self.parser.begin_turn(format!("turn-{}", self.turns));
        self.forget_exited();
        if self.process.is_none() {
            self.process = Some(self.spawn()?);
            self.phase = Phase::Setup { answered: false, ready: false };
            self.deadline = Some(Instant::now() + SETUP_TIMEOUT);
            let setup = self.setup_line();
            self.send(setup);
            self.waiting = Some(text.to_owned());
        } else {
            self.send_turn(text);
        }
        self.running = true;
        Ok(())
    }

    pub async fn next_event(&mut self) -> Option<Event> {
        loop {
            if let Some(event) = self.queue.pop_front() {
                if matches!(event, Event::Ended(_)) {
                    self.running = false;
                    self.waiting = None;
                }
                return Some(event);
            }
            if !self.running {
                return std::future::pending().await;
            }
            let Some(process) = self.process.as_mut() else {
                self.queue.push_back(Event::Ended(End::Failed("The agent is not running.".into())));
                continue;
            };
            let line = match self.deadline {
                Some(at) => match tokio::time::timeout_at(at, process.lines.recv()).await {
                    Ok(line) => line,
                    Err(_) => {
                        self.fail_setup("Pi did not get ready in time.").await;
                        continue;
                    }
                },
                None => process.lines.recv().await,
            };
            match line {
                Some(line) => self.feed(&line).await,
                None => {
                    let mut process = self.process.take().unwrap();
                    let status = tokio::time::timeout(Duration::from_secs(5), process.child.wait()).await;
                    let tail: Vec<String> = process.stderr.lock().unwrap().iter().cloned().collect();
                    tracing::warn!(?status, stderr = %tail.join("\n"), "pi exited during a turn");
                    let reason = match tail.iter().rev().find(|l| !l.trim().is_empty()) {
                        Some(last) => format!("The agent stopped unexpectedly: {last}"),
                        None => "The agent stopped unexpectedly.".into(),
                    };
                    self.queue.push_back(Event::Ended(End::Failed(reason)));
                }
            }
        }
    }

    /// One line of output, in whatever phase the process is.
    async fn feed(&mut self, line: &str) {
        let v: Value = serde_json::from_str(line).unwrap_or(Value::Null);
        match self.phase {
            Phase::Setup { mut answered, mut ready } => {
                if v["type"] == "response" && v["id"] == "setup" {
                    if v["success"] != true {
                        return self.fail_setup(&format!("Pi refused the setup: {}", error_of(&v))).await;
                    }
                    answered = true;
                }
                if v["type"] == "extension_ui_request" && v["message"] == "orb:ready" {
                    ready = true;
                }
                self.phase = Phase::Setup { answered, ready };
                if answered && ready {
                    self.phase = Phase::Model;
                    let model = self.setup.model.clone().unwrap_or_default();
                    let (_, id) = split_model(&model).unwrap_or(("", ""));
                    let provider = if self.provider.id == "custom" { CUSTOM_ID } else { self.provider.id.as_str() };
                    self.send(json!({ "type": "set_model", "id": "model", "provider": provider, "modelId": id }));
                }
            }
            Phase::Model if v["type"] == "response" && v["id"] == "model" => {
                if v["success"] != true {
                    return self.fail_setup(&format!("Pi cannot use the model {}: {}", self.setup.model.as_deref().unwrap_or(""), error_of(&v))).await;
                }
                self.phase = Phase::Ready;
                self.deadline = None;
                if self.parser.stop_requested {
                    self.queue.push_back(Event::Ended(End::Stopped));
                } else if let Some(text) = self.waiting.take() {
                    self.send_turn(&text);
                }
            }
            _ => {}
        }
        for out in self.parser.feed(line) {
            match out {
                Output::Event(e) => self.queue.push_back(e),
                Output::Reply(v) => self.send(v),
            }
        }
    }

    /// The process could not get ready: it is closed and the turn fails.
    async fn fail_setup(&mut self, why: &str) {
        tracing::warn!("pi setup failed: {why}");
        self.close_process().await;
        self.queue.push_back(Event::Ended(End::Failed(why.into())));
    }

    /// Lets go of a process that ended between turns, so the turn starts a new one instead of writing to one that
    /// is gone. Nothing reads the process's output while no turn runs, so its end is seen only here.
    fn forget_exited(&mut self) {
        let Some(process) = self.process.as_mut() else { return };
        let Ok(Some(status)) = process.child.try_wait() else { return };
        let tail: Vec<String> = process.stderr.lock().unwrap().iter().cloned().collect();
        tracing::warn!(?status, stderr = %tail.join("\n"), "pi exited between turns; starting it again");
        self.process = None;
    }

    pub async fn stop(&mut self) -> anyhow::Result<()> {
        if !self.running {
            return Ok(());
        }
        self.parser.stop_requested = true;
        if self.phase == Phase::Ready {
            self.send(json!({ "type": "abort", "id": format!("abort-{}", self.turns) }));
        } else {
            // Still getting ready: the turn was never sent. The half-set-up process is not kept.
            self.close_process().await;
            self.queue.push_back(Event::Ended(End::Stopped));
        }
        Ok(())
    }

    pub async fn close(&mut self) {
        self.close_process().await;
        if self.running {
            self.running = false;
            self.waiting = None;
            self.queue.clear();
        }
    }

    async fn close_process(&mut self) {
        self.phase = Phase::Ready;
        self.deadline = None;
        let Some(mut process) = self.process.take() else { return };
        drop(process.to_cli);
        if tokio::time::timeout(Duration::from_secs(3), process.child.wait()).await.is_err() {
            if let Some(pid) = process.child.id() {
                // Pi leads its own process group; this ends it and the helpers in it. Shell commands that lead
                // groups of their own are not reached (an open item, as with Claude).
                unsafe { libc::killpg(pid as i32, libc::SIGTERM) };
            }
            if tokio::time::timeout(Duration::from_secs(2), process.child.wait()).await.is_err() {
                let _ = process.child.kill().await;
            }
        }
    }

    fn send_turn(&mut self, text: &str) {
        let id = self.parser.turn_id.clone();
        self.send(json!({ "type": "prompt", "id": id, "message": text }));
    }

    fn send(&mut self, value: Value) {
        if let Some(p) = &self.process {
            let _ = p.to_cli.send(value.to_string() + "\n");
        }
    }

    fn setup_line(&self) -> Value {
        let model = self.setup.model.clone().unwrap_or_default();
        let (_, model_id) = split_model(&model).unwrap_or(("", ""));
        let custom = self.provider.id == "custom";
        let api_key = if custom && self.provider.api_key.is_empty() { "none".to_owned() } else { self.provider.api_key.clone() };
        let config = json!({
            "mcp": self.setup.mcp.as_ref().map(|m| json!({ "name": crate::MCP_SERVER_NAME, "url": m.url, "key": m.key, "timeout": crate::MCP_TOOL_TIMEOUT.as_secs() })),
            "provider": {
                "id": if custom { CUSTOM_ID } else { self.provider.id.as_str() },
                "custom": custom,
                "apiKey": escape_key(&api_key),
                "baseUrl": self.provider.base_url,
                "model": model_id,
            },
        });
        json!({ "type": "prompt", "id": "setup", "message": format!("/orb-setup {config}") })
    }

    fn spawn(&self) -> anyhow::Result<Process> {
        let private = &self.setup.private_dir;
        let extension = private.join("orb-extension.js");
        write_private(&extension, EXTENSION)?;
        let mut args: Vec<String> = vec![
            "--mode".into(),
            "rpc".into(),
            "--no-approve".into(),
            "--agent-dir".into(),
            private.join("pi-agent").display().to_string(),
            "--session-dir".into(),
            private.join("pi-sessions").display().to_string(),
            // Opens the chat's session, or creates it on the first turn.
            "--session-id".into(),
            self.setup.session_id.clone(),
            "-e".into(),
            extension.display().to_string(),
        ];
        // Pi takes this value as a file when such a file exists and as text otherwise; a file is always given,
        // so the bot's text is never mistaken for a path.
        if let Some(text) = self.setup.instructions.as_ref().filter(|t| !t.trim().is_empty()) {
            let path = private.join("instructions.md");
            write_private(&path, text)?;
            args.extend(["--append-system-prompt".into(), path.display().to_string()]);
        }
        std::fs::create_dir_all(&self.setup.workdir)?;
        let mut cmd = Command::new(&self.config.bin);
        cmd.env_clear();
        for key in PASSED_ENV {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        // No version check and no model list download at start.
        cmd.env("PI_OFFLINE", "1");
        cmd.args(&args)
            .current_dir(&self.setup.workdir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| crate::cannot_start(&self.config.bin, e))?;
        tracing::info!(pid = child.id(), "pi started");

        let record = Recorder::open(self.config.transcript.as_deref());
        let mut stdin = child.stdin.take().unwrap();
        let (to_cli, mut from_driver) = mpsc::unbounded_channel::<String>();
        let rec = record.clone();
        tokio::spawn(async move {
            while let Some(line) = from_driver.recv().await {
                // The setup carries the keys; only its shape is recorded.
                if line.contains(r#""id":"setup""#) {
                    rec.write("in", r#"{"type":"prompt","id":"setup","message":"/orb-setup <not recorded>"}"#);
                } else {
                    rec.write("in", line.trim_end());
                }
                if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let (line_tx, lines) = mpsc::channel(1024);
        let stdout = child.stdout.take().unwrap();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                record.write("out", &line);
                if line_tx.send(line).await.is_err() {
                    break;
                }
            }
        });
        let stderr = Arc::new(Mutex::new(VecDeque::new()));
        let tail = stderr.clone();
        let err = child.stderr.take().unwrap();
        tokio::spawn(async move {
            let mut reader = BufReader::new(err).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let mut t = tail.lock().unwrap();
                if t.len() == 20 {
                    t.pop_front();
                }
                t.push_back(line);
            }
        });
        Ok(Process { child, to_cli, lines, stderr })
    }
}

fn error_of(v: &Value) -> String {
    v["error"].as_str().map(str::to_owned).unwrap_or_else(|| v["error"].to_string())
}

/// Appends the lines of a CLI conversation to a file, for fixtures.
#[derive(Clone)]
struct Recorder(Option<Arc<Mutex<std::fs::File>>>);

impl Recorder {
    fn open(path: Option<&std::path::Path>) -> Self {
        let file = path.and_then(|p| std::fs::OpenOptions::new().create(true).append(true).open(p).ok());
        Recorder(file.map(|f| Arc::new(Mutex::new(f))))
    }

    fn write(&self, dir: &str, line: &str) {
        if let Some(f) = &self.0 {
            let entry = json!({ "dir": dir, "line": serde_json::from_str::<Value>(line).unwrap_or_else(|_| Value::String(line.into())) });
            let _ = std::io::Write::write_all(&mut *f.lock().unwrap(), format!("{entry}\n").as_bytes());
        }
    }
}

/// What one line of CLI output asks of the driver.
#[derive(Debug, PartialEq)]
pub enum Output {
    Event(Event),
    /// A line to write back to the CLI.
    Reply(Value),
}

/// Turns Pi's output lines into events. Kept apart from the process so recorded output can drive it.
#[derive(Default)]
pub struct Parser {
    pub stop_requested: bool,
    /// The request id of the running turn's prompt.
    pub turn_id: String,
    text_blocks: u32,
    separate_next: bool,
    /// The model's error, when an answer of the turn ended with one.
    error: Option<String>,
}

impl Parser {
    pub fn begin_turn(&mut self, turn_id: String) {
        self.turn_id = turn_id;
        self.stop_requested = false;
        self.text_blocks = 0;
        self.separate_next = false;
        self.error = None;
    }

    pub fn feed(&mut self, line: &str) -> Vec<Output> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            tracing::debug!(line, "pi printed a line that is not JSON");
            return vec![];
        };
        match v["type"].as_str().unwrap_or("") {
            "message_update" => self.message_update(&v["assistantMessageEvent"]),
            "tool_execution_start" => vec![Output::Event(Event::ToolStarted {
                id: v["toolCallId"].as_str().unwrap_or_default().into(),
                name: v["toolName"].as_str().unwrap_or_default().into(),
            })],
            "tool_execution_end" => vec![Output::Event(Event::ToolEnded {
                id: v["toolCallId"].as_str().unwrap_or_default().into(),
                failed: v["isError"].as_bool().unwrap_or(false),
            })],
            "message_end" | "turn_end" => {
                let m = &v["message"];
                if m["role"] == "assistant" && m["stopReason"] == "error" {
                    let why = m["errorMessage"].as_str().filter(|s| !s.is_empty());
                    self.error = Some(why.unwrap_or("The model provider answered with an error.").to_owned());
                }
                vec![]
            }
            // The run is over and Pi waits for the next prompt.
            "agent_settled" => {
                let end = if self.stop_requested || v["aborted"] == true {
                    End::Stopped
                } else if let Some(why) = self.error.take() {
                    End::Failed(why)
                } else {
                    End::Done
                };
                vec![Output::Event(Event::Ended(end))]
            }
            "response" if !self.turn_id.is_empty() && v["id"] == self.turn_id.as_str() => {
                if v["success"] != true {
                    // A refused prompt starts no run, so no `agent_settled` follows.
                    vec![Output::Event(Event::Ended(End::Failed(error_of(&v))))]
                } else if v["data"]["disposition"] == "handled" {
                    // A command of an extension took the message; no run follows either.
                    vec![Output::Event(Event::Ended(End::Done))]
                } else {
                    vec![]
                }
            }
            // A dialog from an extension: nobody answers it here, so it is cancelled at once.
            "extension_ui_request" if matches!(v["method"].as_str(), Some("confirm" | "select" | "input" | "editor")) => {
                vec![Output::Reply(json!({ "type": "extension_ui_response", "id": v["id"], "cancelled": true }))]
            }
            _ => vec![],
        }
    }

    fn message_update(&mut self, e: &Value) -> Vec<Output> {
        match e["type"].as_str().unwrap_or("") {
            "text_start" => {
                // Two text blocks in a row would otherwise run together.
                self.separate_next = self.text_blocks > 0;
                self.text_blocks += 1;
                vec![]
            }
            "text_delta" => {
                let text = e["delta"].as_str().unwrap_or_default();
                if text.is_empty() {
                    return vec![];
                }
                let text = if std::mem::take(&mut self.separate_next) { format!("\n\n{text}") } else { text.into() };
                vec![Output::Event(Event::Text(text))]
            }
            _ => vec![],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RECORDED: &str = include_str!("../../../fixtures/pi-1.8.0/events.jsonl");

    fn replay() -> Vec<Output> {
        let mut p = Parser::default();
        p.begin_turn(String::new());
        RECORDED.lines().flat_map(|l| p.feed(l)).collect()
    }

    #[test]
    fn recorded_runs_end_once_per_settled_run() {
        let ends: Vec<End> = replay()
            .into_iter()
            .filter_map(|o| match o {
                Output::Event(Event::Ended(e)) => Some(e),
                _ => None,
            })
            .collect();
        assert_eq!(ends.len(), RECORDED.lines().filter(|l| l.contains(r#""type":"agent_settled""#)).count());
        let stopped = ends.iter().filter(|e| **e == End::Stopped).count();
        assert_eq!(stopped, RECORDED.lines().filter(|l| l.contains(r#""aborted":true"#) && l.contains("agent_settled")).count());
        assert!(stopped > 0 && ends.contains(&End::Done));
    }

    #[test]
    fn recorded_text_streams_in_deltas() {
        let text: String = replay()
            .into_iter()
            .filter_map(|o| match o {
                Output::Event(Event::Text(t)) => Some(t),
                _ => None,
            })
            .collect();
        assert!(text.contains("ok: hello one"), "{text}");
        assert!(text.contains("echo:ping (bound bot: probe-bot)"), "{text}");
    }

    #[test]
    fn recorded_tool_calls_end_except_where_the_process_was_killed() {
        let out = replay();
        let started: Vec<_> = out
            .iter()
            .filter_map(|o| match o {
                Output::Event(Event::ToolStarted { id, .. }) => Some(id.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(started.len(), RECORDED.lines().filter(|l| l.contains(r#""type":"tool_execution_start""#)).count());
        let open = started
            .iter()
            .filter(|id| !out.iter().any(|o| matches!(o, Output::Event(Event::ToolEnded { id: e, .. }) if e == *id)))
            .count();
        // The probe killed Pi twice while a shell command ran; those calls never got a result.
        assert_eq!(open, 2);
    }

    #[test]
    fn a_refused_or_handled_prompt_ends_the_turn() {
        let mut p = Parser::default();
        p.begin_turn("turn-1".into());
        let refused = r#"{"type":"response","command":"prompt","id":"turn-1","success":false,"error":"No model selected"}"#;
        assert_eq!(p.feed(refused), vec![Output::Event(Event::Ended(End::Failed("No model selected".into())))]);
        let handled = r#"{"type":"response","command":"prompt","id":"turn-1","success":true,"data":{"disposition":"handled"}}"#;
        assert_eq!(p.feed(handled), vec![Output::Event(Event::Ended(End::Done))]);
        let other = r#"{"type":"response","command":"prompt","id":"setup","success":false,"error":"x"}"#;
        assert!(p.feed(other).is_empty());
    }

    #[test]
    fn a_model_error_fails_the_turn_and_a_stop_wins() {
        let mut p = Parser::default();
        p.begin_turn("turn-1".into());
        let error = r#"{"type":"turn_end","message":{"role":"assistant","stopReason":"error","errorMessage":"401 invalid key"}}"#;
        let settled = r#"{"type":"agent_settled","aborted":false}"#;
        assert!(p.feed(error).is_empty());
        assert_eq!(p.feed(settled), vec![Output::Event(Event::Ended(End::Failed("401 invalid key".into())))]);
        p.begin_turn("turn-2".into());
        p.feed(error);
        p.stop_requested = true;
        assert_eq!(p.feed(settled), vec![Output::Event(Event::Ended(End::Stopped))]);
    }

    #[test]
    fn dialogs_are_cancelled_and_notices_ignored() {
        let mut p = Parser::default();
        let dialog = r#"{"type":"extension_ui_request","id":"d1","method":"confirm","title":"Run?"}"#;
        assert_eq!(p.feed(dialog), vec![Output::Reply(json!({ "type": "extension_ui_response", "id": "d1", "cancelled": true }))]);
        let notice = r#"{"type":"extension_ui_request","id":"n1","method":"notify","message":"orb:ready"}"#;
        assert!(p.feed(notice).is_empty());
    }

    #[test]
    fn second_text_block_is_set_apart() {
        let mut p = Parser::default();
        p.begin_turn("t".into());
        let start = r#"{"type":"message_update","assistantMessageEvent":{"type":"text_start"}}"#;
        let delta = r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"x"}}"#;
        p.feed(start);
        assert_eq!(p.feed(delta), vec![Output::Event(Event::Text("x".into()))]);
        p.feed(start);
        assert_eq!(p.feed(delta), vec![Output::Event(Event::Text("\n\nx".into()))]);
    }

    #[test]
    fn models_name_a_known_provider() {
        assert_eq!(split_model("openrouter/moonshotai/kimi-k2"), Some(("openrouter", "moonshotai/kimi-k2")));
        assert_eq!(split_model("custom/llama3.2"), Some(("custom", "llama3.2")));
        assert_eq!(split_model("haiku"), None);
        assert_eq!(split_model("nope/x"), None);
        assert_eq!(split_model("openai/"), None);
        assert!(model_problem("opencode-go/kimi").unwrap().contains("no provider opencode-go"));
        assert!(model_problem("").unwrap().contains("provider/model"));
        assert_eq!(model_problem("xai/grok-4.7"), None);
    }

    #[test]
    fn keys_are_taken_as_written() {
        assert_eq!(escape_key("sk-abc"), "sk-abc");
        assert_eq!(escape_key("a$HOME"), "a$$HOME");
        assert_eq!(escape_key("!rm"), "$!rm");
        assert_eq!(escape_key("$!x"), "$$!x");
    }
}
