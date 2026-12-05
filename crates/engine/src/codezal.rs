//! The `codezal` agent over the Agent Client Protocol (`codezal acp`), one process per chat, for models reached
//! with an API key.
//!
//! The key goes to the process over its standard input (`providers/set`), never on its command line, in its
//! environment or in a file. Each chat's process gets a home of its own (`CODEZAL_HOME`) inside the chat's private
//! folder, so the person's own codezal settings, saved keys and servers do not apply to bots; an empty `AGENTS.md`
//! there keeps the person's own global instructions out of the bots' prompts. Codezal runs its tools without
//! asking; what it still asks about (a removal outside the bot's folder, its key file) is refused, since nobody
//! is there to answer.
//!
//! Codezal names a session itself. The chat keeps that name in its private folder and resumes the session with it
//! in the next process; a session that is gone is started again.

use crate::{ChatSetup, End, Event, ModelUsage, PASSED_ENV, Usage, write_private};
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

/// How the server starts `codezal`. Shared by every chat.
#[derive(Debug, Clone)]
pub struct CodezalConfig {
    pub bin: PathBuf,
    /// When set, every line read from the agent, and the lines written to it apart from the provider's key, are
    /// appended here as JSON (`{"dir":"in"|"out","line":…}`), for recording fixtures.
    pub transcript: Option<PathBuf>,
}

impl Default for CodezalConfig {
    fn default() -> Self {
        CodezalConfig { bin: "codezal".into(), transcript: None }
    }
}

/// The model providers a person can give a key for. `custom` is the person's own OpenAI-compatible endpoint
/// (Ollama, a gateway).
pub const PROVIDERS: &[(&str, &str)] = &[
    ("anthropic", "Anthropic"),
    ("openai", "OpenAI"),
    ("openrouter", "OpenRouter"),
    ("xai", "xAI"),
    ("deepseek", "DeepSeek"),
    // A subscription, not pay-per-use; codezal sends the per-conversation header it requires.
    ("opencode-go", "OpenCode Go"),
    ("custom", "Own endpoint (OpenAI-compatible)"),
];

/// How each provider is reached: the API codezal speaks to it and its address.
fn wire(provider: &str) -> (&'static str, &'static str) {
    match provider {
        "anthropic" => ("anthropic", "https://api.anthropic.com"),
        "openai" => ("_openai-responses", "https://api.openai.com/v1"),
        "openrouter" => ("openai", "https://openrouter.ai/api/v1"),
        "xai" => ("_openai-responses", "https://api.x.ai/v1"),
        "deepseek" => ("openai", "https://api.deepseek.com"),
        "opencode-go" => ("openai", "https://opencode.ai/inference/go/openai/v1"),
        _ => ("openai", ""),
    }
}

/// How a provider is reached: the API codezal speaks to it, its address, and the header that carries its key.
pub fn endpoint(p: &Provider) -> (&'static str, String, Vec<(String, String)>) {
    let (api, address) = wire(&p.id);
    let base = p.base_url.clone().filter(|u| !u.trim().is_empty()).unwrap_or_else(|| address.to_owned());
    let mut headers = vec![];
    if !p.api_key.is_empty() {
        if api == "anthropic" {
            headers.push(("x-api-key".to_owned(), p.api_key.clone()));
        } else {
            headers.push(("Authorization".to_owned(), format!("Bearer {}", p.api_key)));
        }
    }
    (api, base.trim().trim_end_matches('/').to_owned(), headers)
}

/// Codezal names a model with its provider as `provider::model`, so a model id with slashes in it
/// (`moonshotai/kimi-k2` on OpenRouter) is never read as another provider's.
const MODEL_SEPARATOR: &str = "::";

/// A bot's model, `provider/model` (`openrouter/moonshotai/kimi-k2`): the provider and the model id.
pub fn split_model(model: &str) -> Option<(&str, &str)> {
    let (provider, id) = model.split_once('/')?;
    (PROVIDERS.iter().any(|(p, _)| *p == provider) && !id.is_empty()).then_some((provider, id))
}

