//! A bot looks at its page before the person does: the page is opened in a browser of its own on the server, at the
//! same address the person's app opens, so its scripts read the bot's tables as they will for the person. The bot gets
//! a picture of the page and, in words, what went wrong on the way: script errors, what the page's policy blocked,
//! requests that failed, content wider than the window, and the page's height. A page that throws on load or draws
//! nothing is then fixed before it is shown, not after the person reports a blank screen.
//!
//! Each look starts a headless browser with an empty profile and ends it afterwards, one look at a time on the server.
//! The page runs under the policy it always has (its own server and the library hosts only), and the browser opens no
//! window the page asks for, so a page cannot use the look to reach anything else from the server.

use crate::App;
use anyhow::{Context, bail};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

/// The longest a look waits for the browser to start and for the page to load.
const START: Duration = Duration::from_secs(20);
const LOAD: Duration = Duration::from_secs(15);
/// How long the page is given after it loaded to read its tables and draw, and the most it is given while requests
/// are still out.
const SETTLE: Duration = Duration::from_millis(1500);
const SETTLE_MAX: Duration = Duration::from_secs(6);
/// The tallest part of the page pictured, in CSS pixels.
const PICTURE_MAX: u32 = 2400;
/// The most problems told of each kind.
const TOLD_MAX: usize = 12;

/// The window a page is looked at in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Window {
    /// The app's pane on a computer.
    Desktop,
    /// A phone held upright.
    Phone,
}

impl Window {
    pub fn of(given: Option<&str>) -> anyhow::Result<Window> {
        match given.map(str::trim).unwrap_or("desktop") {
            "" | "desktop" => Ok(Window::Desktop),
            "phone" => Ok(Window::Phone),
            other => bail!("{other:?} is not a window; use desktop or phone."),
        }
    }

    fn metrics(self) -> Value {
        match self {
            Window::Desktop => json!({ "width": 1100, "height": 800, "deviceScaleFactor": 1, "mobile": false }),
            Window::Phone => json!({ "width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": true }),
        }
    }
}

/// What a look saw.
#[derive(Debug, Default)]
pub struct Look {
    pub png: Vec<u8>,
    /// Script errors, and errors the browser met (blocked loads among them).
    pub errors: Vec<String>,
    /// Requests that failed or were answered with an error.
    pub failed: Vec<String>,
    /// The page's height and width, and the window's width, in CSS pixels.
    pub height: u64,
    pub width: u64,
    pub window: u64,
    /// Elements that reach past the window's right edge.
    pub wide: Vec<String>,
    /// How many characters of text the page shows.
    pub text: u64,
    /// Looked at as on a phone, with no viewport tag: the phone lays it out as a desktop page and shrinks it.
    pub shrunk: bool,
}

impl Look {
    /// What the bot is told beside the picture.
    pub fn told(&self) -> String {
        let mut out = vec![format!("The page is {} px tall in a window {} px wide; it shows {} characters of text.", self.height, self.window, self.text)];
        if self.height > u64::from(PICTURE_MAX) {
            out.push(format!("The picture shows its top {PICTURE_MAX} px."));
        }
        if self.shrunk {
            out.push(
                "It has no viewport tag, so a phone lays it out as a desktop page and shrinks it to fit: put \
                 <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> in its <head>."
                    .into(),
            );
        }
        if self.text == 0 {
            out.push("It shows no text at all: it may have failed before drawing.".into());
        }
        if self.width > self.window + 1 {
            let what = if self.wide.is_empty() { String::new() } else { format!(" Reaching past the edge: {}.", self.wide.join(", ")) };
            out.push(format!("It is {} px wide, wider than the window, so it scrolls sideways.{what}", self.width));
        }
        if self.errors.is_empty() && self.failed.is_empty() {
            out.push("No script errors and no failed requests.".into());
        }
        if !self.errors.is_empty() {
            out.push(format!("Errors:\n- {}", self.errors.join("\n- ")));
        }
        if !self.failed.is_empty() {
            out.push(format!("Failed requests:\n- {}", self.failed.join("\n- ")));
        }
        out.join("\n")
    }
}

