//! A browser of a bot's own. The server starts a headless Chromium for a bot when it first needs one, speaks the Chrome
//! DevTools Protocol to it over a WebSocket, and offers it to the bot's agent as the `browser_*` tools. Each bot has a
//! profile folder of its own, so what it is logged in to stays with it; a browser nobody used for a while is closed,
//! and every one is closed when the server stops. A bot whose computer has the desktop is driven in the Chrome on that
//! desktop instead (`computer::browser_link`), where the person can watch it and take over.

use crate::App;
use crate::browser_requests::{BUSY, REACT, StepRequests, Wait};
use crate::mcp::{Caller, Tool};
use anyhow::{Context, bail};
use futures_util::{SinkExt, StreamExt};
use i18n::{Key, Locale, Text};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::Message;

/// The environment variable naming the program to run.
pub const ENV: &str = "OPENRUSTBOT_CHROMIUM";
/// A browser nobody used for this long is closed.
pub const IDLE: Duration = Duration::from_secs(10 * 60);
/// One DevTools call, and the wait for the browser to say where it listens.
const CALL: Duration = Duration::from_secs(30);
const START: Duration = Duration::from_secs(20);
/// How long a page may take to load before the agent is given what is there.
const LOAD: Duration = Duration::from_secs(20);
/// How often a step that waits looks again at the time when the page sends nothing.
const LOOK: Duration = Duration::from_millis(25);
const TEXT_MAX: usize = 15_000;
const ELEMENTS_MAX: usize = 200;

// ---- Finding the program --------------------------------------------------------------------------------------

/// Why no program can be run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unavailable {
    NotFound,
    /// The only candidate is inside a macOS `.app`, which would put an icon in the Dock.
    InsideApp(PathBuf),
    /// `OPENRUSTBOT_CHROMIUM` names a path that is not a file.
    Missing(PathBuf),
}

impl Unavailable {
    pub fn text(&self) -> Text {
        match self {
            Unavailable::NotFound => Key::BrowserNotFound.into(),
            Unavailable::InsideApp(p) => Text::with(Key::BrowserInsideApp, [("path", p.display().to_string())]),
            Unavailable::Missing(p) => Text::with(Key::BrowserMissing, [("path", p.display().to_string())]),
        }
    }
}

const NAMES: [&str; 5] = ["chrome-headless-shell", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];

/// The program to run: the one `OPENRUSTBOT_CHROMIUM` names, else the first usual name on `PATH`, else the
/// headless shell a Playwright install keeps in the user's cache. Nothing is downloaded.
pub fn find_binary() -> Result<PathBuf, Unavailable> {
    find_in(std::env::var_os(ENV).filter(|v| !v.is_empty()), std::env::var_os("PATH"), engine::platform::home())
}

fn find_in(given: Option<std::ffi::OsString>, path: Option<std::ffi::OsString>, home: Option<PathBuf>) -> Result<PathBuf, Unavailable> {
    if let Some(given) = given {
        let p = PathBuf::from(given);
        if !p.is_file() {
            return Err(Unavailable::Missing(p));
        }
        return if in_app_bundle(&p) { Err(Unavailable::InsideApp(p)) } else { Ok(p) };
    }
    let mut refused = None;
    let dirs: Vec<PathBuf> = path.as_deref().map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    for name in NAMES {
        for candidate in dirs.iter().flat_map(|dir| engine::platform::program_files(dir, name.as_ref())) {
            if !runs(&candidate) {
                continue;
            }
            if in_app_bundle(&candidate) {
                refused.get_or_insert(candidate);
            } else {
                return Ok(candidate);
            }
        }
    }
    if let Some(home) = home {
        for cache in [home.join("Library/Caches/ms-playwright"), home.join(".cache/ms-playwright"), home.join("AppData/Local/ms-playwright")] {
            if let Some(p) = playwright_shell(&cache) {
                return Ok(p);
            }
        }
    }
    Err(refused.map(Unavailable::InsideApp).unwrap_or(Unavailable::NotFound))
}

/// The newest `chromium_headless_shell-<build>/chrome-headless-shell-*/chrome-headless-shell` under `cache`.
fn playwright_shell(cache: &Path) -> Option<PathBuf> {
    let mut builds: Vec<(u64, PathBuf)> = std::fs::read_dir(cache)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().strip_prefix("chromium_headless_shell-")?.parse::<u64>().ok()?;
            Some((n, e.path()))
        })
        .collect();
    builds.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, dir) in builds {
        let Ok(inner) = std::fs::read_dir(&dir) else { continue };
        let mut inner: Vec<PathBuf> = inner.flatten().map(|e| e.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("chrome-headless-shell-"))).collect();
        inner.sort();
        for d in inner {
            let bin = d.join(engine::platform::program_name("chrome-headless-shell"));
            if runs(&bin) {
                return Some(bin);
            }
        }
    }
    None
}

fn runs(p: &Path) -> bool {
    engine::platform::runs(p)
}

/// Whether the path, or where a link on it leads, is inside a `.app` bundle.
fn in_app_bundle(p: &Path) -> bool {
    let inside = |p: &Path| p.components().any(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase().ends_with(".app"));
    inside(p) || p.canonicalize().is_ok_and(|c| inside(&c))
}

/// The state of the server's browser support, for the bot page.
pub fn status(locale: Locale) -> protocol::BrowserStatus {
    match find_binary() {
        Ok(p) => protocol::BrowserStatus { available: true, binary: Some(p.display().to_string()), reason: None },
        Err(why) => protocol::BrowserStatus { available: false, binary: None, reason: Some(why.text().render(locale)) },
    }
}

// ---- Addresses -------------------------------------------------------------------------------------------------

/// An address the browser may be sent to: http and https, or the blank page. A browser that opened `file:` would
/// read the server's disk for the agent; `chrome:` and `javascript:` run code the agent should not.
pub(crate) fn check_url(given: &str) -> anyhow::Result<String> {
    let given = given.trim();
    if given == "about:blank" {
        return Ok(given.into());
    }
    let url = url::Url::parse(given).map_err(|e| anyhow::anyhow!("{given:?} is not an address: {e}"))?;
    match url.scheme() {
        "http" | "https" if url.host_str().is_some() => Ok(url.into()),
        other => bail!("Only http and https addresses are opened, not {other}:"),
    }
}

// ---- The DevTools connection --------------------------------------------------------------------------------------