/// Why `model` is not one a codezal bot can use, in words for the person; `None` when it is.
pub fn model_problem(model: &str) -> Option<String> {
    let providers = PROVIDERS.iter().map(|(p, _)| *p).collect::<Vec<_>>().join(", ");
    match model.split_once('/') {
        _ if split_model(model).is_some() => None,
        Some((provider, id)) if !provider.is_empty() && !id.is_empty() => {
            Some(format!("This server has no provider {provider}; a codezal bot's model starts with one of: {providers}."))
        }
        _ => Some(format!("Choose this bot's model as provider/model, for example openrouter/moonshotai/kimi-k2 (providers: {providers}).")),
    }
}

/// The provider a codezal process uses, with the key the bot's owner gave for it.
#[derive(Clone)]
pub struct Provider {
    pub id: String,
    pub api_key: String,
    /// The endpoint: required for `custom`, otherwise the provider's own address is used.
    pub base_url: Option<String>,
}

impl std::fmt::Debug for Provider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Provider").field("id", &self.id).field("base_url", &self.base_url).finish_non_exhaustive()
    }
}

/// How long a new process may take to start, connect the server's tools and open its session.
const SETUP_TIMEOUT: Duration = Duration::from_secs(60);

/// The JSON-RPC error code codezal answers a session it does not have with.
const NOT_FOUND: i64 = -32002;

/// Where a process is on its way to the first turn, by the id of the request it waits on.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Initialize(u64),
    Provider(u64),
    /// `session/resume` (with `resuming`) or `session/new`.
    Session { id: u64, resuming: bool },
    /// `session/set_config_option` with the bot's effort, which a session does not keep.
    Thinking(u64),
    /// Turns can be sent; the running turn's prompt, if one runs.
    Ready { prompt: Option<u64> },
}

pub struct Codezal {
    config: CodezalConfig,
    setup: ChatSetup,
    provider: Provider,
    process: Option<Process>,
    phase: Phase,
    deadline: Option<Instant>,
    /// Codezal's id of the chat's session, once it is open.
    session: Option<String>,
    next_id: u64,
    queue: VecDeque<Event>,
    running: bool,
    stop_requested: bool,
    /// The turn's text while the process gets ready for it.
    waiting: Option<String>,
    /// Whether the turn wrote text, and whether the next text follows a tool and so starts a paragraph.
    wrote: bool,
    separate_next: bool,
    /// The session's cost so far as codezal last said it (US dollars), and what it was when the running turn was
    /// sent: codezal reports the session's total, so a turn's cost is the difference. `None` until it names one.
    spent: Option<f64>,
    spent_at_prompt: Option<f64>,
    /// Whether the session was opened new by this process: its total before the first report is then zero, while
    /// a resumed session's is known only once codezal names it.
    fresh: bool,
}

struct Process {
    child: Child,
    to_cli: mpsc::UnboundedSender<String>,
    lines: mpsc::Receiver<String>,
    stderr: Arc<Mutex<VecDeque<String>>>,
}