/// One look at a time on the server: each starts a browser.
static ONE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Opens `url` in a browser of its own and looks at it.
/// `offset` is the lines the server puts before the page's own, taken off the lines errors are told at.
pub async fn look(app: &App, url: &str, window: Window, dark: bool, offset: u64) -> anyhow::Result<Look> {
    let _turn = tokio::time::timeout(Duration::from_secs(60), ONE.acquire()).await.context("Another page is being looked at; try again in a minute.")??;
    let binary = crate::browser::find_binary().map_err(|why| anyhow::anyhow!("No browser on this server to look with: {}", why.text().render(i18n::Locale::En)))?;
    let profile = app.config.data_dir.join("browsers").join(format!("look-{}", crate::new_id()));
    tokio::fs::create_dir_all(&profile).await?;
    let done = run(&binary, &profile, url, window, dark, offset).await;
    let _ = tokio::fs::remove_dir_all(&profile).await;
    done
}

async fn run(binary: &std::path::Path, profile: &std::path::Path, url: &str, window: Window, dark: bool, offset: u64) -> anyhow::Result<Look> {
    let mut command = Command::new(binary);
    if binary.file_stem().is_none_or(|n| n != "chrome-headless-shell") {
        command.arg("--headless");
    }
    command.args([
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--mute-audio",
        "--hide-scrollbars",
        "--remote-debugging-port=0",
        // A page that opens a window gets none: what it would load there is nothing the bot should see from here.
        "--block-new-web-contents",
    ]);
    if !crate::browser::keeps_sandbox() {
        command.args(["--no-sandbox", "--disable-dev-shm-usage"]);
    }
    command.arg(format!("--user-data-dir={}", profile.display()));
    command.arg("about:blank");
    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    engine::platform::own_group(command.kill_on_drop(true));
    let mut child = command.spawn().with_context(|| format!("Cannot start {}", binary.display()))?;
    let pid = child.id().context("The browser ended at once.")?;
    let looked = async {
        let stderr = child.stderr.take().context("no browser output")?;
        let mut lines = BufReader::new(stderr).lines();
        let endpoint = tokio::time::timeout(START, async {
            while let Some(line) = lines.next_line().await? {
                if let Some(at) = line.find("DevTools listening on ") {
                    return anyhow::Ok(line[at + "DevTools listening on ".len()..].trim().to_owned());
                }
            }
            bail!("The browser ended before it was ready.")
        })
        .await
        .context("The browser was not ready in time.")??;
        tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
        let port = url::Url::parse(&endpoint).ok().and_then(|u| u.port()).context("The browser gave no port")?;
        let targets: Value = reqwest::get(format!("http://127.0.0.1:{port}/json/list")).await?.json().await?;
        let page = targets.as_array().and_then(|t| t.iter().find(|t| t["type"] == "page")).and_then(|t| t["webSocketDebuggerUrl"].as_str()).context("The browser has no page")?.to_owned();
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        let (ws, _) = tokio::time::timeout(START, tokio_tungstenite::client_async(page.as_str(), tcp)).await.context("The page did not answer")??;
        let mut cdp = Cdp { ws, next: 0, events: vec![] };
        visit(&mut cdp, url, window, dark, offset).await
    }
    .await;
    engine::platform::kill_group(pid);
    let _ = child.kill().await;
    let _ = child.wait().await;
    looked
}

struct Cdp {
    ws: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    next: u64,
    /// Events read while waiting for answers, in order.
    events: Vec<Value>,
}