/// What a DevTools connection runs over: a local port, or a pipe into the bot's computer.
trait Wire: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Wire for T {}

type Socket = tokio_tungstenite::WebSocketStream<Box<dyn Wire>>;

pub(crate) struct Session {
    /// The headless browser the server started; none for the Chrome on the bot's computer, which is not the
    /// server's to end.
    local: Option<(Child, u32)>,
    ws: Socket,
    next_id: u64,
    /// `Page.loadEventFired` was seen since last cleared.
    loaded: bool,
    /// The requests of the step that is running, watched only while it runs.
    step: Option<StepRequests>,
    /// The connection failed or a call hung: the browser is not trusted any more and is started anew.
    broken: bool,
    last_used: Instant,
    /// The windows a site opened, closed on the desktop app's own server (`browser_upkeep`).
    strays: Option<crate::browser_upkeep::Strays>,
    /// How to answer the next question the page asks (`alert`, `confirm`, `prompt`), when the bot said so.
    pub(crate) dialog_answer: Option<(bool, Option<String>)>,
    /// What the page asked during the step and how it was answered, told with the page.
    dialogs: Vec<String>,
    /// The file picker a click opened while the step catches it (`browser_upload`): its field's node.
    pub(crate) chooser: Option<i64>,
    /// Where the browser the server started listens; none for the one on the bot's computer.
    port: Option<u16>,
    /// Values typed in this step that the bot must not read back, and for how long (`browser_login`).
    pub(crate) hide: Vec<(String, Duration)>,
    /// The tab driven, by its DevTools id, and the tabs in the order the bot was shown them (`browser_tabs`).
    pub(crate) target: String,
    pub(crate) tabs: Vec<String>,
}

impl Session {
    fn new(local: Option<(Child, u32)>, ws: Socket, strays: Option<crate::browser_upkeep::Strays>, port: Option<u16>, page: &str) -> Session {
        let target = page.rsplit('/').next().unwrap_or_default().to_owned();
        Session {
            local,
            ws,
            next_id: 0,
            loaded: false,
            step: None,
            broken: false,
            last_used: Instant::now(),
            strays,
            dialog_answer: None,
            dialogs: vec![],
            chooser: None,
            hide: vec![],
            port,
            tabs: vec![target.clone()],
            target,
        }
    }

    /// Gets the tab driven ready: its events told, and on the server a window of the same size whose downloads are
    /// refused (a page that offers a file must not write it on the server's disk); on the computer it is brought in
    /// front, and what it keeps goes to the computer's Downloads folder.
    async fn prepare(&mut self) -> anyhow::Result<()> {
        self.call("Page.enable", json!({})).await?;
        if self.desktop() {
            let _ = self.call("Page.bringToFront", json!({})).await;
            let _ = self.call("Page.setDownloadBehavior", json!({ "behavior": "allow", "downloadPath": "/root/Downloads" })).await;
        } else {
            self.call("Emulation.setDeviceMetricsOverride", json!({ "width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": false })).await?;
            let _ = self.call("Page.setDownloadBehavior", json!({ "behavior": "deny" })).await;
        }
        Ok(())
    }

    /// Drives tab `target` from now on: the connection goes to it, and the old one is dropped (its tab stays open).
    pub(crate) async fn drive(&mut self, app: &App, bot: &str, target: &str) -> anyhow::Result<()> {
        let wire: Box<dyn Wire> = match self.port {
            Some(port) => Box::new(tokio::net::TcpStream::connect(("127.0.0.1", port)).await?),
            None => Box::new(crate::computer::browser_link::pipe(app, bot)?),
        };
        let url = format!("ws://127.0.0.1:{}/devtools/page/{target}", self.port.unwrap_or(crate::computer::browser_link::PORT));
        let (ws, _) = tokio::time::timeout(START, tokio_tungstenite::client_async(url.as_str(), wire)).await.context("The tab did not answer")??;
        // The old connection goes with what it watched; its tab may be closed already, so nothing is asked over it.
        self.step = None;
        let _ = tokio::time::timeout(Duration::from_secs(2), self.ws.close(None)).await;
        self.ws = ws;
        self.loaded = false;
        self.chooser = None;
        self.target = target.to_owned();
        if let Some(strays) = self.strays.as_mut() {
            strays.drive(target);
        }
        self.prepare().await
    }

    /// Keeps a tab the bot opened from the sweep of windows sites open; forgets one closed.
    pub(crate) fn keep_tab(&mut self, target: &str, kept: bool) {
        if let Some(strays) = self.strays.as_mut() {
            strays.keep(target, kept);
        }
    }

    fn note(&mut self, event: &Value) {
        if event["method"] == "Page.loadEventFired" {
            self.loaded = true;
        }
        if event["method"] == "Page.fileChooserOpened" {
            self.chooser = event["params"]["backendNodeId"].as_i64();
        }
        if let Some(step) = &mut self.step {
            step.note(event, Instant::now());
        }
    }

    /// The next message, or none when `end` comes first.
    async fn recv(&mut self, end: Instant) -> anyhow::Result<Option<Value>> {
        loop {
            let next = match tokio::time::timeout_at(end.into(), self.ws.next()).await {
                Err(_) => return Ok(None),
                Ok(n) => n,
            };
            match next {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => {
                    self.broken = true;
                    bail!("The browser closed the connection.");
                }
                Some(Ok(Message::Text(t))) => {
                    let Ok(v) = serde_json::from_str::<Value>(t.as_str()) else { continue };
                    if v.get("id").is_none() {
                        self.note(&v);
                        if v["method"] == "Page.javascriptDialogOpening" {
                            self.answer_dialog(&v["params"]).await?;
                        }
                    }
                    return Ok(Some(v));
                }
                Some(Ok(_)) => {}
            }
        }
    }