impl Codezal {
    pub fn new(config: CodezalConfig, setup: ChatSetup, provider: Provider) -> Self {
        Codezal {
            config,
            setup,
            provider,
            process: None,
            phase: Phase::Ready { prompt: None },
            deadline: None,
            session: None,
            next_id: 0,
            queue: VecDeque::new(),
            running: false,
            stop_requested: false,
            waiting: None,
            wrote: false,
            separate_next: false,
            spent: None,
            spent_at_prompt: None,
            fresh: false,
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
        self.stop_requested = false;
        self.wrote = false;
        self.separate_next = false;
        self.forget_exited();
        if self.process.is_none() {
            self.process = Some(self.spawn()?);
            self.deadline = Some(Instant::now() + SETUP_TIMEOUT);
            // No file system or terminal of the client's: codezal uses its own tools.
            let id = self.request("initialize", json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false } }));
            self.phase = Phase::Initialize(id);
            self.waiting = Some(text.to_owned());
        } else {
            self.send_prompt(text);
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
                        self.fail_setup("Codezal did not get ready in time.").await;
                        continue;
                    }
                },
                None => process.lines.recv().await,
            };
            match line {
                Some(line) => self.feed(&line).await,
                None => {
                    let mut process = self.process.take().unwrap();
                    self.phase = Phase::Ready { prompt: None };
                    let status = tokio::time::timeout(Duration::from_secs(5), process.child.wait()).await;
                    let tail: Vec<String> = process.stderr.lock().unwrap().iter().cloned().collect();
                    tracing::warn!(?status, stderr = %tail.join("\n"), "codezal exited during a turn");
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
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            tracing::debug!(line, "codezal printed a line that is not JSON");
            return;
        };
        match (v.get("method").and_then(Value::as_str), v.get("id")) {
            (Some(method), Some(id)) => self.answer(method, id.clone(), &v["params"]),
            (Some("session/update"), None) => {
                let ours = v["params"]["sessionId"].as_str() == self.session.as_deref();
                if ours && matches!(self.phase, Phase::Ready { prompt: Some(_) }) {
                    self.update(&v["params"]["update"]);
                }
            }
            (Some(_), None) => {}
            (None, Some(id)) => {
                let id = id.as_u64().unwrap_or(u64::MAX);
                self.response(id, &v).await;
            }
            (None, None) => {}
        }
    }

    /// A request of the agent's. Nobody is there to answer a question, so what codezal asks about is refused.
    fn answer(&mut self, method: &str, id: Value, params: &Value) {
        let reply = if method == "session/request_permission" {
            let options = params["options"].as_array().cloned().unwrap_or_default();
            let reject = options.iter().find(|o| o["kind"].as_str().is_some_and(|k| k.starts_with("reject")));
            tracing::info!(title = %params["toolCall"]["title"], "codezal asked for permission; refused");
            match reject.and_then(|o| o["optionId"].as_str()) {
                Some(option) => json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": { "outcome": "selected", "optionId": option } } }),
                None => json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": { "outcome": "cancelled" } } }),
            }
        } else {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("method not found: {method}") } })
        };
        self.send(reply);
    }

    /// What the running turn reports.
    fn update(&mut self, u: &Value) {
        match u["sessionUpdate"].as_str().unwrap_or("") {
            "agent_message_chunk" => {
                let Some(text) = u["content"]["text"].as_str().filter(|t| !t.is_empty()) else { return };
                let text = if self.separate_next && self.wrote { format!("\n\n{text}") } else { text.to_owned() };
                self.separate_next = false;
                self.wrote = true;
                self.queue.push_back(Event::Text(text));
            }
            // Thoughts are not the answer: they leave `wrote` and `separate_next` as the answer's text set them.
            "agent_thought_chunk" => {
                let Some(text) = u["content"]["text"].as_str().filter(|t| !t.is_empty()) else { return };
                self.queue.push_back(Event::Thought(text.to_owned()));
            }
            "tool_call" => {
                self.separate_next = true;
                self.queue.push_back(Event::ToolStarted {
                    id: u["toolCallId"].as_str().unwrap_or_default().into(),
                    name: tool_name(u),
                });
            }
            // The session's total, also sent when a session is opened again, so it is known before a turn starts.
            "usage_update" => {
                if let Some(cost) = u["cost"].as_object().filter(|c| c.get("currency").and_then(Value::as_str) == Some("USD")) {
                    self.spent = cost.get("amount").and_then(Value::as_f64);
                }
            }
            "tool_call_update" => match u["status"].as_str() {
                Some(status @ ("completed" | "failed")) => self.queue.push_back(Event::ToolEnded {
                    id: u["toolCallId"].as_str().unwrap_or_default().into(),
                    failed: status == "failed",
                }),
                _ => {}
            },
            _ => {}
        }
    }

    async fn response(&mut self, id: u64, v: &Value) {
        let error = v.get("error").filter(|e| !e.is_null());
        match self.phase {
            Phase::Initialize(want) if want == id => {
                if let Some(e) = error {
                    return self.fail_setup(&format!("Codezal did not start: {}", error_text(e))).await;
                }
                let params = self.provider_params();
                let next = self.request("providers/set", params);
                self.phase = Phase::Provider(next);
            }
            Phase::Provider(want) if want == id => {
                if let Some(e) = error {
                    return self.fail_setup(&format!("Codezal refused the model provider: {}", error_text(e))).await;
                }
                self.open_session();
            }
            Phase::Session { id: want, resuming } if want == id => {
                match error {
                    // The session is gone (its files were removed): the chat starts a new one.
                    Some(e) if resuming && e["code"].as_i64() == Some(NOT_FOUND) => {
                        tracing::info!("codezal has no session to resume; starting a new one");
                        self.forget_session();
                        self.open_session();
                        return;
                    }
                    Some(e) => return self.fail_setup(&format!("Codezal could not open the chat's session: {}", error_text(e))).await,
                    None => {}
                }
                if !resuming {
                    let Some(session) = v["result"]["sessionId"].as_str() else {
                        return self.fail_setup("Codezal opened a session without an id.").await;
                    };
                    self.session = Some(session.to_owned());
                    self.fresh = true;
                    if let Err(e) = self.keep_session(session) {
                        tracing::warn!("cannot keep the codezal session's id: {e}");
                    }
                }
                match (self.setup.effort.clone(), self.session.clone()) {
                    (Some(effort), Some(session)) => {
                        let id = self.request(
                            "session/set_config_option",
                            json!({ "sessionId": session, "configId": "thinking", "value": effort }),
                        );
                        self.phase = Phase::Thinking(id);
                    }
                    _ => self.ready(),
                }
            }
            Phase::Thinking(want) if want == id => {
                // The turn still runs, at the model's own effort.
                if let Some(e) = error {
                    tracing::warn!("codezal did not take the bot's effort: {}", error_text(e));
                }
                self.ready();
            }
            Phase::Ready { prompt: Some(want) } if want == id => {
                self.phase = Phase::Ready { prompt: None };
                let end = match (error, v["result"]["stopReason"].as_str()) {
                    (Some(e), _) => End::Failed(error_text(e)),
                    (None, Some("cancelled")) => End::Stopped,
                    (None, Some("refusal")) => End::Failed("The model refused to answer.".into()),
                    (None, _) if self.stop_requested => End::Stopped,
                    (None, _) => End::Done,
                };
                if let Some(usage) = self.usage(&v["result"]["usage"]) {
                    self.queue.push_back(Event::Usage(usage));
                }
                self.queue.push_back(Event::Ended(end));
            }
            _ => {}
        }
    }

    /// The session is open: the turn waiting for it is sent.
    fn ready(&mut self) {
        self.deadline = None;
        self.phase = Phase::Ready { prompt: None };
        if self.stop_requested {
            self.queue.push_back(Event::Ended(End::Stopped));
        } else if let Some(text) = self.waiting.take() {
            self.send_prompt(&text);
        }
    }

    /// Resumes the chat's session when it has one, otherwise starts it. Either way with the bot's instructions
    /// and the server's tools, which a resumed session does not keep.
    fn open_session(&mut self) {
        let cwd = self.setup.workdir.display().to_string();
        let mcp: Vec<Value> = self
            .setup
            .mcp
            .iter()
            .flat_map(|m| {
                m.servers().into_iter().map(|(name, url)| {
                    json!({ "type": "http", "name": name, "url": url,
                            "headers": [{ "name": "Authorization", "value": format!("Bearer {}", m.key) }] })
                })
            })
            .collect();
        let meta = json!({ "codezal": { "instructions": self.setup.instructions.clone().filter(|t| !t.trim().is_empty()) } });
        let kept = self.session.clone().or_else(|| self.kept_session());
        match kept {
            Some(session) => {
                self.session = Some(session.clone());
                self.fresh = false;
                let id = self.request("session/resume", json!({ "sessionId": session, "cwd": cwd, "mcpServers": mcp, "_meta": meta }));
                self.phase = Phase::Session { id, resuming: true };
            }
            None => {
                let id = self.request("session/new", json!({ "cwd": cwd, "mcpServers": mcp, "_meta": meta }));
                self.phase = Phase::Session { id, resuming: false };
            }
        }
    }

    /// Where the chat keeps codezal's id of its session, next to the server's id of the session it stands for: a
    /// chat started over gets a new server id, and so a new codezal session.
    fn session_file(&self) -> PathBuf {
        self.setup.private_dir.join("codezal-session")
    }

    fn kept_session(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.session_file()).ok()?;
        let (ours, theirs) = text.trim().split_once(' ')?;
        (ours == self.setup.session_id && !theirs.is_empty()).then(|| theirs.to_owned())
    }

    fn keep_session(&self, session: &str) -> std::io::Result<()> {
        write_private(&self.session_file(), &format!("{} {session}\n", self.setup.session_id))
    }

    fn forget_session(&mut self) {
        self.session = None;
        self.spent = None;
        self.fresh = false;
        let _ = std::fs::remove_file(self.session_file());
    }

    fn provider_params(&self) -> Value {
        let model = self.setup.model.clone().unwrap_or_default();
        let (_, model_id) = split_model(&model).unwrap_or(("", ""));
        let p = &self.provider;
        let (api, base, headers) = endpoint(p);
        let headers: serde_json::Map<String, Value> = headers.into_iter().map(|(k, v)| (k, json!(v))).collect();
        json!({
            "providerId": p.id,
            "apiType": api,
            "baseUrl": base,
            "headers": headers,
            "_meta": { "model": format!("{}{MODEL_SEPARATOR}{model_id}", p.id) },
        })
    }

    /// The process could not get ready: it is closed and the turn fails.
    async fn fail_setup(&mut self, why: &str) {
        tracing::warn!("codezal setup failed: {why}");
        self.close_process().await;
        self.queue.push_back(Event::Ended(End::Failed(why.into())));
    }

    /// Lets go of a process that ended between turns, so the turn starts a new one instead of writing to one that
    /// is gone. Nothing reads the process's output while no turn runs, so its end is seen only here.
    /// The turn's tokens from the prompt's answer and its cost from the session's totals. Codezal counts cached
    /// input inside `inputTokens`; here it is taken out, as the other engines report it.
    fn usage(&self, u: &Value) -> Option<Usage> {
        let n = |k: &str| u[k].as_u64().unwrap_or(0);
        let (cache_read, cache_write) = (n("cachedReadTokens"), n("cachedWriteTokens"));
        // Without the total at the prompt (a resumed session codezal had not reported yet) the difference would
        // charge the turn with the whole session's past; the cost is then left to the price list.
        let cost_usd = match (self.spent, self.spent_at_prompt) {
            (Some(now), Some(before)) => Some((now - before).max(0.0)),
            _ => None,
        };
        let m = ModelUsage {
            model: self.setup.model.clone().unwrap_or_default(),
            input_tokens: n("inputTokens").saturating_sub(cache_read + cache_write),
            output_tokens: n("outputTokens"),
            cache_read_tokens: cache_read,
            cache_write_tokens: cache_write,
            cost_usd,
        };
        (!m.is_empty()).then(|| Usage { models: vec![m] })
    }

    fn forget_exited(&mut self) {
        let Some(process) = self.process.as_mut() else { return };
        let Ok(Some(status)) = process.child.try_wait() else { return };
        let tail: Vec<String> = process.stderr.lock().unwrap().iter().cloned().collect();
        tracing::warn!(?status, stderr = %tail.join("\n"), "codezal exited between turns; starting it again");
        self.process = None;
        self.phase = Phase::Ready { prompt: None };
    }

    pub async fn stop(&mut self) -> anyhow::Result<()> {
        if !self.running {
            return Ok(());
        }
        self.stop_requested = true;
        match self.phase {
            Phase::Ready { prompt: Some(_) } => {
                if let Some(session) = self.session.clone() {
                    self.send(json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": session } }));
                }
            }
            Phase::Ready { prompt: None } => {}
            _ => {
                // Still getting ready: the turn was never sent. The half-set-up process is not kept.
                self.close_process().await;
                self.queue.push_back(Event::Ended(End::Stopped));
            }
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
        self.phase = Phase::Ready { prompt: None };
        self.deadline = None;
        let Some(mut process) = self.process.take() else { return };
        drop(process.to_cli);
        if tokio::time::timeout(Duration::from_secs(3), process.child.wait()).await.is_err() {
            if let Some(pid) = process.child.id() {
                // Codezal leads its own process group; this ends it and the commands it started.
                unsafe { libc::killpg(pid as i32, libc::SIGTERM) };
            }
            if tokio::time::timeout(Duration::from_secs(2), process.child.wait()).await.is_err() {
                let _ = process.child.kill().await;
            }
        }
    }

    fn send_prompt(&mut self, text: &str) {
        let Some(session) = self.session.clone() else {
            self.queue.push_back(Event::Ended(End::Failed("The agent has no session.".into())));
            return;
        };
        self.spent_at_prompt = self.spent.or(self.fresh.then_some(0.0));
        let id = self.request("session/prompt", json!({ "sessionId": session, "prompt": [{ "type": "text", "text": text }] }));
        self.phase = Phase::Ready { prompt: Some(id) };
    }

    fn request(&mut self, method: &str, params: Value) -> u64 {
        self.next_id += 1;
        let id = self.next_id;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        id
    }

    fn send(&mut self, value: Value) {
        if let Some(p) = &self.process {
            let _ = p.to_cli.send(value.to_string() + "\n");
        }
    }

    fn spawn(&self) -> anyhow::Result<Process> {
        let private = &self.setup.private_dir;
        let home = private.join("codezal-home");
        // Found before the person's own `~/.claude/CLAUDE.md`, and empty, so no global instructions apply.
        write_private(&home.join("AGENTS.md"), "")?;
        std::fs::create_dir_all(&self.setup.workdir)?;
        let mut cmd = Command::new(&self.config.bin);
        cmd.env_clear();
        for key in PASSED_ENV {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        cmd.env("CODEZAL_HOME", &home);
        cmd.arg("acp")
            .current_dir(&self.setup.workdir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| crate::cannot_start(&self.config.bin, e))?;
        tracing::info!(pid = child.id(), "codezal started");

        let record = Recorder::open(self.config.transcript.as_deref());
        let mut stdin = child.stdin.take().unwrap();
        let (to_cli, mut from_driver) = mpsc::unbounded_channel::<String>();
        let rec = record.clone();
        tokio::spawn(async move {
            while let Some(line) = from_driver.recv().await {
                // The provider's line carries the key; only its shape is recorded.
                if line.contains(r#""method":"providers/set""#) {
                    rec.write("in", r#"{"method":"providers/set","params":"<not recorded>"}"#);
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

/// A tool call's name as the chat shows it: codezal's own tools by their kind, the server's as `mcp__server__tool`
/// (codezal titles them `server: tool`), anything else by its title.
fn tool_name(u: &Value) -> String {
    let title = u["title"].as_str().unwrap_or_default();
    match u["kind"].as_str().unwrap_or("") {
        "execute" => "bash".into(),
        "read" => "read".into(),
        "edit" | "delete" | "move" => "edit".into(),
        // One kind covers several tools; the title's first word tells them apart, so a listing is not shown as
        // a search.
        "search" => match title.split_once(' ').map_or(title, |(w, _)| w) {
            "List" => "list".into(),
            "Find" => "glob".into(),
            _ => "grep".into(),
        },
        "fetch" if title.starts_with("Search the web") => "websearch".into(),
        "fetch" => "webfetch".into(),
        _ => match title.split_once(": ") {
            Some((server, tool)) if !server.contains(' ') && !tool.contains(' ') => format!("mcp__{server}__{tool}"),
            _ => title.to_owned(),
        },
    }
}

/// A JSON-RPC error in words: its details when codezal gives them.
fn error_text(e: &Value) -> String {
    let message = e["message"].as_str().unwrap_or("error");
    match e["data"]["details"].as_str() {
        Some(details) => format!("{message}: {details}"),
        None => message.to_owned(),
    }
}

/// Appends the lines of an agent conversation to a file, for fixtures.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_are_named_by_kind_and_the_servers_tools_as_mcp_names() {
        assert_eq!(tool_name(&json!({ "kind": "execute", "title": "echo hi" })), "bash");
        assert_eq!(tool_name(&json!({ "kind": "other", "title": "openrustbot: ask_user" })), "mcp__openrustbot__ask_user");
        assert_eq!(tool_name(&json!({ "kind": "other", "title": "Plan the work" })), "Plan the work");
        assert_eq!(tool_name(&json!({ "kind": "search", "title": "List ." })), "list");
        assert_eq!(tool_name(&json!({ "kind": "search", "title": "Find *.rs in src" })), "glob");
        assert_eq!(tool_name(&json!({ "kind": "search", "title": "Grep fn in src" })), "grep");
        assert_eq!(tool_name(&json!({ "kind": "fetch", "title": "Search the web: news" })), "websearch");
        assert_eq!(tool_name(&json!({ "kind": "fetch", "title": "Fetch https://example.com" })), "webfetch");
    }

    #[test]
    fn a_turn_costs_what_the_session_total_rose_by() {
        let setup = ChatSetup { model: Some("openrouter/m".into()), ..Default::default() };
        let mut c = Codezal::new(CodezalConfig::default(), setup, Provider { id: "openrouter".into(), api_key: "k".into(), base_url: None });
        let total = |amount: f64, currency: &str| json!({ "sessionUpdate": "usage_update", "used": 1, "size": 2, "cost": { "amount": amount, "currency": currency } });
        // A session opened again says what it cost before.
        c.update(&total(1.25, "USD"));
        c.session = Some("s".into());
        c.send_prompt("hi");
        c.update(&total(1.5, "USD"));
        c.update(&total(9.0, "EUR"));
        c.update(&total(1.75, "USD"));
        let tokens = json!({ "inputTokens": 1000, "outputTokens": 50, "totalTokens": 1050, "cachedReadTokens": 600, "cachedWriteTokens": 100 });
        let m = &c.usage(&tokens).unwrap().models[0];
        assert_eq!(m.model, "openrouter/m");
        assert_eq!((m.input_tokens, m.output_tokens, m.cache_read_tokens, m.cache_write_tokens), (300, 50, 600, 100));
        assert!((m.cost_usd.unwrap() - 0.5).abs() < 1e-9);
        // Without prices only the tokens are known.
        c.forget_session();
        let m = &c.usage(&tokens).unwrap().models[0];
        assert_eq!(m.cost_usd, None);
        // A resumed session that named its total only after the prompt: the turn is not charged with its past.
        c.session = Some("s".into());
        c.send_prompt("again");
        c.update(&total(4.0, "USD"));
        let m = &c.usage(&tokens).unwrap().models[0];
        assert_eq!(m.cost_usd, None);
        // A new session starts from zero, and one that never names a cost leaves it to the price list.
        c.forget_session();
        c.session = Some("n".into());
        c.fresh = true;
        c.send_prompt("new");
        assert_eq!(c.usage(&tokens).unwrap().models[0].cost_usd, None);
        c.update(&total(0.3, "USD"));
        assert!((c.usage(&tokens).unwrap().models[0].cost_usd.unwrap() - 0.3).abs() < 1e-9);
    }

    #[test]
    fn thoughts_come_apart_from_the_answer_and_do_not_separate_it() {
        let mut c = Codezal::new(CodezalConfig::default(), ChatSetup::default(), Provider { id: "x".into(), api_key: "k".into(), base_url: None });
        let chunk = |kind: &str, text: &str| json!({ "sessionUpdate": kind, "content": { "type": "text", "text": text } });
        c.update(&chunk("agent_thought_chunk", "The person greets."));
        c.update(&chunk("agent_thought_chunk", ""));
        c.update(&chunk("agent_message_chunk", "Merhaba"));
        c.update(&chunk("agent_thought_chunk", " Done."));
        c.update(&chunk("agent_message_chunk", "!"));
        let events: Vec<_> = c.queue.drain(..).collect();
        assert_eq!(
            events,
            [
                Event::Thought("The person greets.".into()),
                Event::Text("Merhaba".into()),
                Event::Thought(" Done.".into()),
                Event::Text("!".into()),
            ]
        );
    }

    #[test]
    fn a_model_names_its_provider_and_keeps_its_own_slashes() {
        assert_eq!(split_model("openrouter/moonshotai/kimi-k2"), Some(("openrouter", "moonshotai/kimi-k2")));
        assert!(split_model("moonshotai/kimi-k2").is_none());
        assert!(model_problem("nope/x").unwrap().contains("no provider nope"));
        let setup = ChatSetup { model: Some("openrouter/moonshotai/kimi-k2".into()), ..Default::default() };
        let c = Codezal::new(CodezalConfig::default(), setup, Provider { id: "openrouter".into(), api_key: "sk".into(), base_url: None });
        let p = c.provider_params();
        assert_eq!(p["_meta"]["model"], "openrouter::moonshotai/kimi-k2");
        assert_eq!((p["apiType"].as_str(), p["baseUrl"].as_str()), (Some("openai"), Some("https://openrouter.ai/api/v1")));
        assert_eq!(p["headers"]["Authorization"], "Bearer sk");
        let setup = ChatSetup { model: Some("anthropic/claude-sonnet-5-5".into()), ..Default::default() };
        let c = Codezal::new(CodezalConfig::default(), setup, Provider { id: "anthropic".into(), api_key: "k".into(), base_url: None });
        assert_eq!(c.provider_params()["headers"]["x-api-key"], "k");
    }
}