impl Cdp {
    async fn call(&mut self, method: &str, params: Value) -> anyhow::Result<Value> {
        self.next += 1;
        let id = self.next;
        self.ws.send(Message::Text(json!({ "id": id, "method": method, "params": params }).to_string().into())).await?;
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let Some(msg) = self.read(end).await? else { bail!("The browser did not answer {method}.") };
            if msg.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(e) = msg.get("error") {
                    bail!("{method}: {}", e["message"].as_str().unwrap_or("failed"));
                }
                return Ok(msg.get("result").cloned().unwrap_or_default());
            }
            if msg.get("method").is_some() {
                self.events.push(msg);
            }
        }
    }

    /// The next message, or none when `end` comes first.
    async fn read(&mut self, end: Instant) -> anyhow::Result<Option<Value>> {
        loop {
            match tokio::time::timeout_at(end, self.ws.next()).await {
                Err(_) => return Ok(None),
                Ok(None) => bail!("The browser closed."),
                Ok(Some(Err(e))) => return Err(e.into()),
                Ok(Some(Ok(Message::Text(t)))) => return Ok(Some(serde_json::from_str(&t)?)),
                Ok(Some(Ok(_))) => {}
            }
        }
    }

    /// Reads events until `end`.
    async fn pump(&mut self, end: Instant) -> anyhow::Result<()> {
        while let Some(msg) = self.read(end).await? {
            if msg.get("method").is_some() {
                self.events.push(msg);
            }
        }
        Ok(())
    }
}

/// What the page measures of itself once drawn.
const MEASURE: &str = r#"(() => {
  const d = document.documentElement, w = innerWidth;
  const wide = [];
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (r.width && r.right > w + 1 && !e.closest('[data-wide-ok]')) {
      const parent = e.parentElement && e.parentElement.getBoundingClientRect().right > w + 1;
      if (!parent) wide.push(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/)[0] : ''));
      if (wide.length >= 5) break;
    }
  }
  const viewport = !!document.querySelector('meta[name="viewport"]');
  return { height: d.scrollHeight, width: d.scrollWidth, window: w, text: document.body ? document.body.innerText.trim().length : 0, wide, viewport };
})()"#;

async fn visit(cdp: &mut Cdp, url: &str, window: Window, dark: bool, offset: u64) -> anyhow::Result<Look> {
    for method in ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"] {
        cdp.call(method, json!({})).await?;
    }
    cdp.call("Emulation.setDeviceMetricsOverride", window.metrics()).await?;
    let scheme = if dark { "dark" } else { "light" };
    cdp.call("Emulation.setEmulatedMedia", json!({ "features": [{ "name": "prefers-color-scheme", "value": scheme }] })).await?;
    let went = cdp.call("Page.navigate", json!({ "url": url })).await?;
    if let Some(e) = went.get("errorText").and_then(Value::as_str) {
        bail!("The page did not open: {e}");
    }
    // Loaded, then a moment for its scripts to read the tables and draw, longer while its requests are still out.
    let end = Instant::now() + LOAD;
    while !cdp.events.iter().any(|e| e["method"] == "Page.loadEventFired") {
        let Some(msg) = cdp.read(end).await? else { bail!("The page did not finish loading in {} seconds.", LOAD.as_secs()) };
        if msg.get("method").is_some() {
            cdp.events.push(msg);
        }
    }
    let loaded = Instant::now();
    cdp.pump(loaded + SETTLE).await?;
    while open_requests(&cdp.events) > 0 && Instant::now() < loaded + SETTLE_MAX {
        cdp.pump(Instant::now() + Duration::from_millis(300)).await?;
    }
    let measured = cdp.call("Runtime.evaluate", json!({ "expression": MEASURE, "returnByValue": true })).await?;
    let m = measured.pointer("/result/value").unwrap_or(&Value::Null);
    let (height, width, window_w) = (m["height"].as_u64().unwrap_or(0), m["width"].as_u64().unwrap_or(0), m["window"].as_u64().unwrap_or(0));
    let shot = cdp
        .call(
            "Page.captureScreenshot",
            json!({ "format": "png", "captureBeyondViewport": true, "clip": { "x": 0, "y": 0, "width": width.max(window_w).max(1), "height": height.clamp(1, u64::from(PICTURE_MAX)), "scale": 1 } }),
        )
        .await?;
    use base64::Engine;
    let png = base64::engine::general_purpose::STANDARD.decode(shot.get("data").and_then(Value::as_str).context("The browser sent no picture.")?)?;
    let (errors, failed) = problems(&cdp.events, offset);
    Ok(Look {
        png,
        errors,
        failed,
        height,
        width,
        window: window_w,
        wide: m["wide"].as_array().map(|w| w.iter().filter_map(Value::as_str).map(str::to_owned).collect()).unwrap_or_default(),
        text: m["text"].as_u64().unwrap_or(0),
        shrunk: window == Window::Phone && m["viewport"] == json!(false),
    })
}