    /// Answers a question the page asks at once: while it is open the page runs nothing, and every call waits on it.
    /// A note goes before an alert and a page being left; what asks yes or no is refused, unless the bot armed an
    /// answer first (`browser_dialog`), since a yes may delete or send something.
    async fn answer_dialog(&mut self, params: &Value) -> anyhow::Result<()> {
        let kind = params["type"].as_str().unwrap_or("alert").to_owned();
        let message: String = params["message"].as_str().unwrap_or("").chars().take(500).collect();
        let armed = self.dialog_answer.take();
        let (accept, text) = match armed.clone() {
            Some(answer) => answer,
            None => (matches!(kind.as_str(), "alert" | "beforeunload"), None),
        };
        let mut params = json!({ "accept": accept });
        if let Some(t) = &text {
            params["promptText"] = json!(t);
        }
        self.next_id += 1;
        let msg = json!({ "id": self.next_id, "method": "Page.handleJavaScriptDialog", "params": params }).to_string();
        if self.ws.send(Message::Text(msg.into())).await.is_err() {
            self.broken = true;
            bail!("The browser closed the connection.");
        }
        let how = match (kind.as_str(), accept) {
            ("alert", _) => "it was closed".to_owned(),
            ("beforeunload", _) => "the page was left".to_owned(),
            (_, true) => match &text {
                Some(t) => format!("it was answered yes with {t:?}, as you asked"),
                None => "it was answered yes, as you asked".to_owned(),
            },
            (_, false) if armed.is_some() => "it was answered no, as you asked".to_owned(),
            (_, false) => "it was answered no. To answer yes, call browser_dialog with accept true and take the step again".to_owned(),
        };
        self.dialogs.push(format!("The page asked ({kind}): {message:?} — {how}."));
        Ok(())
    }

    pub(crate) async fn call(&mut self, method: &str, params: Value) -> anyhow::Result<Value> {
        self.next_id += 1;
        let id = self.next_id;
        let msg = json!({ "id": id, "method": method, "params": params }).to_string();
        if self.ws.send(Message::Text(msg.into())).await.is_err() {
            self.broken = true;
            bail!("The browser closed the connection.");
        }
        let end = Instant::now() + CALL;
        loop {
            match self.recv(end).await? {
                None => {
                    self.broken = true;
                    bail!("The browser did not answer {method} in {} seconds.", CALL.as_secs());
                }
                Some(v) if v["id"].as_u64() == Some(id) => {
                    if let Some(e) = v.get("error") {
                        bail!("{method} failed: {}", e["message"].as_str().unwrap_or("unknown error"));
                    }
                    return Ok(v["result"].clone());
                }
                Some(_) => {}
            }
        }
    }

    /// Runs `expression` in the page and gives what it returns as text.
    pub(crate) async fn eval(&mut self, expression: &str) -> anyhow::Result<String> {
        let r = self.call("Runtime.evaluate", json!({ "expression": expression, "returnByValue": true, "awaitPromise": true })).await?;
        if let Some(e) = r.get("exceptionDetails") {
            bail!("The page script failed: {}", e["exception"]["description"].as_str().or(e["text"].as_str()).unwrap_or("error"));
        }
        Ok(match &r["result"]["value"] {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
    }

    /// Reads whatever the page has sent for `span`.
    pub(crate) async fn pump(&mut self, span: Duration) -> anyhow::Result<()> {
        let end = Instant::now() + span;
        while self.recv(end).await?.is_some() {}
        Ok(())
    }

    /// Waits for the page to load; false when it had not within `limit`.
    async fn wait_loaded(&mut self, limit: Duration) -> anyhow::Result<bool> {
        let end = Instant::now() + limit;
        while !self.loaded {
            if self.recv(end).await?.is_none() {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// After a step: waits while the requests it started are open and, when it sent the page elsewhere, until the new
    /// page is shown (`browser_requests`), and for at least `floor`. Pictures go on loading. False when the new page
    /// had not come within `LOAD`.
    pub(crate) async fn settle(&mut self, floor: Duration) -> anyhow::Result<bool> {
        let start = Instant::now();
        let shown = loop {
            let Some(step) = &self.step else { break true };
            let now = Instant::now();
            let wait = step.wait(start, floor, now);
            let limit = match wait {
                Wait::Done => break true,
                Wait::Moving => LOAD,
                Wait::Requests if step.document_open() => LOAD,
                Wait::Requests => BUSY,
            };
            if now >= start + limit {
                break wait != Wait::Moving;
            }
            self.recv((now + LOOK).min(start + limit)).await?;
        };
        self.unwatch().await;
        Ok(shown)
    }

    /// Forgets the events before this moment, after reading the ones already sent, and watches the page's requests
    /// from here on as the step's.
    pub(crate) async fn quiet(&mut self) -> anyhow::Result<()> {
        self.eval("1").await?;
        self.loaded = false;
        let tree = self.call("Page.getFrameTree", json!({})).await?;
        let top = tree["frameTree"]["frame"]["id"].as_str().unwrap_or_default().to_owned();
        self.call("Network.enable", json!({})).await?;
        self.step = Some(StepRequests::new(top, Instant::now()));
        Ok(())
    }

    /// Stops watching requests: a page left open sends nothing between steps.
    async fn unwatch(&mut self) {
        if self.step.take().is_some() {
            let _ = self.call("Network.disable", json!({})).await;
        }
    }

    pub(crate) fn is_broken(&self) -> bool {
        self.broken
    }

    pub(crate) fn desktop(&self) -> bool {
        self.local.is_none()
    }

    fn dead(&mut self) -> bool {
        self.broken || self.local.as_mut().is_some_and(|(child, _)| child.try_wait().ok().flatten().is_some())
    }

    async fn kill(mut self) {
        match self.local.as_mut() {
            Some((child, pid)) => stop(child, *pid).await,
            None => {
                let _ = self.ws.close(None).await;
            }
        }
    }
}

/// Ends the browser and everything it started: they share the process group the browser leads.
async fn stop(child: &mut Child, pid: u32) {
    engine::platform::kill_group(pid);
    let _ = child.kill().await;
    let _ = child.wait().await;
}

// ---- Starting a browser -----------------------------------------------------------------------------------------

fn running_as_root() -> bool {
    std::process::Command::new("id").arg("-u").output().map(|o| String::from_utf8_lossy(&o.stdout).trim() == "0").unwrap_or(false)
}

fn profile_dir(app: &App, bot: &str) -> anyhow::Result<PathBuf> {
    if bot.is_empty() || !bot.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("This bot has no usable id.");
    }
    Ok(app.config.data_dir.join("browsers").join(bot))
}

async fn launch(app: &App, bot: &str) -> anyhow::Result<Session> {
    let binary = find_binary().map_err(|why| anyhow::anyhow!("{}", why.text().render(Locale::En)))?;
    let profile = profile_dir(app, bot)?;
    tokio::fs::create_dir_all(&profile).await?;
    let shell = binary.file_stem().is_some_and(|n| n == "chrome-headless-shell");
    let mut command = Command::new(&binary);
    if !shell {
        command.arg("--headless");
    }
    command.args(["--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-gpu", "--mute-audio", "--hide-scrollbars", "--remote-debugging-port=0"]);
    command.arg(format!("--user-data-dir={}", profile.display()));
    if running_as_root() {
        command.args(["--no-sandbox", "--disable-dev-shm-usage"]);
    }
    command.arg("about:blank");
    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    engine::platform::own_group(command.kill_on_drop(true));
    let mut child = command.spawn().with_context(|| format!("Cannot start {}", binary.display()))?;
    let pid = child.id().context("The browser ended at once.")?;
    let (ws, port, page) = match connect(app, &mut child).await {
        Ok(found) => found,
        Err(e) => {
            stop(&mut child, pid).await;
            return Err(e);
        }
    };
    let strays = app.config.local.then(|| crate::browser_upkeep::Strays::new(port, &page));
    let mut session = Session::new(Some((child, pid)), ws, strays, Some(port), &page);
    match session.prepare().await {
        Ok(()) => Ok(session),
        Err(e) => {
            session.kill().await;
            Err(e)
        }
    }
}

/// Waits for the browser to say where it listens, and connects to its page; gives the port and the page's address too.
async fn connect(app: &App, child: &mut Child) -> anyhow::Result<(Socket, u16, String)> {
    let stderr = child.stderr.take().context("no browser output")?;
    let mut lines = BufReader::new(stderr).lines();
    let mut seen = vec![];
    let announced = tokio::time::timeout(START, async {
        while let Some(line) = lines.next_line().await? {
            if let Some(at) = line.find("DevTools listening on ") {
                return anyhow::Ok(Some(line[at + "DevTools listening on ".len()..].trim().to_owned()));
            }
            if seen.len() < 5 {
                seen.push(line);
            }
        }
        anyhow::Ok(None)
    })
    .await;
    // What the browser writes after that is read and dropped, so a full pipe never stops it.
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    let endpoint = match announced {
        Ok(Ok(Some(url))) => url,
        Ok(Ok(None)) => bail!("The browser ended before it was ready: {}", seen.join(" | ")),
        Ok(Err(e)) => bail!("Cannot read the browser's output: {e}"),
        Err(_) => bail!("The browser was not ready in {} seconds: {}", START.as_secs(), seen.join(" | ")),
    };
    let port = url::Url::parse(&endpoint).ok().and_then(|u| u.port()).context("The browser gave no port")?;
    let targets: Value = app.http.get(format!("http://127.0.0.1:{port}/json/list")).send().await?.json().await?;
    let page = targets.as_array().and_then(|t| t.iter().find(|t| t["type"] == "page")).and_then(|t| t["webSocketDebuggerUrl"].as_str()).context("The browser has no page")?.to_owned();
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
    let (ws, _) = tokio::time::timeout(START, tokio_tungstenite::client_async(page.as_str(), Box::new(tcp) as Box<dyn Wire>)).await.context("The page did not answer")??;
    Ok((ws, port, page))
}

/// Connects to the Chrome on the bot's computer. Its window is the person's to size; files it is asked to keep go to
/// the computer's Downloads folder, where the bot reaches them with its computer tools.
async fn launch_desktop(app: &App, bot: &str) -> anyhow::Result<Session> {
    let (url, pipe) = crate::computer::browser_link::open(app, bot).await?;
    let (ws, _) = tokio::time::timeout(START, tokio_tungstenite::client_async(url.as_str(), Box::new(pipe) as Box<dyn Wire>)).await.context("The browser's page did not answer")??;
    let mut session = Session::new(None, ws, None, None, &url);
    match session.prepare().await {
        Ok(()) => Ok(session),
        Err(e) => {
            session.kill().await;
            Err(e)
        }
    }
}

// ---- Browsers of the bots ---------------------------------------------------------------------------------------

#[derive(Default)]
struct Slot {
    session: Option<Session>,
    /// What the bot typed from the vault and must not read back, till when: kept here rather than with the session,
    /// since the page that shows it may outlive the session (the computer's browser does).
    hidden: Vec<(String, Instant)>,
}

/// What stands for a hidden value in what the bot is told.
const HIDDEN: &str = "••••••";

/// The browsers running now, one per bot at most.
#[derive(Default)]
pub struct Browsers {
    slots: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
}

impl Browsers {
    async fn slot(&self, bot: &str) -> Arc<Mutex<Slot>> {
        self.slots.lock().await.entry(bot.to_owned()).or_default().clone()
    }

    /// The values the bot must not read back now.
    pub(crate) async fn hidden(&self, bot: &str) -> Vec<String> {
        let slot = self.slots.lock().await.get(bot).cloned();
        match slot {
            Some(slot) => {
                let mut slot = slot.lock().await;
                let now = Instant::now();
                slot.hidden.retain(|(_, until)| *until > now);
                slot.hidden.iter().map(|(v, _)| v.clone()).collect()
            }
            None => vec![],
        }
    }

    /// Closes the bot's browser, if it has one running.
    pub async fn close(&self, bot: &str) {
        let slot = self.slots.lock().await.get(bot).cloned();
        if let Some(slot) = slot
            && let Some(session) = slot.lock().await.session.take()
        {
            session.kill().await;
        }
    }

    /// Closes the browsers nobody has used for `idle`.
    pub async fn close_idle(&self, idle: Duration) {
        let slots: Vec<_> = self.slots.lock().await.values().cloned().collect();
        for slot in slots {
            // One in use now is not idle.
            let Ok(mut slot) = slot.try_lock() else { continue };
            if slot.session.as_ref().is_some_and(|s| s.last_used.elapsed() >= idle)
                && let Some(session) = slot.session.take()
            {
                session.kill().await;
            }
        }
    }

    /// Closes every browser.
    pub async fn close_all(&self) {
        let slots: Vec<_> = self.slots.lock().await.drain().map(|(_, s)| s).collect();
        for slot in slots {
            if let Some(session) = slot.lock().await.session.take() {
                session.kill().await;
            }
        }
    }

    /// The process ids of the browsers running now.
    pub async fn pids(&self) -> Vec<u32> {
        let slots: Vec<_> = self.slots.lock().await.values().cloned().collect();
        let mut out = vec![];
        for slot in slots {
            if let Some((_, pid)) = slot.lock().await.session.as_ref().and_then(|s| s.local.as_ref()) {
                out.push(*pid);
            }
        }
        out
    }
}

/// Closes browsers that sat unused, once in a while, until the server stops.
pub fn spawn_reaper(app: Arc<App>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut stopping = app.stopping.subscribe();
        loop {
            let stop = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(30)) => false,
                _ = stopping.wait_for(|s| *s) => true,
            };
            if stop {
                return;
            }
            app.browsers.close_idle(crate::browser_upkeep::idle(&app).await).await;
        }
    })
}