/// Requests sent and not yet answered or failed.
fn open_requests(events: &[Value]) -> usize {
    let mut open = std::collections::HashSet::new();
    for e in events {
        let id = e.pointer("/params/requestId").and_then(Value::as_str);
        match (e["method"].as_str(), id) {
            (Some("Network.requestWillBeSent"), Some(id)) => {
                open.insert(id.to_owned());
            }
            (Some("Network.loadingFinished" | "Network.loadingFailed"), Some(id)) => {
                open.remove(id);
            }
            _ => {}
        }
    }
    open.len()
}

/// The script errors and failed requests among the events, each told once.
fn problems(events: &[Value], offset: u64) -> (Vec<String>, Vec<String>) {
    let mut urls: HashMap<&str, &str> = HashMap::new();
    let (mut errors, mut failed) = (vec![], vec![]);
    let add = |list: &mut Vec<String>, text: String| {
        let text: String = text.chars().take(400).collect();
        if !list.contains(&text) && list.len() < TOLD_MAX {
            list.push(text);
        }
    };
    for e in events {
        let p = &e["params"];
        match e["method"].as_str().unwrap_or_default() {
            "Network.requestWillBeSent" => {
                if let (Some(id), Some(url)) = (p["requestId"].as_str(), p.pointer("/request/url").and_then(Value::as_str)) {
                    urls.insert(id, url);
                }
            }
            "Network.responseReceived" => {
                let status = p.pointer("/response/status").and_then(Value::as_u64).unwrap_or(0);
                if status >= 400 {
                    let url = p.pointer("/response/url").and_then(Value::as_str).unwrap_or_default();
                    add(&mut failed, format!("{} {status}", short(url)));
                }
            }
            // What the page's policy blocked is told among the errors, with the rule that blocked it.
            "Network.loadingFailed" if p["blockedReason"] == "csp" => {}
            "Network.loadingFailed" => {
                let url = p["requestId"].as_str().and_then(|id| urls.get(id)).copied().unwrap_or_default();
                let why = p["blockedReason"].as_str().or(p["errorText"].as_str()).unwrap_or("failed");
                add(&mut failed, format!("{} {why}", short(url)));
            }
            "Runtime.exceptionThrown" => {
                let d = &p["exceptionDetails"];
                let what = d.pointer("/exception/description").and_then(Value::as_str).or(d["text"].as_str()).unwrap_or("error");
                let first = what.lines().next().unwrap_or(what);
                add(&mut errors, format!("{first} ({})", place(d, offset)));
            }
            "Runtime.consoleAPICalled" if p["type"] == "error" => {
                let said: Vec<String> = p["args"].as_array().into_iter().flatten().map(|a| a["value"].as_str().map_or_else(|| a["description"].as_str().unwrap_or_default().to_owned(), str::to_owned)).collect();
                add(&mut errors, format!("console.error: {}", said.join(" ")));
            }
            "Log.entryAdded" if p.pointer("/entry/level") == Some(&json!("error")) => {
                let text = p.pointer("/entry/text").and_then(Value::as_str).unwrap_or_default();
                // A failed request is told with the requests already.
                if p.pointer("/entry/source") != Some(&json!("network")) {
                    add(&mut errors, text.to_owned());
                }
            }
            _ => {}
        }
    }
    (errors, failed)
}

/// Where an error was thrown: a line of the page as the bot wrote it, or of a library it loaded.
fn place(details: &Value, offset: u64) -> String {
    let line = details["lineNumber"].as_u64().unwrap_or(0) + 1;
    match details["url"].as_str().filter(|u| !u.is_empty() && !u.contains("/p/")) {
        Some(url) => format!("in {}, line {line}", short(url)),
        None if line > offset => format!("line {}", line - offset),
        None => "before the page's own lines".into(),
    }
}