/// Runs `work` on the bot's page, starting the browser first when it has none or it has died.
pub(crate) async fn with_page<T>(app: &App, bot: &str, work: impl AsyncFnOnce(&mut Session) -> anyhow::Result<T>) -> anyhow::Result<T> {
    let desktop = crate::computer::browser_link::on_desktop(app, bot).await;
    // On the computer the owner sees the bot at work, and the computer is not put to sleep under it.
    let _busy = desktop.then(|| app.computers.hold(app, bot));
    let slot = app.browsers.slot(bot).await;
    let mut slot = slot.lock().await;
    // A session on a computer that went to sleep since is gone with it, though nothing has failed on it yet.
    let dead = slot.session.as_mut().is_some_and(|s| s.dead() || s.desktop() != desktop || (s.desktop() && !app.computers.is_running(bot)));
    if dead && let Some(session) = slot.session.take() {
        session.kill().await;
    }
    if slot.session.is_none() {
        slot.session = Some(if desktop { launch_desktop(app, bot).await? } else { launch(app, bot).await? });
    }
    let session = slot.session.as_mut().expect("just started");
    session.last_used = Instant::now();
    let done = work(session).await;
    let now = Instant::now();
    let typed: Vec<_> = session.hide.drain(..).map(|(v, span)| (v, now + span)).collect();
    // A step that failed part way still stops watching the page's requests.
    session.unwatch().await;
    if let Some(strays) = session.strays.as_mut() {
        strays.sweep(&app.http).await;
    }
    session.last_used = Instant::now();
    slot.hidden.retain(|(_, until)| *until > now);
    slot.hidden.extend(typed);
    let session = slot.session.as_mut().expect("still there");
    if session.broken
        && let Some(dead) = slot.session.take()
    {
        dead.kill().await;
        return done.map_err(|e| e.context("The browser stopped working and was closed; the next browser call starts a new one"));
    }
    done
}

// ---- The tools ----------------------------------------------------------------------------------------------------

const OPEN: &str = "Open an http or https address in your browser and wait for it to load. Returns the page's title, \
                    final address, its visible text and a numbered list of what can be clicked or typed into. Your \
                    browser keeps its logins between uses.";

/// On the desktop app's own server, where `web_fetch` reads pages for next to nothing and a browser takes hundreds of
/// megabytes of the person's computer.
const OPEN_LOCAL: &str = "Open an http or https address in your browser and wait for it to load. Returns the page's \
                          title, final address, its visible text and a numbered list of what can be clicked or typed \
                          into. Your browser keeps its logins between uses. The browser is heavy on the person's \
                          computer: to only read a page, look something up or follow links, use web_fetch instead, and \
                          open the browser when you must sign in, click or fill in a form, or when web_fetch says the \
                          page needs it.";

/// The browser's tools; `local` is the desktop app's own server (`Config::local`).
pub fn tools(local: bool) -> Vec<Tool> {
    let n = json!({ "type": "integer", "minimum": 1, "description": "The element's number from the last browser_read or browser_open." });
    vec![
        Tool {
            name: "browser_open",
            description: if local { OPEN_LOCAL } else { OPEN },
            input_schema: json!({
                "type": "object",
                "properties": { "url": { "type": "string", "description": "The full address, starting with http:// or https://." } },
                "required": ["url"]
            }),
        },
        Tool {
            name: "browser_read",
            description: "Read the page open in your browser again: title, address, visible text and the numbered list of links, \
                          buttons and fields. The numbers hold until the next browser_read or browser_open.",
            input_schema: json!({ "type": "object", "properties": {} }),
        },
        Tool {
            name: "browser_click",
            description: "Click an element of the page by its number. Returns the page afterwards, with new numbers.",
            input_schema: json!({ "type": "object", "properties": { "n": n.clone() }, "required": ["n"] }),
        },
        Tool {
            name: "browser_type",
            description: "Write text into a field by its number, replacing what is there (for a select, give the option's text). \
                          With submit true it then presses Enter. Returns the page afterwards, with new numbers.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "n": n,
                    "text": { "type": "string" },
                    "submit": { "type": "boolean", "description": "Press Enter after writing (false)." }
                },
                "required": ["n", "text"]
            }),
        },
        Tool {
            name: "browser_back",
            description: "Go back one page in your browser. Returns the page, with new numbers.",
            input_schema: json!({ "type": "object", "properties": {} }),
        },
        Tool {
            name: "browser_screenshot",
            description: "Take a picture of the page as it looks now and show it in the chat as a file.",
            input_schema: json!({ "type": "object", "properties": {} }),
        },
    ]
    .into_iter()
    .chain(crate::browser_steps::tools())
    .chain(crate::browser_tabs::tools())
    .chain(crate::browser_login::tools())
    .collect()
}

pub fn is_tool(name: &str) -> bool {
    name.starts_with("browser_") && tools(false).iter().any(|t| t.name == name)
}

/// Whether the bot has a browser: one of its own on the server, or the one on its computer's desktop.
pub async fn enabled(app: &App, bot: &str) -> bool {
    app.hub
        .bot(bot)
        .await
        .ok()
        .flatten()
        .is_some_and(|(_, b)| b.browser == Some(true) || (b.computer == Some(true) && crate::computer::screen_tools::desktop_wanted(&b)))
}

pub async fn call(app: &App, caller: &Caller, name: &str, args: &Value) -> anyhow::Result<String> {
    let done = run(app, caller, name, args).await;
    let hidden = app.browsers.hidden(&caller.bot).await;
    match done {
        Ok(text) => Ok(mask(text, &hidden)),
        Err(e) if hidden.is_empty() => Err(e),
        Err(e) => Err(anyhow::anyhow!("{}", mask(format!("{e:#}"), &hidden))),
    }
}

/// `text` with every value the bot must not read put out of sight.
fn mask(mut text: String, hidden: &[String]) -> String {
    for value in hidden.iter().filter(|v| v.chars().count() >= 4) {
        if text.contains(value.as_str()) {
            text = text.replace(value.as_str(), HIDDEN);
        }
    }
    text
}