/// An address without the page's token: what the bot needs is the host and the path after it.
fn short(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(u) => {
            let path = u.path();
            let path = match path.strip_prefix("/p/") {
                Some(rest) => rest.split_once('/').map_or("/p/…".to_owned(), |(_, after)| format!("/p/…/{after}")),
                None => path.to_owned(),
            };
            format!("{}{path}", u.host_str().unwrap_or_default())
        }
        Err(_) => url.chars().take(200).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(method: &str, params: Value) -> Value {
        json!({ "method": method, "params": params })
    }

    #[test]
    fn what_went_wrong_is_told_once_each_without_the_pages_token() {
        let events = vec![
            ev("Network.requestWillBeSent", json!({ "requestId": "1", "request": { "url": "https://cdn.jsdelivr.net/npm/x.js" } })),
            ev("Network.loadingFailed", json!({ "requestId": "1", "errorText": "net::ERR_NAME_NOT_RESOLVED" })),
            ev("Network.requestWillBeSent", json!({ "requestId": "2", "request": { "url": "http://127.0.0.1:7777/p/secret/rows?table=x" } })),
            ev("Network.responseReceived", json!({ "requestId": "2", "response": { "url": "http://127.0.0.1:7777/p/secret/rows?table=x", "status": 404 } })),
            ev("Network.loadingFinished", json!({ "requestId": "2" })),
            ev("Runtime.exceptionThrown", json!({ "exceptionDetails": { "lineNumber": 41, "exception": { "description": "TypeError: x is undefined\n    at draw" } } })),
            ev("Runtime.exceptionThrown", json!({ "exceptionDetails": { "lineNumber": 41, "exception": { "description": "TypeError: x is undefined\n    at draw" } } })),
            ev("Runtime.exceptionThrown", json!({ "exceptionDetails": { "lineNumber": 0, "url": "https://cdn.jsdelivr.net/npm/chart.js", "text": "Uncaught SyntaxError" } })),
            ev("Network.requestWillBeSent", json!({ "requestId": "3", "request": { "url": "https://a.test/x.png" } })),
            ev("Network.loadingFailed", json!({ "requestId": "3", "errorText": "net::ERR_BLOCKED_BY_CLIENT", "blockedReason": "csp" })),
            ev("Log.entryAdded", json!({ "entry": { "level": "error", "source": "security", "text": "Refused to load the image 'https://a.test/x.png'" } })),
            ev("Log.entryAdded", json!({ "entry": { "level": "error", "source": "network", "text": "Failed to load resource" } })),
            ev("Runtime.consoleAPICalled", json!({ "type": "error", "args": [{ "value": "no rows" }] })),
            ev("Runtime.consoleAPICalled", json!({ "type": "log", "args": [{ "value": "fine" }] })),
        ];
        let (errors, failed) = problems(&events, 30);
        assert_eq!(errors, ["TypeError: x is undefined (line 12)", "Uncaught SyntaxError (in cdn.jsdelivr.net/npm/chart.js, line 1)", "Refused to load the image 'https://a.test/x.png'", "console.error: no rows"]);
        assert_eq!(failed, ["cdn.jsdelivr.net/npm/x.js net::ERR_NAME_NOT_RESOLVED", "127.0.0.1/p/…/rows 404"]);
        assert_eq!(open_requests(&events), 0);
        assert_eq!(open_requests(&events[..1]), 1);
    }

    #[test]
    fn a_page_that_draws_nothing_or_scrolls_sideways_is_said_so() {
        let look = Look { height: 900, width: 1300, window: 1100, wide: vec!["table.lb-table".into()], text: 0, shrunk: true, ..Look::default() };
        let told = look.told();
        assert!(told.contains("width=device-width"), "{told}");
        assert!(told.contains("no text at all"), "{told}");
        assert!(told.contains("1300 px wide") && told.contains("table.lb-table"), "{told}");
        assert!(Window::of(Some("tablet")).is_err());
        assert_eq!(Window::of(None).unwrap(), Window::Desktop);
    }
}