async fn run(app: &App, caller: &Caller, name: &str, args: &Value) -> anyhow::Result<String> {
    if !enabled(app, &caller.bot).await {
        bail!("This bot has no browser; its owner can turn one on in the bot's page.");
    }
    let bot = caller.bot.as_str();
    // While the person has the computer, the bot waits; a step chosen on the page before is not taken on what may be
    // another page now, and the bot reads the page afresh instead.
    if crate::computer::browser_link::on_desktop(app, bot).await && app.computers.wait_hand_back(app, bot).await? {
        let now = with_page(app, bot, async |s| page(s, true).await).await?;
        let skipped = if name == "browser_read" { "" } else { " Your step was not taken, since the page may have changed; here it is as it is now." };
        return Ok(format!("The person had control of your computer and has handed it back.{skipped}\n\n{now}"));
    }
    match name {
        "browser_open" => {
            let url = check_url(args["url"].as_str().context("url is needed")?)?;
            with_page(app, bot, async |s| {
                s.quiet().await?;
                let r = s.call("Page.navigate", json!({ "url": url })).await?;
                if let Some(e) = r["errorText"].as_str() {
                    // The browser swaps in its error page; let it settle so the next call finds a page.
                    s.wait_loaded(Duration::from_secs(5)).await?;
                    bail!("The page could not be opened: {e}");
                }
                let shown = s.settle(Duration::ZERO).await?;
                page(s, shown).await
            })
            .await
        }
        "browser_read" => with_page(app, bot, async |s| page(s, true).await).await,
        "browser_click" => {
            let n = args["n"].as_u64().context("n is needed")?;
            with_page(app, bot, async |s| {
                let at = locate(s, n).await?;
                s.quiet().await?;
                click(s, n, at).await?;
                let loaded = s.settle(REACT).await?;
                page(s, loaded).await
            })
            .await
        }
        "browser_type" => {
            let n = args["n"].as_u64().context("n is needed")?;
            let text = args["text"].as_str().context("text is needed")?.to_owned();
            let submit = args["submit"].as_bool().unwrap_or(false);
            with_page(app, bot, async |s| {
                let ready = prepare_field(s, n, &text).await?;
                s.quiet().await?;
                if ready {
                    s.call("Input.insertText", json!({ "text": text })).await?;
                }
                if submit {
                    let key = |kind: &str| json!({ "type": kind, "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13, "text": "\r", "unmodifiedText": "\r" });
                    s.call("Input.dispatchKeyEvent", key("keyDown")).await?;
                    s.call("Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13 })).await?;
                }
                let loaded = s.settle(REACT).await?;
                page(s, loaded).await
            })
            .await
        }
        "browser_back" => {
            with_page(app, bot, async |s| {
                let h = s.call("Page.getNavigationHistory", json!({})).await?;
                let at = h["currentIndex"].as_i64().unwrap_or(0);
                let Some(entry) = (at > 0).then(|| h["entries"][(at - 1) as usize]["id"].as_i64()).flatten() else {
                    bail!("There is no earlier page.");
                };
                s.quiet().await?;
                s.call("Page.navigateToHistoryEntry", json!({ "entryId": entry })).await?;
                // Going back starts at once, with nothing on a timer to give time to.
                let loaded = s.settle(Duration::ZERO).await?;
                page(s, loaded).await
            })
            .await
        }
        "browser_screenshot" => {
            let hidden = app.browsers.hidden(bot).await;
            let png = with_page(app, bot, async |s| {
                if shows_hidden(s, &hidden).await? {
                    bail!("The page shows something typed from the vault in plain view, so no picture is taken of it; read the page instead.");
                }
                let _ = s.call("Page.bringToFront", json!({})).await;
                let r = s.call("Page.captureScreenshot", json!({ "format": "png" })).await?;
                let data = r["data"].as_str().context("The browser sent no picture.")?;
                use base64::Engine;
                Ok(base64::engine::general_purpose::STANDARD.decode(data)?)
            })
            .await?;
            show_screenshot(app, caller, png).await
        }
        other => crate::browser_steps::call(app, caller, other, args).await,
    }
}

/// Brings element `n` into view and gives the middle of it, where a press lands; none for one drawn without a size,
/// which is pressed by its script instead. A link is kept to this tab.
pub(crate) async fn locate(s: &mut Session, n: u64) -> anyhow::Result<Option<(f64, f64)>> {
    let found = s.eval(&script(&format!("const e = find({n}); if (!e) return ''; e.scrollIntoView({{ block: 'center', inline: 'center' }}); if (e.tagName === 'A') e.removeAttribute('target'); const r = e.getBoundingClientRect(); return JSON.stringify({{ x: r.left + r.width / 2, y: r.top + r.height / 2, empty: r.width === 0 || r.height === 0 }});"))).await?;
    if found.is_empty() {
        bail!("{}", gone(n));
    }
    let at: Value = serde_json::from_str(&found)?;
    Ok((at["empty"] != true).then(|| (at["x"].as_f64().unwrap_or(0.0), at["y"].as_f64().unwrap_or(0.0))))
}

/// Presses element `n` where [`locate`] found it, as a person's mouse would.
pub(crate) async fn click(s: &mut Session, n: u64, at: Option<(f64, f64)>) -> anyhow::Result<()> {
    let Some((x, y)) = at else {
        s.eval(&script(&format!("find({n}).click();"))).await?;
        return Ok(());
    };
    s.call("Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y })).await?;
    s.call("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 })).await?;
    s.call("Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 })).await?;
    Ok(())
}

/// Gets field `n` ready to be written in: in view, focused, what it holds selected. A select is set to the option
/// like `text` here; true when the words are still to be typed.
pub(crate) async fn prepare_field(s: &mut Session, n: u64, text: &str) -> anyhow::Result<bool> {
    let quoted = serde_json::to_string(text)?;
    let prepared = s.eval(&script(&format!("const e = find({n}); if (!e) return 'gone'; e.scrollIntoView({{ block: 'center', inline: 'center' }}); e.focus(); const t = {quoted};
        if (e.tagName === 'SELECT') {{ const o = [...e.options].find(o => o.text.trim() === t || o.value === t) || [...e.options].find(o => o.text.toLowerCase().includes(t.toLowerCase())); if (!o) return 'nooption'; e.value = o.value; e.dispatchEvent(new Event('input', {{ bubbles: true }})); e.dispatchEvent(new Event('change', {{ bubbles: true }})); return 'done'; }}
        if (e.type === 'checkbox' || e.type === 'radio' || e.type === 'button' || e.type === 'submit') return 'notfield';
        if (typeof e.select === 'function') e.select(); else if (e.isContentEditable) document.execCommand('selectAll');
        return 'ready';"))).await?;
    match prepared.as_str() {
        "gone" => bail!("{}", gone(n)),
        "nooption" => bail!("Element {n} has no option like {text:?}."),
        "notfield" => bail!("Element {n} is not a field to write in; use browser_click."),
        _ => {}
    }
    Ok(prepared == "ready")
}

pub(crate) fn gone(n: u64) -> String {
    format!("Element {n} is not on the page any more; call browser_read for the current numbers.")
}

/// Whether the page shows a hidden value where a picture would catch it: in its text or in a field that does not
/// cover what it holds. The values are compared here, so they never go into the page.
async fn shows_hidden(s: &mut Session, hidden: &[String]) -> anyhow::Result<bool> {
    if hidden.is_empty() {
        return Ok(false);
    }
    let shown = s.eval("JSON.stringify([document.body ? document.body.innerText : '', ...[...document.querySelectorAll('input, textarea')].filter(e => e.type !== 'password').map(e => e.value)])").await?;
    let shown: Vec<String> = serde_json::from_str(&shown).unwrap_or_default();
    Ok(hidden.iter().any(|v| shown.iter().any(|t| t.contains(v.as_str()))))
}

/// Saves the picture as a file of the person's and puts it in the chat as a message of the bot's.
async fn show_screenshot(app: &App, caller: &Caller, png: Vec<u8>) -> anyhow::Result<String> {
    let name = format!("screenshot-{}.png", jiff::Timestamp::now().strftime("%Y%m%d-%H%M%S"));
    let body = axum::body::Body::from(png);
    let info = match crate::files::save(app, &caller.person, &name, Some("image/png"), body).await {
        Ok(i) => i,
        Err(crate::files::Refused::TooLarge) => bail!("The picture is too large to keep."),
        Err(crate::files::Refused::BadName) => bail!("The picture could not be named."),
        Err(crate::files::Refused::Other(e)) => return Err(e),
    };
    let (_, bot) = app.hub.bot(&caller.bot).await?.context("this bot is gone")?;
    app.hub.add_bot_file(&caller.chat, &bot, &info).await?;
    Ok(format!("Screenshot taken and shown in the chat as the file {} ({} bytes).", info.name, info.size))
}

// ---- Reading the page ---------------------------------------------------------------------------------------------

/// A script that runs in the page with `find(n)` at hand: the element the last read gave that number. It is a
/// function of its own, since what a script declares at the top level stays for the next.
pub(crate) fn script(body: &str) -> String {
    format!("(() => {{ const find = n => document.querySelector('[data-orb-n=\"' + n + '\"]'); {body} }})()")
}

/// Numbers what can be clicked or typed into (with a `data-orb-n` mark, which stays only until the next read) and
/// gives the title, address and visible text with them as JSON.
const READ: &str = r#"(() => {
  document.querySelectorAll('[data-orb-n]').forEach(e => e.removeAttribute('data-orb-n'));
  const clean = (t, max = 120) => (t || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const shown = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const selector = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=""], [contenteditable=true]';
  // On a page with more than MAX, the ones nearest the part in view are numbered, so scrolling brings others.
  let found = [...document.querySelectorAll(selector)].filter(shown);
  if (found.length > MAX) {
    const away = e => { const r = e.getBoundingClientRect(); return r.bottom < 0 ? -r.bottom : r.top > innerHeight ? r.top - innerHeight : 0; };
    const near = new Set(found.map(e => [e, away(e)]).sort((a, b) => a[1] - b[1]).slice(0, MAX).map(p => p[0]));
    found = found.filter(e => near.has(e));
  }
  const elements = [];
  for (const e of found) {
    const tag = e.tagName.toLowerCase();
    const type = tag === 'input' ? (e.type || 'text') : '';
    const labelled = e.labels && e.labels[0] ? clean(e.labels[0].innerText) : '';
    const image = e.querySelector && e.querySelector('img[alt]');
    const textual = ['button', 'submit', 'reset'].includes(type);
    const label = clean(e.getAttribute('aria-label')) || labelled || (tag === 'input' || tag === 'textarea' || tag === 'select' ? '' : clean(e.innerText)) || (textual ? clean(e.value) : '') || clean(e.title) || (image ? clean(image.alt) : '');
    const item = { n: elements.length + 1, tag, type, label };
    if (e.placeholder) item.placeholder = clean(e.placeholder);
    if (tag === 'input' && !textual && type !== 'password' && type !== 'checkbox' && type !== 'radio' && e.value) item.value = clean(e.value, 200);
    if (tag === 'textarea' && e.value) item.value = clean(e.value, 200);
    if (type === 'checkbox' || type === 'radio') item.checked = e.checked;
    if (tag === 'a') item.href = e.href;
    if (tag === 'select') { item.options = [...e.options].slice(0, 30).map(o => clean(o.text, 60)); item.selected = e.selectedIndex >= 0 ? clean(e.options[e.selectedIndex].text, 60) : ''; }
    if (e.disabled) item.disabled = true;
    e.setAttribute('data-orb-n', item.n);
    elements.push(item);
  }
  const text = document.body ? document.body.innerText : '';
  return JSON.stringify({ title: document.title, url: location.href, text, elements });
})()"#;

pub(crate) async fn page(s: &mut Session, loaded: bool) -> anyhow::Result<String> {
    let mut read = read_page(s).await?;
    let mut checked = s.eval(crate::browser_check::DETECT).await? == "true";
    // A check that clears by itself is given a few seconds before anyone is asked.
    if checked && crate::browser_check::clears_by_itself(read["title"].as_str().unwrap_or("")) {
        let end = Instant::now() + crate::browser_check::SELF_CLEARING;
        while checked && Instant::now() < end {
            s.pump(Duration::from_secs(1)).await?;
            checked = s.eval(crate::browser_check::DETECT).await? == "true";
        }
        read = read_page(s).await?;
    }
    let mut out = render(&read);
    if !s.dialogs.is_empty() {
        out = format!("{}\n\n{out}", std::mem::take(&mut s.dialogs).join("\n"));
    }
    if !loaded {
        out.push_str(&format!("\n(The page was still loading after {} seconds; this is what it had by then.)", LOAD.as_secs()));
    }
    if checked {
        out.push_str(crate::browser_check::note(s.desktop()));
    }
    Ok(out)
}

async fn read_page(s: &mut Session) -> anyhow::Result<Value> {
    let raw = s.eval(&READ.replace("MAX", &ELEMENTS_MAX.to_string())).await?;
    serde_json::from_str(&raw).context("The page could not be read.")
}

fn render(read: &Value) -> String {
    let text = read["text"].as_str().unwrap_or("");
    let text: String = text.lines().map(str::trim_end).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
    let cut = text.chars().count() > TEXT_MAX;
    let text: String = text.chars().take(TEXT_MAX).collect();
    let mut out = format!("Title: {}\nURL: {}\n\nPage text:\n{}{}\n\nInteractive elements:", read["title"].as_str().unwrap_or(""), read["url"].as_str().unwrap_or(""), text, if cut { "\n[cut]" } else { "" });
    let list = read["elements"].as_array().cloned().unwrap_or_default();
    if list.is_empty() {
        out.push_str("\n(none)");
    }
    for e in &list {
        let (n, tag, kind, label) = (e["n"].as_u64().unwrap_or(0), e["tag"].as_str().unwrap_or(""), e["type"].as_str().unwrap_or(""), e["label"].as_str().unwrap_or(""));
        let what = match (tag, kind) {
            ("a", _) => "link".to_owned(),
            ("input", k) => format!("input ({k})"),
            (t, _) => t.to_owned(),
        };
        out.push_str(&format!("\n[{n}] {what}"));
        if !label.is_empty() {
            out.push_str(&format!(" \"{label}\""));
        }
        if let Some(p) = e["placeholder"].as_str() {
            out.push_str(&format!(" placeholder=\"{p}\""));
        }
        if let Some(v) = e["value"].as_str() {
            out.push_str(&format!(" value=\"{v}\""));
        }
        if let Some(c) = e["checked"].as_bool() {
            out.push_str(if c { " checked" } else { " unchecked" });
        }
        if let Some(options) = e["options"].as_array() {
            let all: Vec<&str> = options.iter().filter_map(|o| o.as_str()).collect();
            out.push_str(&format!(" options: {}", all.join(" | ")));
            if let Some(sel) = e["selected"].as_str() {
                out.push_str(&format!(" (selected: {sel})"));
            }
        }
        if e["disabled"] == true {
            out.push_str(" disabled");
        }
        if let Some(h) = e["href"].as_str() {
            out.push_str(&format!(" -> {h}"));
        }
    }
    out
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::ffi::OsString;

    fn executable(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn only_web_addresses_are_opened() {
        assert_eq!(check_url(" https://example.com/a?b=1 ").unwrap(), "https://example.com/a?b=1");
        assert_eq!(check_url("about:blank").unwrap(), "about:blank");
        for bad in ["file:///etc/passwd", "chrome://settings", "data:text/html,hi", "javascript:alert(1)", "about:config", "ftp://x.test/a", "example.com", "http://"] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_program_inside_an_app_bundle_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("Google Chrome.app/Contents/MacOS/Google Chrome");
        executable(&app);
        assert_eq!(find_in(Some(app.clone().into()), None, None), Err(Unavailable::InsideApp(app.clone())));
        // On PATH it is skipped, and said so when nothing else is there.
        let bin = dir.path().join("Google Chrome.app/Contents/MacOS");
        std::fs::copy(&app, bin.join("chromium")).unwrap();
        let path = std::env::join_paths([&bin]).unwrap();
        assert_eq!(find_in(None, Some(path), None), Err(Unavailable::InsideApp(bin.join("chromium"))));
        // A link out of a plain folder into the bundle is no way round.
        let plain = dir.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        std::os::unix::fs::symlink(&app, plain.join("chromium")).unwrap();
        let path = std::env::join_paths([&plain]).unwrap();
        assert!(matches!(find_in(None, Some(path), None), Err(Unavailable::InsideApp(_))));
        assert!(matches!(find_in(Some(OsString::from("/nonexistent/chrome")), None, None), Err(Unavailable::Missing(_))));
    }

    #[test]
    fn the_first_usual_name_on_path_wins_and_the_playwright_cache_is_the_last_resort() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        executable(&a.join("google-chrome"));
        executable(&b.join("chromium"));
        let path = std::env::join_paths([&a, &b]).unwrap();
        assert_eq!(find_in(None, Some(path), None), Ok(b.join("chromium")), "the list's order decides, not the folders'");

        let home = dir.path().join("home");
        for build in ["1100", "1200"] {
            executable(&home.join(format!("Library/Caches/ms-playwright/chromium_headless_shell-{build}/chrome-headless-shell-mac-arm64/chrome-headless-shell")));
        }
        executable(&home.join("Library/Caches/ms-playwright/chromium-1300/chrome-mac/Chromium.app/Contents/MacOS/Chromium"));
        let found = find_in(None, Some("/nonexistent".into()), Some(home.clone())).unwrap();
        assert!(found.to_string_lossy().contains("chromium_headless_shell-1200"), "{found:?}");
        assert_eq!(find_in(None, None, None), Err(Unavailable::NotFound));
    }

    #[test]
    fn the_page_is_told_as_text() {
        let read = json!({
            "title": "Hello", "url": "http://x.test/", "text": "Welcome\n\n\nSecond line  ",
            "elements": [
                { "n": 1, "tag": "a", "type": "", "label": "More", "href": "http://x.test/more" },
                { "n": 2, "tag": "input", "type": "text", "label": "Name", "placeholder": "Your name", "value": "Ada" },
                { "n": 3, "tag": "select", "type": "", "label": "Size", "options": ["S", "L"], "selected": "S" },
                { "n": 4, "tag": "button", "type": "", "label": "Send", "disabled": true }
            ]
        });
        assert_eq!(
            render(&read),
            "Title: Hello\nURL: http://x.test/\n\nPage text:\nWelcome\nSecond line\n\nInteractive elements:\n[1] link \"More\" -> http://x.test/more\n[2] input (text) \"Name\" placeholder=\"Your name\" value=\"Ada\"\n[3] select \"Size\" options: S | L (selected: S)\n[4] button \"Send\" disabled"
        );
    }
}
